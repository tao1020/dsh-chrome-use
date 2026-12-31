import { feishuFlowPage } from './feishu-flow-page.js';

// A claim owns at most one short-lived plan. Neither the URL nor the page stamp leaves the extension.
const plans = new WeakMap();

function workflowUrl(address) {
  const url = new URL(address);
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.feishu.cn') || url.port || url.username || url.password ||
      !/^\/(base|wiki)\/[A-Za-z0-9]+\/?$/.test(url.pathname) ||
      url.searchParams.getAll('table').length !== 1 || !/^wkf[A-Za-z0-9]+$/.test(url.searchParams.get('table'))) {
    throw new Error('FEISHU_FLOW_TARGET: open a Feishu China workflow');
  }
  return url.href;
}

export async function runFeishuFlow({ controller, args, cdp, signal, tabInfo, attachment, options }) {
  const { tabId, op, previewId } = args;
  const url = workflowUrl(tabInfo.url);
  const revision = attachment.urlRevision;
  const applying = op === 'apply';
  const verifying = op === 'verify';
  const plan = plans.get(attachment);
  if (op === 'preview') plans.delete(attachment);
  if (applying || verifying) {
    if (!plan || plan.id !== previewId || plan.url !== url || plan.expires <= Date.now() ||
        (applying && (plan.consumed || plan.revision !== revision)) || (verifying && !plan.consumed)) {
      throw new Error('FEISHU_FLOW_STALE: missing, expired or incompatible preview; inspect current state');
    }
    if (applying) plan.consumed = true;
  }
  const check = () => {
    signal.throwIfAborted();
    options.checkLease?.();
    if (controller.paused || attachment.dialog || attachment.handoff || controller.attached.get(tabId) !== attachment ||
        revision !== attachment.urlRevision || (applying && (plan !== plans.get(attachment) || plan.expires <= Date.now()))) {
      throw new Error('FEISHU_FLOW_INTERRUPTED: inspect current state');
    }
  };
  check();
  if (applying || op === 'diagnose' || op === 'logs' || op === 'preview') await controller.reveal(tabId, signal);
  check();
  const { frameTree } = await cdp('Page.getFrameTree');
  const { id: frameId, loaderId } = frameTree.frame;
  if (!loaderId || frameId !== attachment.mainFrameId) throw new Error('FEISHU_FLOW_INTERRUPTED: missing main document');
  if (applying && loaderId !== plan.loaderId) throw new Error('FEISHU_FLOW_STALE: document changed');
  if (verifying && loaderId === plan.loaderId) return { status: 'reload_required', completed: false, verified: false };
  const { executionContextId: contextId } = await cdp('Page.createIsolatedWorld', { frameId, worldName: 'dsh-feishu-flow' });
  if (!Number.isInteger(contextId)) throw new Error('FEISHU_FLOW_UNAVAILABLE: isolated context required');
  const evaluate = async input => {
    check();
    await controller.guard(tabId, 'feishu_workflow', signal);
    check();
    const result = await cdp('Runtime.evaluate', { contextId, awaitPromise: true, returnByValue: true, timeout: applying ? 5500 : 11000,
      expression: `(${feishuFlowPage})(${JSON.stringify({ ...input, url })})` });
    check();
    if (result.exceptionDetails || !result.result?.value) throw new Error('FEISHU_FLOW_UNAVAILABLE: page observation failed');
    return result.result.value;
  };
  if (applying) {
    const unknown = { status: 'unknown', completed: false, actionSent: null, verified: false, note: 'Inspect the draft and saved state. Never replay.' };
    const input = { time: plan.time, expected: plan.expected };
    try {
      const filled = await evaluate({ ...input, op });
      if (!filled.ok || !filled.filled || filled.dispatched !== false) return { ...unknown, reason: filled.code };
      const saved = await evaluate({ ...input, op: 'commit' });
      if (!saved.ok || !saved.dispatched) return { ...unknown, reason: saved.code };
      return { status: 'submitted', actionSent: true, completed: false, verified: false, previewId,
        note: 'Wait for save confirmation. When safe, reload and verify with this previewId. Do not resubmit.' };
    } catch { return unknown; }
  }
  const result = await evaluate(verifying ? { op, time: plan.time, expected: plan.expected } : args);
  if (!result.ok) return { ...result, status: 'blocked', completed: false };
  if (verifying) {
    const verified = result.verified === true;
    return { status: verified ? 'verified' : 'mismatch', verified, completed: verified, time: plan.time };
  }
  if (op !== 'preview') return result;
  if (!result.expected || result.after !== args.time || !result.before || result.before === result.after) {
    throw new Error('FEISHU_FLOW_STALE: no unambiguous change');
  }
  const id = crypto.randomUUID();
  plans.set(attachment, { id, url, revision, loaderId, time: args.time, expected: result.expected, expires: Date.now() + 60000 });
  return { status: 'preview', tabId, previewId: id, expiresInSec: 60, before: result.before, after: result.after, recurrence: 'daily' };
}
