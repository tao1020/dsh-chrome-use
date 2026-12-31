import test from 'node:test';
import assert from 'node:assert/strict';
import { registerCatalog } from '../src/tool-catalog.js';
import { TOOLS } from '../extension/protocol.js';

function fixture(mode = 'tiered', allowed = () => true, legacy = false) {
  const core = new Map();
  let source;
  registerCatalog({ register: tool => core.set(tool.name, tool), include: legacy ? undefined : value => { source = value; } }, TOOLS, mode, allowed);
  return { core, source, loader: core.get('chrome_load_tools') };
}

test('static tool fallback preserves every definition and its order on legacy or unknown hosts', () => {
  for (const { core, source } of [fixture('static'), fixture('typo'), fixture('tiered', undefined, true)]) {
    assert.deepEqual([...core.values()], TOOLS);
    assert.equal(source, undefined);
  }
});

test('tiered tools isolate agents even with equal IDs, preserve definition identity and load atomically', async () => {
  const { core, source, loader } = fixture();
  const agent = { id: 'same' };
  const other = { id: 'same' };
  const exec = { agent, signal: new AbortController().signal };
  const names = loader.parameters.properties.tools.items.enum;
  assert.equal(names.length + core.size, TOOLS.length + 1);
  assert.deepEqual(source.getAll().map(t => t.name), names.map(n => `chrome_${n}`));
  assert.equal(source.get('chrome_batch', agent), undefined);
  await assert.rejects(loader.execute({ tools: ['batch', 'bogus'] }, exec), /INVALID_ARGUMENT/);
  await assert.rejects(loader.execute({ tools: names }, { ...exec, signal: AbortSignal.abort() }), /abort/i);
  await assert.rejects(loader.execute({ tools: names }, { signal: exec.signal }), /AGENT_REQUIRED/);
  assert.deepEqual(source.getAll(agent), []);
  const [result] = await Promise.all(['batch', 'batch', 'upload'].map(action => loader.execute({ tools: [action] }, exec)));
  assert.deepEqual(Object.keys(result).sort(), [...loader.output.schema.required].sort());
  assert.deepEqual(result.requested, ['chrome_batch']);
  assert.match(result.note, /next step/);
  assert.deepEqual(source.getAll(agent).map(t => t.name), ['chrome_batch', 'chrome_upload']);
  assert.deepEqual(source.getAll(other), []);
  await loader.execute({ tools: names }, exec);
  for (const tool of TOOLS) assert.equal(core.get(tool.name) ?? source.get(tool.name, agent), tool);
});

test('unavailable actions are not discoverable or loadable in a restricted catalog', async () => {
  const { core, source, loader } = fixture('tiered', name => ['status', 'upload'].includes(name));
  assert.deepEqual([...core.keys()], ['chrome_status', 'chrome_load_tools']);
  assert.deepEqual(loader.parameters.properties.tools.items.enum, ['upload']);
  await assert.rejects(loader.execute({ tools: ['cdp'] }, { agent: {}, signal: new AbortController().signal }), /INVALID_ARGUMENT/);
  assert.equal(source.get('chrome_cdp'), undefined);
});

function compact(allowed = () => true) {
  const core = new Map();
  let source;
  const tools = {
    register: tool => core.set(tool.name, tool),
    include: registry => { source = registry; },
    getRegistration: (name, agent) => agent.hidden === name ? undefined : source.get(name, agent),
    checkGuards: exec => exec.agent.block === exec.name ? { reason: 'blocked' } : undefined,
  };
  const definitions = TOOLS.map(tool => ({
    ...tool,
    execute: async (args, exec) => ({ args, owner: exec.agent.id, name: exec.name }),
    output: { render: (args, value) => [tool.name, args, value] },
    isConcurrencySafe: args => tool.name === 'chrome_snapshot' && args.tabId === 7,
  }));
  registerCatalog(tools, definitions, undefined, allowed);
  const exec = { agent: { id: 42 }, signal: new AbortController().signal };
  return { core, source, exec, help: core.get('chrome_help'), call: core.get('chrome_call') };
}

test('compact default keeps SDK fixed and delegates renderer, context and scheduling', async () => {
  const { core, source, exec, help, call } = compact();
  assert.deepEqual([...core.keys()], ['chrome_help', 'chrome_call']);
  assert.equal(source.getAll().length, TOOLS.length);
  assert.deepEqual(source.getAll(exec.agent), []);
  assert.equal((await help.execute({}, exec)).actions.length, TOOLS.length);
  const detail = await help.execute({ name: 'chrome_snapshot' }, exec);
  assert.deepEqual(detail.parameters, TOOLS.find(t => t.name === detail.name).parameters);
  const args = { tabId: 7 };
  assert.equal(call.isConcurrencySafe({ name: 'snapshot', args }), true);
  assert.equal(call.isConcurrencySafe({ name: 'click', args }), false);
  assert.deepEqual(await call.execute({ name: 'snapshot', args }, exec), { args, owner: 42, name: detail.name });
  const image = { image: { attachmentId: 'x' } };
  assert.deepEqual(call.output.render({ name: 'screenshot', args }, image), ['chrome_screenshot', args, image]);
  assert.deepEqual(source.getAll(exec.agent), []);
});

test('compact catalog enforces deployment, scope, guards and cancellation on every call', async () => {
  const { exec, help, call } = compact(action => action !== 'upload');
  exec.agent.hidden = 'chrome_cdp';
  exec.agent.block = 'chrome_click';
  const { actions } = await help.execute({}, exec);
  for (const name of ['upload', 'cdp', 'chrome_call', 'constructor']) {
    assert.ok(!actions.includes(name));
    for (const tool of [help, call]) await assert.rejects(tool.execute({ name }, exec), /ACTION_NOT_ALLOWED/);
  }
  await assert.rejects(call.execute({ name: 'click' }, exec), /blocked/);
  await assert.rejects(call.execute({ name: 'tabs' }, { ...exec, signal: AbortSignal.abort() }), /abort/i);
  await assert.rejects(call.execute({ name: 'tabs' }, { signal: exec.signal }), /AGENT_REQUIRED/);
});
