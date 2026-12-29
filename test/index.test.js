import test from 'node:test';
import assert from 'node:assert/strict';
import { apply, bridgeOptions } from '../src/index.js';
import { Bridge } from '../src/bridge.js';
import { nativeStatus } from '../src/native.js';

// 0.19.0 shipped `export { bridgeOptions } from './bridge-options.js'` without a
// local import, so the plugin threw ReferenceError on load and every chrome_*
// tool disappeared. Loading the module and calling apply() is the only check
// that covers that path: the unit tests import the helpers directly.
test('apply wires the plugin without a ReferenceError', async () => {
  let registered = 0;
  const ctx = {
    // Starting a real bridge would open a listening socket; the wiring is what
    // this test covers, so the effect body stays untouched.
    effect: async () => {},
    inject: () => {},
    tools: { register: () => { registered += 1; } },
  };
  await apply(ctx);
  assert.ok(registered > 0, 'apply should register the tool definitions');
});

test('the public status reports the selected host engine and teardown waits for the bridge', async t => {
  const closing = Promise.withResolvers();
  t.mock.method(Bridge.prototype, 'start', async () => {});
  const stop = t.mock.method(Bridge.prototype, 'stop', () => closing.promise);
  let teardown, status;
  await apply({
    effect: async start => { teardown = await start(); },
    inject() {},
    tools: { register(tool) { if (tool.name === 'chrome_status') status = tool; } },
  });
  const result = await status.execute({}, { signal: new AbortController().signal });
  assert.equal(result.hostCore, nativeStatus());
  assert.equal(teardown(), closing.promise);
  assert.equal(stop.mock.callCount(), 1);
  closing.resolve();
});

async function registered(t, allowed) {
  const old = process.env.DSH_CHROME_USE_ALLOWED_ACTIONS;
  t.after(() => {
    if (old === undefined) delete process.env.DSH_CHROME_USE_ALLOWED_ACTIONS;
    else process.env.DSH_CHROME_USE_ALLOWED_ACTIONS = old;
  });
  process.env.DSH_CHROME_USE_ALLOWED_ACTIONS = allowed;
  const tools = new Map();
  await apply({ effect: async () => {}, inject: () => {}, tools: { register: tool => tools.set(tool.name, tool) } });
  return tools;
}

test('deployment permissions reach registered executors before argument validation and host side effects', async t => {
  const tools = await registered(t, 'not_a_tool');
  const exec = { signal: AbortSignal.abort(new Error('reached execution')) };
  const diagnostics = new Set(['chrome_setup', 'chrome_status', 'chrome_pair', 'chrome_doctor', 'chrome_report']);
  for (const [name, definition] of tools) {
    if (diagnostics.has(name)) continue;
    await assert.rejects(definition.execute({}, exec), /ACTION_NOT_ALLOWED/, name);
  }
  const status = await tools.get('chrome_status').execute({}, { signal: new AbortController().signal });
  assert.deepEqual(status.allowedActions, []);
});

test('allowed batches still require permission for implicit lookups and individual actions', async t => {
  const tools = await registered(t, 'batch,chrome_click');
  const exec = { signal: AbortSignal.abort(new Error('reached execution')) };
  const batch = step => tools.get('chrome_batch').execute({ tabId: 7, plan: true, steps: [step] }, exec);
  await assert.rejects(batch({ action: 'click', target: { role: 'button', name: 'Save' } }), /ACTION_NOT_ALLOWED.*chrome_find/);
  await assert.rejects(batch({ action: 'key', args: { key: 'Tab' } }), /ACTION_NOT_ALLOWED.*chrome_key/);
  await assert.rejects(batch({ action: 'click', args: { ref: 'r' } }), /reached execution/);
});

test('bridgeOptions stays part of the public surface', () => {
  assert.equal(typeof bridgeOptions, 'function');
  const options = bridgeOptions({}, '/tmp/dsh-chrome-use-test');
  assert.equal(options.baseStateDir, '/tmp/dsh-chrome-use-test');
  assert.equal(options.auto, true);
});
