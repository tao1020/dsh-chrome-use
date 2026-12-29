import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { initRust, withScratch } from '../extension/rust-core.js';
import { maskText } from '../extension/mask-text.js';

const bytes = await readFile(new URL('../extension/core.wasm', import.meta.url)).catch(error => {
  if (error.code !== 'ENOENT' || process.env.DSH_CHROME_USE_REQUIRE_RUST === '1') throw error;
});

// Freeze JS results before initialization, including the work budget and
// lookahead. Direct ABI checks below must succeed independently of dispatch.
const cases = [];
function add(text, pattern, end = text.length, other = '') {
  const patterns = other ? [pattern, other] : [pattern];
  cases.push({ text, pattern, other, patterns, end, expected: maskText(text, patterns, end) });
}
for (const [unit, a, b] of [['abcdef!', 'abcd', 'cdef'], ['abcdef!', 'abcdef', 'b'],
  ['abcdef!', 'abc', 'abcdef'], ['a', 'a'.repeat(16), 'a'.repeat(17)], ['demo,id42,', 'demo', 'id42']]) {
  const text = unit.repeat(12000 / unit.length + 1);
  for (let cut = 0; cut <= unit.length; cut++) add(text, a, text.length - cut, b);
}
for (const [unit, pattern] of [['abcabc', 'abc'], ['ababa!', 'aba'], ['aaaa!', 'aa'],
  ['\ufeff😃字\0', '字'], ['\ud800x\udc00', 'x'], ['😃', '\ud83d'], ['•a•', '•a•'],
  ['a', 'a'.repeat(32)], ['a', 'a'.repeat(33)], ['a', 'a'.repeat(64)]]) {
  const text = unit.repeat(Math.ceil(9000 / unit.length)) + 'tail';
  for (const end of [0, 1, text.length - 5, text.length]) add(text, pattern, end);
}
let seed = 42;
function pick(n) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return (seed >>> 8) % n;
}
for (let i = 0; i < 400; i++) {
  const text = Array.from({ length: 128 }, () => 'aba字\ud800\udc00\0'[pick(7)]).join('');
  const start = pick(100);
  add(text, text.slice(start, start + 1 + pick(9)), pick(129), i % 2 ? text.slice(10, 11 + pick(5)) : '');
}

test('mask kernel and dispatch agree with JS on UTF-16, cuts, overlaps and work limits', { skip: !bytes }, async () => {
  assert.equal(await initRust(bytes), true);
  // Seed the small retained buffer: a JS-only fallback would leave it intact.
  const dense = 'demo,'.repeat(2000);
  const size = (dense.length + 4) * 2;
  const marker = withScratch(size, (_, ptr, buffer) => new Uint8Array(buffer, ptr, size).fill(1));
  assert.equal(maskText(dense, ['demo']), '••••,'.repeat(2000));
  assert.ok(marker.every(byte => byte === 0));
  for (const { text, pattern, other, patterns, end, expected } of cases) {
    const result = withScratch((text.length + pattern.length + other.length) * 2, (api, ptr, buffer) => {
      const input = text + pattern + other;
      const units = new Uint16Array(buffer, ptr, input.length);
      for (let i = 0; i < input.length; i++) units[i] = input.charCodeAt(i);
      const length = api.mask(ptr, text.length, pattern.length, end, other.length);
      if (length >= 0 && length <= end) return String.fromCharCode(...units.subarray(0, length));
    }, { sensitive: true });
    assert.equal(result, expected);
    assert.equal(maskText(text, patterns, end), expected);
  }
  assert.deepEqual(withScratch(256, (api, ptr) => [api.mask(ptr, 4, 0, 4), api.mask(ptr, 4, 2, 5),
    api.mask(ptr, 4, 5, 4), api.mask(ptr, 66, 65, 66), api.mask(ptr, 0xffffffff, 2, 4)]), [-1, -1, -1, -1, -1]);
});

test('multi-pattern overlap and unsupported sizes remain masked', () => {
  assert.equal(maskText('abcd!'.repeat(2000), ['abc', 'bcd']), '••••!'.repeat(2000));
  assert.equal(maskText('a'.repeat(9000), ['a'.repeat(65)]), '••••');
  assert.equal(maskText('abc'.repeat(3000), [, 'abc']), '•••'.repeat(3000));
  assert.equal(maskText('abc'.repeat(3000), ['abc', 'b', 'c']), '•••'.repeat(3000));
  assert.equal(maskText(null, ['x']), null);
});
