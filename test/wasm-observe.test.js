import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { initRust, withScratch } from '../extension/rust-core.js';
import { diffEntries } from '../extension/observe-diff.js';

const wasm = await readFile(new URL('../extension/core.wasm', import.meta.url));

test('worker memory starts small, supports the full scratch budget, and is capped', () => {
  const core = new WebAssembly.Instance(new WebAssembly.Module(wasm)).exports;
  assert.ok(core.memory.buffer.byteLength <= 256 * 1024);
  const max = 8 * 1024 * 1024;
  for (const bytes of [2, 1024, 32768, 256 * 1024, max]) {
    const ptr = core.reserve(bytes);
    assert.ok(ptr && !(ptr % 8) && ptr + bytes <= core.memory.buffer.byteLength);
  }
  const ptr = core.reserve(max);
  const units = new Uint16Array(core.memory.buffer, ptr, max / 2);
  units.fill(65);
  const n = units.length - 1;
  assert.equal(core.mask(ptr, n, 1, n, 0), n);
  assert.equal(units[n - 1], 0x2022);
  assert.equal(core.reserve(max + 1), 0);
  assert.throws(() => core.memory.grow(161 - core.memory.buffer.byteLength / 65536), RangeError);
});

test('Rust observations preserve reference priority, duplicate order, unusual labels and all changes', async () => {
  let seed = 0x1729;
  const rng = n => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 8) % n;
  const rows = n => Array.from({ length: n }, () => ({
    ref: [undefined, `old${rng(30)}`, `current${rng(12)}`][rng(3)],
    role: ['a\0b', 'a', 'button'][rng(3)],
    name: ['b\0c', 'c', '\ud800', null, undefined, `测试${rng(30)}`][rng(6)],
    disabled: Boolean(rng(2)), selected: Boolean(rng(2)), checked: ['mixed', true, false][rng(3)],
  }));
  // Freeze results without Wasm: the JS matcher is the independent oracle.
  const cases = [0, 1, 23, 24, 100, 200, 2000, ...Array.from({ length: 64 }, () => rng(200))].map(size => {
    const before = rows(size), after = rows(size + (size < 200 ? rng(60) : 0));
    return { before, after, expected: diffEntries(before, after) };
  });
  assert.equal(await initRust(wasm), true);
  for (const { before, after, expected } of cases) assert.deepEqual(diffEntries(before, after), expected);
  const initial = rows(100);
  const marker = withScratch(4096, (_, ptr, buffer) => new Uint8Array(buffer, ptr, 4096).fill(255));
  assert.deepEqual(diffEntries(initial, initial), { added: 0, removed: 0, updated: 0, lines: [] });
  assert.ok(marker.some(byte => byte !== 255));
  assert.deepEqual(withScratch(256, (core, ptr, buffer) => {
    new Uint16Array(buffer, ptr, 128).fill(65535);
    return [core.match_rows(ptr, 4, 2), core.match_rows(ptr + 8, 1, 1), core.match_rows(ptr, -1, 10)];
  }), [-1, -1, -1]);
});

test('missing, stale or invalid Wasm leaves synchronous JS available', async () => {
  const missing = await import('../extension/rust-core.js?missing');
  assert.equal(await missing.initRust(), false);
  const invalid = await import('../extension/rust-core.js?invalid');
  assert.equal(await invalid.initRust(new Uint8Array([0, 1, 2])), false);
  assert.equal(invalid.withScratch(2, () => 1), undefined);
  assert.equal(withScratch(8388609, () => 1), undefined);
  assert.equal(withScratch(64, () => withScratch(2, () => 1)), undefined);
  assert.equal(withScratch(64, () => { throw new WebAssembly.RuntimeError('trap'); }), undefined);
  assert.equal(withScratch(64, core => core.core_abi()), 1);
});

test('a late compile after the worker deadline cannot silently switch modes', async t => {
  const delayed = await import('../extension/rust-core.js?delayed');
  const gate = Promise.withResolvers();
  const compile = WebAssembly.compile;
  t.mock.method(WebAssembly, 'compile', (source, ...rest) => source === wasm ? gate.promise : compile(source, ...rest));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const ready = delayed.initRust(wasm);
  t.mock.timers.tick(1500);
  assert.equal(await ready, false);
  gate.resolve(new WebAssembly.Module(wasm));
  await gate.promise;
  assert.equal(await delayed.initRust(wasm), false);
  assert.equal(delayed.withScratch(64, () => true), undefined);
});
