import test from 'node:test';
import assert from 'node:assert/strict';
import { createToolRegistry } from '../src/mcp-tools.js';

test('standalone MCP keeps Feishu read-only even when the page is editable', async () => {
  const bridge = { status: assert.fail, pair: assert.fail, async call(action) {
    assert.equal(action, 'feishu_read');
    return { capabilities: { readBlocks: true, write: true, exportMarkdown: true } };
  } };
  const registry = createToolRegistry({ bridge, owner: 'test', allowed: null });
  const names = registry.listTools().map(tool => tool.name).filter(name => name.startsWith('chrome_feishu_'));
  assert.deepEqual(names, ['chrome_feishu_read']);
  const result = await registry.callTool('chrome_feishu_read', { tabId: 1, op: 'inspect' });
  assert.deepEqual(result.capabilities, { readBlocks: true, write: false, exportMarkdown: false });
  await assert.rejects(registry.callTool('chrome_feishu_edit', { tabId: 1, op: 'append', markdown: 'draft' }), /UNKNOWN_TOOL/);
});

test('standalone MCP excludes clipboard tools even when explicitly allowed', async () => {
  const bridge = { call: assert.fail, status: assert.fail, pair: assert.fail };
  for (const allowed of [null, new Set(['key', 'paste', 'fill'])]) {
    const registry = createToolRegistry({ bridge, owner: 'test', allowed });
    const names = registry.listTools().map(tool => tool.name);
    assert.ok(names.includes('chrome_fill'));
    for (const [name, args] of [
      ['chrome_key', { tabId: 1, key: 'ctrl+v' }],
      ['chrome_key', { tabId: 1, key: 'v', command: 'paste' }],
      ['chrome_paste', { tabId: 1 }],
    ]) {
      assert.ok(!names.includes(name));
      await assert.rejects(registry.callTool(name, args), /UNKNOWN_TOOL/);
    }
  }
});
