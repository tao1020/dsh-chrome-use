import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';

export function checkedId(id) {
  if (typeof id !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)) throw new Error('INVALID_ARGUMENT: expected a local UUID');
  return id;
}

// Exclusive, append-only files are also the interprocess claim for a step.
// A crash leaves an unknown result, never permission to repeat a write.
export async function once(path, record) {
  await writeFile(path, JSON.stringify(record), { mode: 0o600, flag: 'wx', flush: true });
}

export async function readRecord(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

export async function prepare(dir, tabId, actions, workflowId) {
  const receiptId = randomUUID();
  const folder = join(dir, 'receipts', receiptId);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const receipt = { receiptId, tabId, workflowId, actions, created: Date.now() };
  await once(join(folder, 'plan.json'), receipt);
  return receipt;
}

export async function journal(dir, receiptId) {
  const path = join(dir, 'receipts', checkedId(receiptId));
  const receipt = await readRecord(join(path, 'plan.json'));
  const mark = (i, state) => once(join(path, `${i}.${state}`), { at: Date.now() });
  const report = async () => {
    const marks = new Set(await readdir(path));
    const steps = receipt.actions.map((action, i) => ({ action, status:
      ['verified', 'dispatched', 'unknown'].find(status => marks.has(`${i}.${status}`)) ?? 'not_attempted' }));
    const pending = steps.findIndex(s => ['unknown', 'not_attempted'].includes(s.status));
    const status = pending === -1 ? (steps.every(s => s.status === 'verified') ? 'verified' : 'dispatched') : steps[pending].status;
    const { actions, ...info } = receipt;
    return { ...info, status, steps, ...(pending !== -1 && { pending }) };
  };
  return { receipt, report, mark };
}

export async function receipts(dir, receiptId) {
  if (receiptId) return (await journal(dir, receiptId)).report();
  const root = join(dir, 'receipts');
  await mkdir(root, { recursive: true, mode: 0o700 });
  const ids = await readdir(root);
  const plans = [];
  let unreadable = 0;
  for (const id of ids) {
    try { plans.push((await journal(dir, id)).receipt); }
    catch { unreadable++; }
  }
  const recent = plans.sort((a,b) => b.created - a.created).slice(0, 20);
  return { total: ids.length, unreadable, receipts: await Promise.all(recent.map(p => receipts(dir, p.receiptId))) };
}
