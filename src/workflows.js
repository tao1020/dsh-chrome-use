import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { mkdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { checkedId, journal, once, prepare, readRecord } from './receipts.js';
import { validateArgs } from '../extension/protocol.js';

function validatePlan({ route, steps }) {
  const url = new URL(route);
  if (!['http:', 'https:'].includes(url.protocol) || url.origin + url.pathname !== route) throw new Error('INVALID_ARGUMENT: use a canonical HTTP(S) origin and path, without query or fragment');
  for (const step of steps) {
    if (step.action === 'click' ? !step.name || step.param : !step.param || step.name) throw new Error('INVALID_ARGUMENT: click needs an exact visible name; fill/select need a parameter name instead');
    if (step.param && !/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/.test(step.param)) throw new Error('INVALID_ARGUMENT: invalid parameter name');
  }
}

export async function workflow(args, { dir, call, permit, signal }) {
  const { op, workflowId, receiptId, tabId } = args;
  const folder = join(dir, 'workflows');
  const file = id => join(folder, `${checkedId(id)}.json`);
  const page = (op, extra) => call('workflow_page', { tabId, op, ...extra });
  if (op !== 'save' && op !== 'inspect' && !tabId) throw new Error('MISSING_ARGUMENT: tabId');
  if (op === 'start') {
    const token = randomUUID();
    const result = await page(op, { token });
    return { ...result, ...(result.status === 'awaiting_user' && { token, note: 'Click the on-page record button. Stop within five minutes; values are not recorded.' }) };
  }
  if (op === 'cancel') return page(op, { token: checkedId(args.token) });
  if (op === 'save' || op === 'stop') {
    const result = op === 'stop' ? await page(op, { token: checkedId(args.token) }) : args;
    if (op === 'stop' && (result.skipped || !result.steps?.length)) return { ...result, saved: false, note: 'Review missing steps; incomplete demonstrations are not saved automatically.' };
    const { steps, route } = validateArgs('chrome_workflow', { op: 'save', route: result.route, steps: result.steps });
    validatePlan({ steps, route });
    const id = randomUUID();
    await mkdir(folder, { recursive: true, mode: 0o700 });
    await once(file(id), { route, steps });
    return { workflowId: id, route, steps, saved: true };
  }
  if (op === 'inspect') return readRecord(file(workflowId));
  if (op === 'preview') {
    const plan = await readRecord(file(workflowId));
    const ready = await page('route', { route: plan.route });
    if (ready.status !== 'ready') return ready;
    const receipt = await prepare(dir, tabId, plan.steps.map(s => s.action), workflowId);
    return { ...plan, ...receipt, note: 'Review every step before run. Never use for sensitive actions. To resume use the same receiptId.' };
  }
  const { receipt, mark, report } = await journal(dir, receiptId);
  if (!receipt.workflowId || receipt.tabId !== tabId || (workflowId && receipt.workflowId !== workflowId)) throw new Error('RECEIPT_MISMATCH');
  const plan = await readRecord(file(receipt.workflowId));
  const params = new Map((args.params ?? []).map(({ key, value }) => [key, value]));
  if (params.size !== (args.params?.length ?? 0)) throw new Error('INVALID_ARGUMENT: duplicate parameter');
  const initial = await report();
  if (initial.pending === undefined) return initial;
  if (op === 'run' && initial.steps.some(s => s.status !== 'not_attempted')) return { ...initial, reason: 'Use resume; no step repeated.' };
  for (const step of plan.steps.slice(initial.pending)) {
    permit(step.action);
    if (step.expect) permit('assert');
    if (step.param && !params.has(step.param)) throw new Error(`MISSING_ARGUMENT: parameter ${step.param}`);
  }
  const stopped = async reason => ({ ...await report(), reason });
  for (let i = initial.pending; i < plan.steps.length; ++i) {
    signal.throwIfAborted();
    const step = plan.steps[i];
    const invoke = (op, extra) => page(op, { route: plan.route, step, ...extra });
    try {
      if (initial.steps[i].status === 'unknown') {
        if (!step.expect || (await invoke('verify')).status !== 'verified') return stopped('Unknown outcome; check manually. Nothing repeated.');
        await mark(i, 'verified');
        continue;
      }
      const check = await invoke('check');
      if (check.status !== 'ready') return stopped(check.status);
      await mark(i, 'unknown');
      const result = await invoke('perform', step.param ? { value: params.get(step.param) } : {});
      if (!['dispatched', 'verified'].includes(result.status)) return stopped(result.status);
      if (step.expect) {
        const deadline = Date.now() + 3000;
        while ((await invoke('verify')).status !== 'verified') {
          if (Date.now() >= deadline) return stopped('Expectation not observed. Inspect before resuming.');
          await delay(125, undefined, { signal });
        }
      }
      await mark(i, step.expect ? 'verified' : result.status);
    } catch (error) {
      signal.throwIfAborted();
      return stopped(error.code === 'EEXIST' ? 'Step already claimed; nothing repeated.' : (error.message.match(/^[A-Z_]+(?=:|$)/)?.[0] ?? 'Check the page and receipt before resuming.'));
    }
  }
  return report();
}
