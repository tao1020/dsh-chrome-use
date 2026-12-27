import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BrowserController } from '../extension/controller.js';
import { validateArgs } from '../extension/protocol.js';
import { needsInputLock } from '../extension/failures.js';
import { verifyFeishuEdit } from '../extension/feishu-edit.js';
import { renderFeishuMarkdown } from '../extension/feishu-markdown.js';
import { validateUploadPaths } from '../src/index.js';
import { prepareFeishuInput, runFeishuEdit } from '../src/feishu-input.js';

const doc = 'https://demo.feishu.cn/wiki/Example1';
const home = 'https://demo.feishu.cn/drive/home/';
const edit = 'chrome_feishu_edit';
const append = { op: 'append', tabId: 1, markdown: 'New' };
const create = { ...append, op: 'create', parent: 'personal', title: 'Title' };
const apply = previewId => ({ op: 'apply', tabId: 1, previewId });
const exec = { agent: { id: 'chat' }, signal: new AbortController().signal };
const proof = { links: [], images: [], bold: [], code: [], rows: [] };
const block = (text, index) => ({ type: 'paragraph', text, id: String(index + 1), record: `r${index}`, markdown: text, index, proof });
const page = (...texts) => ({ href: doc, ok: true, status: 'ok', coverage: { bottomReached: true }, blocks: texts.map(block) });

test('edit permissions, file transfer, operation shapes and input serialization are independent', () => {
  assert.equal(needsInputLock('feishu_edit', apply('id')), true);
  assert.equal(needsInputLock('feishu_edit', append), false);
  assert.deepEqual(validateArgs(edit, append, new Set(['feishu_edit'])), append);
  for (const [args, pattern] of [
    [create, /require.*claim/], [{ ...append, images: ['file'] }, /require upload/],
    [{ op: 'append', tabId: 1, path: 'file' }, /require upload/],
  ]) assert.throws(() => validateArgs(edit, args, new Set(['feishu_edit'])), pattern);
  for (const args of [{ ...append, op: 'replace' }, { ...append, title: 'no' }, { ...append, op: 'create' },
    { ...create, parent: 'other' }, { ...create, title: 'a\nb' }, { ...append, path: '/x.md' },
    { ...append, images: Array(13).fill('x') }, { ...apply('id'), markdown: 'changed' }, { ...append, html: '<b>' }]) {
    assert.throws(() => validateArgs(edit, args), /INVALID_ARGUMENT/);
  }
  assert.throws(() => validateArgs(edit, { op: 'append', tabId: 1, path: '/x.md' }, undefined, true));
});

test('only explicit, typed, size-bounded local files cross the bridge; no paths or automatic loading', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'feishu-input-'));
  t.after(() => rm(dir, { recursive: true }));
  const path = join(dir, 'private.md'), image = join(dir, 'example.png');
  const prepare = (path, images) => prepareFeishuInput({ op: 'append', tabId: 1, path, images }, validateUploadPaths, exec.signal);
  await writeFile(path, '![caption](example.png)');
  await writeFile(image, Buffer.from('89504e470d0a1a0a', 'hex'));
  const data = await prepare(path, [image]);
  assert.deepEqual(data, {
    op: 'append', tabId: 1, markdown: '![caption](image:1)', images: ['data:image/png;base64,iVBORw0KGgo='],
  });
  assert.equal(renderFeishuMarkdown(data.markdown, data.images).blocks[0].type, 'image');
  const missing = await prepare(path);
  assert.throws(() => renderFeishuMarkdown(missing.markdown));
  await writeFile(image, 'not an image');
  await assert.rejects(prepare(path, [image]), /INVALID_ARGUMENT/);
  const hidden = join(dir, '.private.md'), alias = join(dir, 'alias.md');
  await writeFile(hidden, 'not allowed');
  await assert.rejects(prepare(hidden), /INVALID_ARGUMENT/);
  // Creating a symlink can require elevated privileges on Windows runners.
  if (process.platform !== 'win32') {
    await symlink(hidden, alias);
    await assert.rejects(prepare(alias), /INVALID_ARGUMENT/);
  }
  for (const bytes of [Buffer.from([0xc3]), Buffer.alloc(256001), Buffer.alloc(0)]) {
    await writeFile(path, bytes);
    await assert.rejects(prepare(path), error => error.message.includes('INVALID_ARGUMENT') && !error.message.includes(path));
  }
});

// End-to-end host/controller path with only the browser transport stubbed.
function fixture(initial = doc) {
  const calls = [], steps = [];
  const state = { url: initial, destination: doc, page: page('Before', 'Old', 'After'), paste: { sent: true, saved: true, handled: true } };
  let onCreated;
  const controller = new BrowserController({
    storage: { local: { get: async () => ({}) } },
    tabs: {
      get: async id => ({ id, active: true, url: id === 2 ? state.destination : state.url, openerTabId: id === 2 ? 1 : undefined }),
      onRemoved: { addListener() {} }, onCreated: { addListener(fn) { onCreated = fn; }, removeListener() { onCreated = null; } },
    },
    debugger: {
      onEvent: { addListener() {} }, onDetach: { addListener() {} }, attach: async () => {}, detach: async () => {},
      async sendCommand({ tabId }, method, params) {
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
        if (method === 'Page.createIsolatedWorld') return { executionContextId: 5 };
        if (method !== 'Runtime.evaluate') return {};
        const reply = value => ({ result: { value } });
        if (params.expression.includes('function feishuPageEntry(')) return reply(structuredClone(state.page));
        if (!params.expression.includes('function feishuEditPage(')) return reply(true);
        assert.equal(params.contextId, 5);
        const args = JSON.parse(params.expression.split('\n})(').at(-1).slice(0, -1));
        steps.push(args.step);
        if (args.step === 'probe') return reply({ stamp: 'context' });
        if (['home', 'menu', 'ready'].includes(args.step)) return reply({ ready: true });
        if (args.step === 'create') {
          onCreated({ id: 2, openerTabId: 1 });
          state.page = page('');
          return reply({ sent: true, tokens: [] });
        }
        if (args.step === 'entries') return reply({ tokens: ['Example1'] });
        if (args.step === 'title') return reply({ ...state.paste, titleMatches: true });
        if (args.step === 'verifyTitle') return reply({ matches: true });
        if (state.interrupt) throw new Error('do not expose input');
        assert.equal(tabId, initial === home ? 2 : 1);
        state.page = state.after ?? page(args.text);
        return reply(state.paste);
      },
    },
  });
  controller.reveal = async () => {};
  const bridge = { call(action, args, agent, signal) {
    assert.equal(agent, 'chat');
    calls.push([action, args]);
    return controller.execute(action, args, signal);
  } };
  const run = args => runFeishuEdit(bridge, validateArgs(edit, args), exec, null, validateUploadPaths);
  const claim = () => controller.execute('claim', { tabId: 1 });
  const locate = async () => (await controller.execute('feishu_read', { tabId: 1, op: 'find', text: 'Old' })).matches[0].blockRef;
  return { controller, steps, calls, run, state, claim, locate };
}

test('single-use preview, exact block and neighbors; no draft, preview id or path in history', async () => {
  const f = fixture();
  await f.claim();
  const blockRef = await f.locate();
  const req = { ...append, op: 'replace', blockRef, expectedText: 'Old' };
  await assert.rejects(f.run({ ...req, expectedText: 'Ol' }), /TARGET_CHANGED/);
  await assert.rejects(f.run({ ...req, markdown: '# heading' }), /one paragraph/);
  const p = await f.run(req);
  assert.equal(p.status, 'preview');
  assert.deepEqual(f.steps, ['probe']);
  f.state.after = page('Before', 'New', 'After');
  const result = await f.run(apply(p.previewId));
  assert.equal(result.status, 'ok');
  await assert.rejects(f.run(apply(p.previewId)), /PREVIEW_EXPIRED/);
  assert.deepEqual(f.steps, ['probe', 'replace']);
  const history = JSON.stringify((await f.controller.execute('history', { tabId: 1 })).actions);
  for (const privateValue of ['Old', 'New', p.previewId, blockRef]) assert.ok(!history.includes(privateValue));
});

test('stale identity, edited links, incomplete reads, expiry and pause stop before dispatch', async () => {
  for (const change of ['url', 'link', 'partial', 'expire', 'pause', 'release']) {
    const f = fixture();
    await f.claim();
    const { previewId } = await f.run(append);
    if (change === 'url') f.state.url = doc.replace('demo.', 'other.');
    if (change === 'link') f.state.page.blocks[1].markdown = '[Old](https://example.com/)';
    if (change === 'partial') f.state.page.status = 'partial';
    if (change === 'expire') f.controller.attached.get(1).feishuEdit.expires = 0;
    if (change === 'pause') f.controller.paused = true;
    if (change === 'release') { await f.controller.execute('release', { tabId: 1 }); await f.claim(); }
    if (change === 'link' || change === 'partial') assert.equal((await f.run(apply(previewId))).actionSent, false);
    else await assert.rejects(f.run(apply(previewId)), /WRONG_DOCUMENT|PREVIEW_EXPIRED|PAUSED/);
    assert.deepEqual(f.steps, ['probe']);
  }
});

test('aborting after the preview does not dispatch any paste; long previews stay bounded', async () => {
  const f = fixture();
  await f.claim();
  const p = await f.run({ ...append, markdown: 'word '.repeat(6000) });
  assert.ok(JSON.stringify(p).length < 650);
  const signal = AbortSignal.abort();
  await assert.rejects(f.controller.execute('feishu_edit', apply(p.previewId), signal), { name: 'AbortError' });
  assert.deepEqual(f.steps, ['probe']);
});

test('a save timeout, interruption, or wrong readback cannot succeed or replay', async () => {
  for (const outcome of ['timeout', 'interrupt', 'mismatch', 'ok']) {
    const f = fixture();
    await f.claim();
    const { previewId } = await f.run(append);
    if (outcome === 'timeout') f.state.paste.saved = false;
    if (outcome === 'interrupt') f.state.interrupt = true;
    if (outcome === 'ok') f.state.after = page('Before', 'Old', 'After', 'New');
    const result = await f.run(apply(previewId));
    assert.equal(result.status, outcome === 'ok' ? 'ok' : outcome === 'mismatch' ? 'partial' : 'unknown');
    assert.ok(!JSON.stringify(result).includes('do not expose'));
    await assert.rejects(f.run(apply(previewId)), /PREVIEW_EXPIRED/);
    assert.deepEqual(f.steps, ['probe', 'append']);
  }
});

test('create claims only a new personal wiki on the same tenant, never repeats creation', async () => {
  for (const outcome of ['ok', 'other', 'timeout']) {
    const f = fixture(home);
    await f.claim();
    if (outcome === 'other') f.state.destination = doc.replace('demo.', 'other.');
    if (outcome === 'timeout') f.state.paste.saved = false;
    const { previewId } = await f.run(create);
    assert.deepEqual(f.steps, ['home']);
    const result = await f.run(apply(previewId));
    assert.equal(result.status, outcome === 'ok' ? 'ok' : 'unknown');
    assert.equal(result.continuation, undefined);
    if (outcome !== 'other') {
      assert.equal(result.url, doc);
      assert.equal(result.created, true);
      assert.deepEqual(f.calls.map(([action]) => action), ['feishu_edit', 'feishu_edit', 'claim', 'feishu_edit']);
    } else assert.deepEqual(f.steps, ['home', 'menu', 'create']);
    assert.equal(f.steps.includes('initial'), outcome === 'ok');
    await assert.rejects(f.run(apply(previewId)), /PREVIEW_EXPIRED/);
    assert.equal(f.steps.filter(s => s === 'create').length, 1);
  }
});

test('insertAfter verifies table cells, links, images, marks, order and original record IDs', () => {
  const draft = renderFeishuMarkdown('|a|b|\n|---|---|\n|[link](https://example.org/)|**Bold**|\n![a](image:1)', ['data:image/png;base64,AAAA']);
  const before = page('A', 'B').blocks;
  const plan = { before, index: 0, draft, op: 'insertAfter' };
  const actual = page();
  actual.blocks = [before[0], ...draft.blocks.map(b => ({ ...b, proof: { ...proof, ...b, images: b.type === 'image' ? [true] : [] } })), before[1]];
  assert.equal(verifyFeishuEdit(plan, actual), true);
  for (const key of ['rows', 'links', 'bold', 'images', 'record']) {
    const copy = structuredClone(actual);
    if (key === 'record') copy.blocks[3].record = 'other';
    else copy.blocks[key === 'images' ? 2 : 1].proof[key] = [];
    assert.equal(verifyFeishuEdit(plan, copy), false);
  }
});
