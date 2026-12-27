import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import {
  LineDecoder,
  JsonLineWriter,
  MCP_PROTOCOL_VERSIONS,
  LATEST_MCP_PROTOCOL_VERSION,
  MAX_REQUEST_BYTES,
  MAX_RESPONSE_BYTES,
  RPC_ERRORS,
  isPlainObject,
  isValidRequestId,
  requestIdKey,
  rpcResult,
  rpcError,
} from '../src/mcp-protocol.js';

test('bounded constants and JSON-RPC helpers have the expected shape', () => {
  assert.equal(MAX_REQUEST_BYTES, 1024 * 1024);
  assert.equal(MAX_RESPONSE_BYTES, 4 * 1024 * 1024);
  assert.equal(LATEST_MCP_PROTOCOL_VERSION, MCP_PROTOCOL_VERSIONS[0]);
  assert.deepEqual(rpcResult(1, { ok: true }), { jsonrpc: '2.0', id: 1, result: { ok: true } });
  assert.deepEqual(rpcError('a', RPC_ERRORS.INVALID_PARAMS, 'bad', { key: 1 }), {
    jsonrpc: '2.0',
    id: 'a',
    error: { code: RPC_ERRORS.INVALID_PARAMS, message: 'bad', data: { key: 1 } },
  });
  assert.equal('data' in rpcError(null, RPC_ERRORS.PARSE_ERROR, 'bad').error, false);
  assert.equal(isPlainObject({}), true);
  assert.equal(isPlainObject(null), false);
  assert.equal(isPlainObject([]), false);
  assert.equal(isValidRequestId(0), true);
  assert.equal(isValidRequestId('1'), true);
  assert.equal(isValidRequestId(null), false);
  assert.equal(isValidRequestId(NaN), false);
  assert.notEqual(requestIdKey(1), requestIdKey('1'));
});

test('LineDecoder decodes split UTF-8 chunks, CRLF, multiple lines and a trailing line', () => {
  const lines = [];
  const decoder = new LineDecoder({ maxBytes: 1024, onLine: line => lines.push(line) });
  const payload = Buffer.from('{"text":"你好"}\r\n{"n":2}\n', 'utf8');
  // Split inside the multi-byte UTF-8 characters.
  decoder.push(payload.subarray(0, 10));
  decoder.push(payload.subarray(10, 13));
  decoder.push(payload.subarray(13));
  assert.deepEqual(lines, ['{"text":"你好"}', '{"n":2}']);
  decoder.push('{"tail":true}');
  decoder.end();
  assert.deepEqual(lines, ['{"text":"你好"}', '{"n":2}', '{"tail":true}']);
  decoder.end();
  assert.deepEqual(lines, ['{"text":"你好"}', '{"n":2}', '{"tail":true}']);
});

test('LineDecoder accepts a line at the byte limit and discards only oversized lines', () => {
  const lines = [];
  let overflows = 0;
  const decoder = new LineDecoder({ maxBytes: 5, onLine: line => lines.push(line), onOverflow: () => { overflows += 1; } });
  decoder.push('12345\n123456\nok\ntail');
  decoder.end();
  assert.deepEqual(lines, ['12345', 'ok', 'tail']);
  assert.equal(overflows, 1);

  // The overflow spans chunks: later chunks are discarded until the newline.
  decoder.push('abcdef');
  decoder.push('gh\nnext\n');
  decoder.push('toolong');
  decoder.end();
  assert.deepEqual(lines, ['12345', 'ok', 'tail', 'next']);
  assert.equal(overflows, 3);
});

test('LineDecoder handles empty lines and oversized trailing data at EOF', () => {
  const lines = [];
  let overflows = 0;
  const decoder = new LineDecoder({ maxBytes: 3, onLine: line => lines.push(line), onOverflow: () => { overflows += 1; } });
  decoder.push('\n\nabc\n');
  assert.deepEqual(lines, ['', '', 'abc']);
  decoder.push('abcd');
  decoder.end();
  assert.equal(overflows, 1);
  assert.deepEqual(lines, ['', '', 'abc']);
  assert.throws(() => new LineDecoder({ maxBytes: 0, onLine: () => {} }), /maxBytes/);
  assert.throws(() => new LineDecoder({}), /onLine/);
});

test('JsonLineWriter emits one complete JSON line per message in order', async () => {
  const output = new PassThrough();
  const chunks = [];
  output.on('data', chunk => chunks.push(chunk.toString('utf8')));
  const writer = new JsonLineWriter({ output, maxBytes: 1024 });
  await writer.write({ jsonrpc: '2.0', id: 1, result: { text: 'a\nb' } });
  await writer.write({ jsonrpc: '2.0', id: 2, result: {} });
  assert.equal(chunks.join(''), '{"jsonrpc":"2.0","id":1,"result":{"text":"a\\nb"}}\n{"jsonrpc":"2.0","id":2,"result":{}}\n');
  await writer.close();
  assert.equal(output.writableEnded, true);
  await assert.rejects(writer.write({ jsonrpc: '2.0', id: 3 }), error => error.code === 'OUTPUT_CLOSED');
  assert.throws(() => new JsonLineWriter({}), /writable output/);
});

test('JsonLineWriter rejects oversized responses without writing partial bytes', async () => {
  const output = new PassThrough();
  let written = '';
  output.on('data', chunk => { written += chunk.toString('utf8'); });
  const writer = new JsonLineWriter({ output, maxBytes: 16 });
  await assert.rejects(writer.write({ id: 1, result: '1234567890' }), error => error.code === 'RESPONSE_TOO_LARGE');
  await writer.write({ id: 1 });
  assert.equal(written, '{"id":1}\n');
  await writer.close();
});

test('JsonLineWriter waits for drain under backpressure and keeps message order', async () => {
  const received = [];
  const output = new Writable({
    highWaterMark: 1,
    write(chunk, _encoding, callback) {
      received.push(chunk.toString('utf8'));
      setTimeout(callback, 5);
    },
  });
  const writer = new JsonLineWriter({ output, maxBytes: 1024 });
  const first = writer.write({ n: 1 });
  const second = writer.write({ n: 2 });
  await Promise.all([first, second]);
  assert.equal(received.join(''), '{"n":1}\n{"n":2}\n');
  const finish = once(output, 'finish');
  await writer.close();
  await finish;
});

test('JsonLineWriter reports closed output during a pending drain', async () => {
  const output = new PassThrough({ highWaterMark: 1 });
  const writer = new JsonLineWriter({ output, maxBytes: 1024 });
  output.pause();
  const pending = writer.write({ n: 1 });
  output.destroy();
  await assert.rejects(pending, error => error.code === 'OUTPUT_CLOSED' || error.code === 'ERR_STREAM_PREMATURE_CLOSE');
  await writer.close();
});
