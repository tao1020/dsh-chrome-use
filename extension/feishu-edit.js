import { clearFeishu, FEISHU_SNAPSHOT_TTL_MS, parseFeishuPageUrl } from './feishu.js';
import { feishuEditPage } from './feishu-edit-page.js';
import { renderFeishuMarkdown } from './feishu-markdown.js';

const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const unchanged = (a, b) => Boolean(a && b && a.record && a.record === b.record && a.id === b.id &&
  a.type === b.type && a.text === b.text && a.markdown === b.markdown);

export function verifyFeishuEdit(plan, page) {
  const { op, before, index, draft } = plan;
  if (!page?.ok || page.status !== 'ok' || !page.coverage?.bottomReached) return false;
  const remove = op === 'replace' || (op === 'append' && !before[index].text) ? 1 : 0;
  const offset = op === 'create' ? 0 : index + 1 - remove;
  const actual = page.blocks;
  if (actual.length !== before.length - remove + draft.blocks.length) return false;
  // Preserve both sides (including link destinations) even when the editor
  // regenerates the selected paragraph's own id during replacement.
  if (!before.every((block, i) => (remove && i === index) ||
      unchanged(block, actual[i < offset ? i : i + draft.blocks.length - remove]))) return false;
  return draft.blocks.every((block, i) => {
    const got = actual[offset + i];
    const proof = got?.proof;
    if (!proof || block.type !== got.type || block.level !== got.level || block.ordered !== got.ordered ||
        !['links', 'code', 'bold'].every(key => equal(block[key] ?? [], proof[key]))) return false;
    if (block.type === 'image') return equal(proof.images, [true]);
    if (proof.images.length) return false;
    if (block.type === 'table') return equal(block.rows, proof.rows);
    return block.text === got.text;
  });
}

function remember(state, plan) {
  // The attachment dies on detach. Never persist drafts across worker restarts.
  const id = crypto.randomUUID();
  state.feishuEdit = { ...plan, id, expires: Date.now() + FEISHU_SNAPSHOT_TTL_MS };
  clearTimeout(state.feishuEditTimer);
  state.feishuEditTimer = setTimeout(() => {
    if (state.feishuEdit?.id === id) delete state.feishuEdit;
  }, FEISHU_SNAPSHOT_TTL_MS);
  state.feishuEditTimer.unref?.();
  return id;
}

function consume(controller, tabId, previewId) {
  for (const state of controller.attached.values()) {
    const plan = state.feishuEdit;
    if (!plan || plan.id !== previewId || plan.tabId !== tabId) continue;
    clearTimeout(state.feishuEditTimer);
    delete state.feishuEdit;
    if (plan.expires > Date.now() && plan.revision === state.urlRevision) return plan;
  }
  throw new Error('FEISHU_PREVIEW_EXPIRED: stale or consumed preview; inspect before another edit');
}

function targetFor(args, snapshot, url) {
  const { op, blockRef, expectedText } = args;
  if (!snapshot || snapshot.expires <= Date.now() || snapshot.docKey !== url) throw new Error('FEISHU_REF_EXPIRED: read again');
  const before = snapshot.blocks;
  const index = op === 'append' ? before.length - 1 : Number(blockRef.split(':').at(-1));
  const anchor = before[index];
  if (!anchor?.record || anchor.type !== 'paragraph' || anchor.truncated || !snapshot.complete ||
      (op !== 'append' && (blockRef !== `fs:${snapshot.id}:${index}` || expectedText !== anchor.text)) ||
      before.filter(b => b.id === anchor.id || b.record === anchor.record).length !== 1 ||
      [before[index - 1], before[index + 1]].some(b => b && !b.record)) {
    throw new Error('FEISHU_TARGET_CHANGED: use a unique mounted paragraph and exact original text');
  }
  const target = { record: anchor.record, id: anchor.id, text: anchor.text,
    previous: before[index - 1]?.record ?? null, next: before[index + 1]?.record ?? null };
  return { before, index, target };
}

async function createPersonal(ctx, plan) {
  const { controller, tabId, attachment, evaluate, check, sleep, signal, bounded, url } = ctx;
  const menu = await evaluate({ step: 'menu' });
  if (!menu.ready) return { status: 'blocked', completed: false, actionSent: false, reason: menu.blocked };
  const tabs = new Set();
  const onCreated = tab => { if (tab.openerTabId === tabId) tabs.add(tab.id); };
  const events = controller.api.tabs.onCreated;
  let created, candidate;
  events.addListener(onCreated);
  try {
    // Poll only for menu readiness. No retry after any click attempt.
    for (let i = 0; i < 10; i++) {
      await sleep(100, signal);
      await check();
      created = await evaluate({ step: 'create' });
      if (created.waiting !== true) break;
    }
    if (!created?.sent) return { status: 'blocked', completed: false, actionSent: false, reason: created?.blocked ?? 'menu_missing' };
    for (let i = 0; i < 35 && tabs.size <= 1; i++) {
      await sleep(150, signal);
      if (!tabs.size) continue;
      const [id] = tabs;
      const tab = await bounded(controller.api.tabs.get(id), signal, 'tabs.get');
      const parsed = parseFeishuPageUrl(tab.url);
      if (!parsed.ok || tab.status === 'loading') continue;
      if (tab.openerTabId !== tabId || parsed.pageType !== 'wiki' || new URL(url).host !== parsed.host || created.tokens.includes(parsed.token)) break;
      candidate = { tabId: id, url: parsed.canonicalUrl };
      const entries = await evaluate({ step: 'entries' });
      const added = entries.tokens?.filter(token => !created.tokens.includes(token));
      if (tabs.size !== 1 || !equal(added, [parsed.token])) continue;
      const continuation = remember(attachment, { ...plan, ...candidate, initialize: true });
      return { ...candidate, created: true, status: 'partial', actionSent: true, completed: false, continuation,
        note: 'Created in personal library. Do not recreate; check the document before any further input.' };
    }
  } catch {
    // A disappearing home tab does not undo a create click.
  } finally { events.removeListener(onCreated); }
  return { ...candidate, status: 'unknown', completed: false, actionSent: true, reason: 'personal_destination_unverified',
    note: 'Check the personal library; no draft was pasted. Do not create again.' };
}

export async function editFeishu({ controller, args, cdp, signal, tabInfo, attachment, options, bounded, sleep }) {
  const { tabId } = args;
  const applying = args.op === 'apply';
  const plan = applying ? consume(controller, tabId, args.previewId) : null;
  const op = plan?.op ?? args.op;
  const home = op === 'create' && !plan?.initialize;
  const parsed = parseFeishuPageUrl(tabInfo.url);
  const url = parsed.canonicalUrl;
  if ((home ? parsed.kind !== 'not_document' || !url || new URL(url).pathname !== '/drive/home' : !parsed.ok) ||
      !parsed.host?.endsWith('.feishu.cn') || (plan && url !== plan.url)) throw new Error('FEISHU_WRONG_DOCUMENT: check tenant and page');
  const revision = attachment.urlRevision;
  const assertLive = () => {
    signal.throwIfAborted();
    options.checkLease?.();
    if (controller.paused || attachment.dialog || attachment.handoff || controller.attached.get(tabId) !== attachment ||
        revision !== attachment.urlRevision || (plan && plan.expires <= Date.now())) throw new Error('FEISHU_EDIT_INTERRUPTED: inspect this tab');
  };
  const check = async () => {
    assertLive();
    await controller.guard(tabId, 'feishu_edit', signal);
    assertLive();
  };
  await check();
  const { executionContextId: contextId } = await cdp('Page.createIsolatedWorld', { frameId: attachment.mainFrameId, worldName: 'dsh-feishu-edit' });
  if (!Number.isInteger(contextId)) throw new Error('FEISHU_EDIT_UNAVAILABLE: isolated editor context required');
  const evaluate = async data => {
    assertLive();
    const result = await cdp('Runtime.evaluate', { contextId, userGesture: applying, returnByValue: true, awaitPromise: true, timeout: 4500,
      expression: `(${feishuEditPage})(${JSON.stringify({ ...data, url })})` });
    assertLive();
    if (result.exceptionDetails || !result.result?.value) throw new Error('FEISHU_EDIT_UNAVAILABLE: page observation failed');
    return result.result.value;
  };
  const read = async budgetMs => (await controller.feishuExtract(tabId, { budgetMs }, cdp, signal, tabInfo, attachment,
    { inspect: false, includeImages: false, verifyEdit: applying, contextId })).page;
  if (!applying) {
    delete attachment.feishuEdit;
    const draft = renderFeishuMarkdown(args.markdown, args.images);
    if (op === 'replace' && (draft.blocks.length !== 1 || draft.blocks[0].type !== 'paragraph')) {
      throw new Error('INVALID_ARGUMENT: replace accepts one paragraph');
    }
    const snapshot = op === 'append' ? { ...(await read(4500)), expires: Date.now() + FEISHU_SNAPSHOT_TTL_MS, docKey: url } : attachment.feishu;
    if (op === 'append') snapshot.complete = snapshot.status === 'ok' && snapshot.coverage?.bottomReached === true;
    const position = home ? { before: [], index: 0 } : targetFor(args, snapshot, url);
    const probe = await evaluate({ step: home ? 'home' : 'probe', target: position.target });
    if (home ? !probe.ready : !probe.stamp) return { status: 'blocked', reason: probe.blocked, completed: false, actionSent: false };
    const previewId = remember(attachment, { op, tabId, url, revision, draft, ...position, stamp: probe.stamp, title: args.title });
    return { status: 'preview', tabId, url, op, previewId, expiresInSec: 60, actionSent: false,
      ...(home ? { parent: args.parent, title: args.title } : { index: position.index, before: position.target.text.slice(0, 100) }),
      counts: { blocks: draft.blocks.length, characters: draft.text.length, images: args.images?.length ?? 0 },
      after: draft.text.slice(0, 160) };
  }

  const base = { tabId, op, url, ...(plan.initialize ? { created: true } : {}) };
  const stop = reason => ({ ...base, status: 'blocked', reason, completed: false, actionSent: false });
  const uncertain = reason => ({ ...base, status: 'unknown', completed: false, actionSent: null, reason,
    note: 'Inspect the document. Do not repeat the edit or recreate the document.' });
  try {
    await controller.reveal(tabId, signal);
    await check();
    if (home) return await createPersonal({ controller, tabId, attachment, evaluate, check, sleep, signal, bounded, url }, plan);
    const { draft, target, stamp, title } = plan;
    if (plan.initialize) {
      for (let i = 0; i < 12 && !(await evaluate({ step: 'ready' })).ready; i++) await sleep(120, signal);
      const blank = await read(1200);
      if (blank.status !== 'ok' || !blank.coverage?.bottomReached || blank.blocks.length !== 1 ||
          blank.blocks[0].type !== 'paragraph' || blank.blocks[0].text) {
        return { ...stop('not_new_blank_document'), status: 'partial', actionSent: true };
      }
      await check();
      const titled = await evaluate({ step: 'title', title });
      if (!titled.sent) return { ...stop(titled.blocked), status: 'partial', actionSent: true };
      if (!titled.handled || !titled.titleMatches || !titled.saved) return uncertain('title_save_unconfirmed');
    } else {
      const current = await read(4200);
      if (current.status !== 'ok' || !current.coverage?.bottomReached || current.blocks.length !== plan.before.length ||
          !plan.before.every((block, index) => unchanged(block, current.blocks[index]))) return stop('document_changed');
    }
    await check();
    clearFeishu(attachment);
    const paste = await evaluate({ step: plan.initialize ? 'initial' : op, target, stamp, title, html: draft.html, text: draft.text });
    if (!paste.sent) return plan.initialize ? { ...stop(paste.blocked), status: 'partial', actionSent: true } : stop(paste.blocked);
    if (!paste.handled || !paste.saved) return uncertain('save_unconfirmed');
    const page = await read(5000);
    assertLive();
    const verified = verifyFeishuEdit(plan, page) && (!plan.initialize || (await evaluate({ step: 'verifyTitle', title })).matches);
    return { ...base, status: verified ? 'ok' : 'partial', actionSent: true, completed: verified, saved: true, verified,
      blocks: draft.blocks.length, ...(!verified ? { reason: 'readback_mismatch', note: 'Inspect before continuing; never replay.' } : {}) };
  } catch {
    // The renderer or connection can disappear after dispatch. Do not leak
    // CDP errors (which can quote input) or assert that no input was sent.
    return uncertain('interrupted');
  }
}
