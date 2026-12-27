import test from 'node:test';
import assert from 'node:assert/strict';
import { createToolRegistry } from '../src/mcp-tools.js';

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
