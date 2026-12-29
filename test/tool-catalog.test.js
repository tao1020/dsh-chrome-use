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
