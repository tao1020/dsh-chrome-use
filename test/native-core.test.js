import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nativeJob, nativeStatus } from '../src/native.js';
import { decodeCanonical } from '../src/base64.js';

test('canonical decoder rejects non-zero pad bits, aliases, invalid UTF-16 and oversize inputs', () => {
  if (process.env.DSH_CHROME_USE_DISABLE_RUST === '1') assert.equal(nativeStatus(), 'js-disabled');
  else if (process.env.DSH_CHROME_USE_REQUIRE_RUST === '1') assert.equal(nativeStatus(), 'rust-napi-v1');
  for (const value of [null, '', 'AAAA\n', 'YQ', '====', 'YQ\t=', 'YQ==YQ==', 'AA-_', 'YR==', 'ZGb=',
    ' /w=', 'ŢAAA', 'ŁAAA', 'YQĽĽ', 'éAAA', '\ud800ABC', '😀AA', 'AAAA'.repeat(7 * 256 * 1024 + 1)]) assert.equal(decodeCanonical(value), null);
  for (const size of [1, 2, 3, 127, 4096, 65537, 7 * 768 * 1024]) {
    const bytes = Buffer.alloc(size, 251);
    assert.deepEqual(decodeCanonical(bytes.toString('base64')), bytes);
  }
  for (const char of 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/') {
    for (const data of [`A${char}==`, `AA${char}=`]) {
      const bytes = Buffer.from(data, 'base64');
      const expected = bytes.toString('base64') === data ? bytes : null;
      assert.deepEqual(decodeCanonical(data), expected);
    }
  }
});

test('large decoded buffers do not pin the encoded size; small pooled neighbors survive', () => {
  const neighbor = Buffer.allocUnsafe(16).fill(23);
  const keep = decodeCanonical('YQ==');
  const bytes = Buffer.alloc(1024 * 1024, 171);
  const decoded = decodeCanonical(bytes.toString('base64'));
  assert.deepEqual(decoded, bytes);
  assert.equal(decoded.buffer.byteLength, bytes.length);
  assert.deepEqual(neighbor, Buffer.alloc(16, 23));
  assert.equal(keep.toString(), 'a');
});

test('worker queue holds slots until completion and drops aborted waiting requests', async () => {
  const running = new AbortController(), queued = new AbortController();
  let finish;
  const wait = new Promise(resolve => { finish = resolve; });
  const first = nativeJob(running.signal, () => wait);
  const second = nativeJob(undefined, () => wait);
  const skip = nativeJob(queued.signal, () => assert.fail('canceled job must not start'));
  queued.abort();
  await assert.rejects(skip, { name: 'AbortError' });
  running.abort();
  const order = [];
  const jobs = Array.from({ length: 32 }, (_, i) => nativeJob(undefined, () => order.push(i)));
  await assert.rejects(nativeJob(undefined, () => {}), /NATIVE_BUSY/);
  assert.deepEqual(order, []);
  finish(42);
  await assert.rejects(first, { name: 'AbortError' });
  assert.equal(await second, 42);
  await Promise.all(jobs);
  assert.deepEqual(order, Array.from({ length: 32 }, (_, i) => i));
  await assert.rejects(nativeJob(undefined, () => { throw new Error('worker failed'); }), /worker failed/);
  assert.equal(await nativeJob(undefined, () => 7), 7);
});
