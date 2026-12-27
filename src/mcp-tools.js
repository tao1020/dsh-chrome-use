// Tool registry for the standalone stdio MCP server.
// Reuses the extension's argument schemas/validator, the deployment's
// DSH_CHROME_USE_ALLOWED_ACTIONS parser and the bridge's tab ownership rules.
import { constants } from 'node:fs';
import { access, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { TOOLS, validateArgs } from '../extension/protocol.js';
import { extensionSetup, hostDoctor, parseAllowedActions, toToolError } from './index.js';
import { buildIssueReport } from './report.js';
import { workbench, workbenchActions } from './workbench.js';
import { RPC_ERRORS } from './mcp-protocol.js';

const DEFAULT_PLUGIN_VERSION = createRequire(import.meta.url)('../package.json').version;
const TOOL_BY_NAME = new Map(TOOLS.map(tool => [tool.name, tool]));

// Diagnostics stay reachable even when DSH_CHROME_USE_ALLOWED_ACTIONS narrows
// the rest of the surface, matching ALWAYS_ALLOWED in src/index.js.
export const ALWAYS_ALLOWED_ACTIONS = new Set(['setup', 'status', 'pair', 'doctor', 'report']);

// Core MCP surface: bounded browser reads/interactions plus diagnostics.
// Workbench actions are added from the shared workbench whitelist and run
// through workbench(action, args, ctx). Everything else stays hidden.
const SAFE_ACTION_SET = new Set([
  'setup', 'status', 'performance', 'doctor', 'pair', 'report',
  'tabs', 'open', 'claim', 'release', 'close', 'cleanup',
  'navigate', 'activate', 'history',
  'snapshot', 'find', 'content', 'feishu_read', 'scrape',
  // Exclude key alongside paste: shortcuts and editing commands access the clipboard.
  'click', 'hover', 'drag', 'select', 'fill', 'fill_many',
  'wait_response', 'emulate', 'dialog', 'scroll_to', 'scroll',
  'logs', 'network', 'downloads', 'mock', 'handoff',
]);

export const SAFE_ACTIONS = Object.freeze(
  TOOLS.map(tool => tool.name.slice(7)).filter(action => SAFE_ACTION_SET.has(action)),
);
export const DEFAULT_ACTIONS = Object.freeze(
  TOOLS.map(tool => tool.name.slice(7)).filter(action => SAFE_ACTION_SET.has(action) || workbenchActions.has(action)),
);
export const EXCLUDED_ACTIONS = Object.freeze(
  TOOLS.map(tool => tool.name.slice(7)).filter(action => !SAFE_ACTION_SET.has(action) && !workbenchActions.has(action)),
);

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function invalidParams(message) {
  return Object.assign(new Error(message), { rpcCode: RPC_ERRORS.INVALID_PARAMS });
}

export function createToolRegistry({
  bridge,
  owner,
  env = process.env,
  allowed = parseAllowedActions(env.DSH_CHROME_USE_ALLOWED_ACTIONS),
  stateDir = join(homedir(), '.dsh', 'dsh-chrome-use'),
  pluginVersion: version = DEFAULT_PLUGIN_VERSION,
} = {}) {
  if (!bridge || typeof bridge.call !== 'function' || typeof bridge.status !== 'function' || typeof bridge.pair !== 'function') {
    throw new TypeError('createToolRegistry requires a bridge with call(), status() and pair()');
  }
  if (typeof owner !== 'string' || !owner.trim()) throw new TypeError('createToolRegistry requires a non-empty owner id');
  if (allowed !== null && !(allowed instanceof Set)) throw new TypeError('allowed must be a Set or null');
  for (const action of workbenchActions) {
    if (!TOOL_BY_NAME.has(`chrome_${action}`)) throw new Error(`UNKNOWN_WORKBENCH_ACTION: chrome_${action} is not in TOOLS`);
  }

  const allowedText = () => (allowed ? [...allowed].sort().join(', ') || 'none' : 'all');
  const isPermitted = action => allowed === null || ALWAYS_ALLOWED_ACTIONS.has(action) || allowed.has(action);
  const tools = new Map();

  const defaultHandler = action => async (args, ctx) => {
    switch (action) {
      case 'setup':
        return extensionSetup();
      case 'status':
        return { ...ctx.bridge.status(), allowedActions: allowed ? [...allowed].sort() : null };
      case 'pair':
        return ctx.bridge.pair();
      case 'report': {
        const status = ctx.bridge.status();
        return buildIssueReport({
          ...args,
          pluginVersion: version,
          extensionVersion: status.extensionVersion,
          connected: status.connected,
        });
      }
      case 'feishu_read': {
        const result = await ctx.bridge.call(action, args, owner, ctx.signal);
        // The standalone surface exposes neither editing nor file export.
        if (!result.capabilities) return result;
        return { ...result, capabilities: { ...result.capabilities, write: false, exportMarkdown: false } };
      }
      case 'doctor': {
        if (args.tabId === undefined) {
          let stateDirWritable = true;
          try {
            await mkdir(stateDir, { recursive: true, mode: 0o700 });
            await access(stateDir, constants.W_OK);
          } catch {
            stateDirWritable = false;
          }
          const host = { ...hostDoctor({ stateDir, pluginVersion: version, status: ctx.bridge.status(), allowed }), stateDirWritable };
          return {
            host,
            note: host.connected
              ? 'The extension is connected. Pass tabId to inspect one claimed tab.'
              : 'The extension is not connected: open Chrome with the extension installed and pair with chrome_pair.',
          };
        }
        const result = await ctx.bridge.call('doctor', args, owner, ctx.signal);
        return { ...result, host: hostDoctor({ stateDir, pluginVersion: version, status: ctx.bridge.status(), allowed }) };
      }
      default:
        return ctx.bridge.call(action, args, owner, ctx.signal);
    }
  };

  for (const definition of TOOLS) {
    const action = definition.name.slice(7);
    const delegated = workbenchActions.has(action);
    if (!delegated && !SAFE_ACTION_SET.has(action)) continue;
    tools.set(definition.name, {
      name: definition.name,
      action,
      description: definition.description,
      inputSchema: structuredClone(definition.parameters),
      handler: delegated
        ? (args, ctx) => workbench(action, args, ctx)
        : defaultHandler(action),
    });
  }

  function listTools() {
    return [...tools.values()]
      .filter(tool => isPermitted(tool.action))
      .map(tool => ({
        name: tool.name,
        description: tool.description,
        inputSchema: structuredClone(tool.inputSchema),
      }));
  }

  async function callTool(name, rawArgs, signal) {
    const tool = typeof name === 'string' ? tools.get(name) : undefined;
    if (!tool) throw invalidParams(`UNKNOWN_TOOL: ${String(name)} is not available`);
    if (!isPermitted(tool.action)) {
      throw invalidParams(`ACTION_NOT_ALLOWED: ${tool.name} is disabled by this deployment (allowed: ${allowedText()})`);
    }
    if (!isPlainObject(rawArgs)) throw invalidParams('INVALID_ARGUMENTS: expected an object');
    let args;
    try {
      args = validateArgs(tool.name, rawArgs, allowed);
    } catch (error) {
      const wrapped = toToolError(error, tool.action);
      throw Object.assign(new Error(wrapped.message), { rpcCode: RPC_ERRORS.INVALID_PARAMS, failure: wrapped.failure });
    }
    if (signal?.aborted) signal.throwIfAborted();
    const ctx = {
      bridge,
      owner,
      signal,
      env,
      stateDir,
      allowed,
      action: tool.action,
      toolName: tool.name,
      pluginVersion: version,
    };
    try {
      return await tool.handler(args, ctx);
    } catch (error) {
      if (signal?.aborted) throw error;
      throw toToolError(error, tool.action);
    }
  }

  return {
    listTools,
    callTool,
    isPermitted,
    allowedActions: allowed ? [...allowed].sort() : null,
  };
}
