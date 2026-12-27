import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { validateArgs } from '../extension/protocol.js';
import { workflow } from './workflows.js';
import { receipts, prepare, journal } from './receipts.js';
import { tableExport } from './table-export.js';
import { diagnosticsTools } from '../extension/diagnostics-tools.js';

const diagnosticActions = new Set(diagnosticsTools.map(tool => tool.name.slice(7)));
export const workbenchActions = new Set(['workflow', 'receipt', 'table_export', ...diagnosticActions]);

// Every browser call still passes through the paired bridge and tab lease.
// No stored input is ever accepted as a raw browser command or file path.
export async function workbench(action, raw, { bridge, stateDir, allowed, owner, signal }) {
  if (!owner) throw new Error('MISSING_CHAT_ID');
  const permit = name => {
    if (allowed && name !== 'doctor' && !allowed.has(name)) throw new Error(`ACTION_NOT_ALLOWED: chrome_${name} is disabled`);
  };
  permit(action);
  const args = validateArgs(`chrome_${action}`, raw, allowed);
  const timeout = AbortSignal.timeout(60000);
  const budget = signal ? AbortSignal.any([signal, timeout]) : timeout;
  budget.throwIfAborted();
  const dir = join(stateDir, 'workbench', createHash('sha256').update(owner).digest('hex'));
  const call = (name, params) => {
    budget.throwIfAborted();
    if (!(action === 'workflow' && name === 'workflow_page' || action === 'table_export' && name === 'table_page')) permit(name);
    if (params.tabId !== args.tabId || !args.tabId) throw new Error('WORKBENCH_TARGET_MISMATCH');
    return bridge.call(name, validateArgs(`chrome_${name}`, params, allowed), owner, budget);
  };
  const context = { call, dir, signal: budget, permit };
  if (action === 'receipt') return receipts(dir, args.receiptId);
  if (action === 'workflow') return workflow(args, context);
  if (action === 'table_export') return tableExport(args, context);
  if (diagnosticActions.has(action)) {
    const operation = action === 'action_diff' ? args.action : args.action?.type;
    if (operation) permit(operation);
    // An interrupted capture may lose the report, but not the fact that an
    // input might already have been delivered. A report is never replayable.
    let receiptId;
    const capture = async (name, params) => {
      if (name !== operation) return call(name, params);
      if (receiptId) throw new Error('ACTION_ALREADY_ATTEMPTED');
      ({ receiptId } = await prepare(dir, args.tabId, [name]));
      const { mark } = await journal(dir, receiptId);
      await mark(0, 'unknown');
      const result = await call(name, params);
      if (result.completed !== false && result.ok !== false) await mark(0, 'dispatched');
      return result;
    };
    const { diagnostics } = await import('./diagnostics.js');
    const result = await diagnostics(action, args, { ...context, call: capture });
    return receiptId ? { ...result, receiptId } : result;
  }
  throw new Error('UNKNOWN_TOOL');
}
