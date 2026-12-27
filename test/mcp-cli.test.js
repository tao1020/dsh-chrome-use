import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { createInterface } from 'node:readline';
import { runCli } from '../src/mcp.js';

test('stdio initializes, lists restricted tools and stops the bridge once on EOF', { timeout: 5000 }, async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const lines = createInterface({ input: output });
  const replies = lines[Symbol.asyncIterator]();
  let stops = 0;
  const bridge = { stop() { stops++; }, call: assert.fail, status: assert.fail, pair: assert.fail };
  const running = runCli({ input, output, bridge, env: {}, handleSignals: false });
  async function request(id, method, params) {
    input.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    const reply = JSON.parse((await replies.next()).value);
    assert.equal(reply.id, id);
    assert.equal(reply.error, undefined);
    return reply.result;
  }
  try {
    const init = await request(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    assert.equal(init.protocolVersion, '2025-06-18');
    input.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    const { tools } = await request(2, 'tools/list', {});
    assert.ok(tools.some(t => t.name === 'chrome_snapshot'));
    assert.ok(!tools.some(t => ['chrome_key', 'chrome_paste', 'chrome_cdp'].includes(t.name)));
  } finally {
    input.end();
    await running;
    lines.close();
  }
  assert.equal(stops, 1);
});
