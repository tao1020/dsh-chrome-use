import test from 'node:test';
import assert from 'node:assert/strict';
import { CAPABILITIES, FEISHU_DOCS, TOOLS, validateArgs } from '../extension/protocol.js';
import { apply } from '../src/index.js';

test('Feishu tools expose the documented contract and reject ambiguous combinations', () => {
  assert.ok(TOOLS.some(tool => tool.name === 'chrome_feishu_read'));
  assert.ok(TOOLS.some(tool => tool.name === 'chrome_feishu_export'));
  assert.ok(CAPABILITIES.includes(FEISHU_DOCS));
  assert.doesNotThrow(() => validateArgs('chrome_feishu_read', { tabId: 1, op: 'inspect' }));
  assert.doesNotThrow(() => validateArgs('chrome_feishu_read', { tabId: 1, op: 'blocks', maxBlocks: 2 }));
  assert.doesNotThrow(() => validateArgs('chrome_feishu_read', { tabId: 1, op: 'find', heading: '风险', text: '配置', type: 'paragraph' }));
  assert.doesNotThrow(() => validateArgs('chrome_feishu_read', { tabId: 1, op: 'blocks', cursor: 'token', maxChars: 1000 }));
  assert.doesNotThrow(() => validateArgs('chrome_feishu_export', { tabId: 1, op: 'markdown' }));
  for (const [name, args, pattern] of [
    ['chrome_feishu_read', { tabId: 1, op: 'inspect', cursor: 'x' }, /inspect accepts only/],
    ['chrome_feishu_read', { tabId: 1, op: 'blocks', heading: 'x' }, /does not accept heading/],
    ['chrome_feishu_read', { tabId: 1, op: 'find' }, /requires at least one/],
    ['chrome_feishu_read', { tabId: 1, op: 'find', type: 'bogus' }, /INVALID_ARGUMENT: type/],
    ['chrome_feishu_read', { tabId: 1, op: 'blocks', cursor: 'x', scroll: true }, /do not set scroll/],
    ['chrome_feishu_export', { tabId: 1, op: 'attachment' }, /INVALID_ARGUMENT: op/],
    ['chrome_feishu_export', { tabId: 1, op: 'markdown', outputDir: '/tmp/x' }, /INVALID_ARGUMENT: outputDir/],
  ]) assert.throws(() => validateArgs(name, args), pattern, `${name} ${JSON.stringify(args)}`);
});

test('deployment allowlist keeps Feishu read and export permissions separate', async t => {
  const previous = process.env.DSH_CHROME_USE_ALLOWED_ACTIONS;
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_CHROME_USE_ALLOWED_ACTIONS;
    else process.env.DSH_CHROME_USE_ALLOWED_ACTIONS = previous;
  });
  process.env.DSH_CHROME_USE_ALLOWED_ACTIONS = 'feishu_read';
  const tools = new Map();
  await apply({ effect: async () => {}, inject: () => {}, tools: { register: tool => tools.set(tool.name, tool) } });
  const abort = () => ({ signal: AbortSignal.abort(new Error('reached execution')) });
  assert.ok(tools.has('chrome_feishu_read'));
  await assert.rejects(tools.get('chrome_feishu_export').execute({ tabId: 1, op: 'markdown' }, abort()), /ACTION_NOT_ALLOWED.*chrome_feishu_export/);
  await assert.rejects(tools.get('chrome_feishu_read').execute({ tabId: 1, op: 'inspect' }, abort()), /reached execution/);
  const status = await tools.get('chrome_status').execute({}, { signal: new AbortController().signal });
  assert.deepEqual(status.allowedActions, ['feishu_read']);
});
