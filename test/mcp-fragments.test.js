import test from 'node:test';
import assert from 'node:assert/strict';
import { LineDecoder, MAX_REQUEST_BYTES } from '../src/mcp-protocol.js';

function collect(maxBytes) {
  const events = [];
  const decoder = new LineDecoder({ maxBytes, onLine: s => events.push(s), onOverflow: () => events.push(null) });
  return { decoder, events };
}

test('fragmented lines copy input, count CR before stripping, and report overflow only at LF or EOF', () => {
  const { decoder, events } = collect(8192);
  const chunk = Buffer.alloc(4096, 97);
  decoder.push(chunk);
  chunk.fill(98);
  decoder.push(chunk.subarray(1));
  decoder.push('\r\n');
  assert.deepEqual(events, ['a'.repeat(4096) + 'b'.repeat(4095)]);
  decoder.push(chunk);
  decoder.push(chunk);
  decoder.push('\r');
  decoder.push('discard');
  assert.equal(events.length, 1);
  decoder.push('\n\nnext\r\n');
  decoder.push(Buffer.alloc(65537));
  decoder.end();
  decoder.end();
  decoder.push('tail\r');
  decoder.end();
  assert.deepEqual(events.slice(1), [null, '', 'next', null, 'tail']);
});

test('callbacks see reset decoder state before later lines from the same chunk', () => {
  const events = [];
  const decoder = new LineDecoder({
    maxBytes: 8192,
    onLine(line) {
      events.push(line.length);
      if (line.length === 4097) decoder.push('in\n');
    },
    onOverflow() {
      events.push(null);
      decoder.push('new\n');
    },
  });
  decoder.push(Buffer.alloc(4096));
  decoder.push('x\nnext\n');
  decoder.push(Buffer.alloc(8193));
  decoder.push('discard\na\n');
  assert.deepEqual(events, [4097, 2, 4, null, 3, 1]);
});

test('arbitrary bytes decode like Buffer.toString across fragment boundaries', () => {
  const bytes = Buffer.concat([
    Buffer.alloc(65535, 65), Buffer.from('🌍\r\n\n\uFEFF\0\n'),
    Buffer.alloc(4095, 66), Buffer.from([0xed, 0xa0, 0x80, 10, 0xff, 0xc0, 0x80, 10]),
    Buffer.alloc(4096, 67), Buffer.from([0xf0, 0x9f, 0x8c]),
  ]);
  const expected = bytes.toString('utf8').split('\n').map(s => s.replace(/\r$/, ''));
  for (const step of [1, 257, 4095, 4096, 65536, bytes.length]) {
    const { decoder, events } = collect(MAX_REQUEST_BYTES);
    for (let i = 0; i < bytes.length; i += step) decoder.push(bytes.subarray(i, i + step));
    decoder.end();
    assert.deepEqual(events, expected);
  }
});

test('dense empty lines and oversized fragmented requests preserve callback order', () => {
  let count = 0;
  const decoder = new LineDecoder({ onLine(line) { assert.equal(line, ''); count++; } });
  decoder.push(Buffer.alloc(1024 * 1024, 10));
  decoder.end();
  assert.equal(count, 1024 * 1024);
  const stream = collect(MAX_REQUEST_BYTES);
  stream.decoder.push('start');
  stream.decoder.push(Buffer.concat([Buffer.alloc(MAX_REQUEST_BYTES), Buffer.from('\nok\n\r\nabc')]));
  assert.deepEqual(stream.events, [null, 'ok', '']);
  stream.decoder.end();
  assert.deepEqual(stream.events, [null, 'ok', '', 'abc']);
});

test('rejects invalid byte limits before accepting input', () => {
  for (const n of [NaN, Infinity, -Infinity, 0, -1, 1.5, 2 ** 53]) {
    assert.throws(() => collect(n), /maxBytes/);
  }
});
