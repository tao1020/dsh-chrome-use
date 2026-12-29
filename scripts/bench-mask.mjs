// Synthetic only. Measure the public dispatch including transfer, decode and wipe.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { maskText } from '../extension/mask-text.js';
import { initRust } from '../extension/rust-core.js';
import { execFileSync } from 'node:child_process';

// Run in separate processes with node --expose-gc scripts/bench-mask.mjs memory js|wasm.
// These are single-call deltas, not peak RSS. Include the instance setup separately.
if (process.argv[2] === 'memory') {
  const mode = process.argv[3];
  assert.ok(global.gc && ['js', 'wasm'].includes(mode), 'use --expose-gc and memory js|wasm');
  const text = 'demo,id42,'.repeat(100000);
  text.charCodeAt(0);
  const bytes = await readFile(new URL('../extension/core.wasm', import.meta.url));
  global.gc();
  const base = process.memoryUsage();
  if (mode === 'wasm') assert.equal(await initRust(bytes), true);
  global.gc();
  const warm = process.memoryUsage();
  const out = maskText(text, ['demo', 'id42']);
  out.charCodeAt(0);
  const after = process.memoryUsage();
  assert.equal(out, '••••,'.repeat(200000));
  const delta = (x, y) => Math.round((x.heapUsed + x.external - y.heapUsed - y.external) / 1024);
  console.log(`${mode} 1M heap + external: setup ${delta(warm, base)} KiB, call ${delta(after, warm)} KiB`);
  process.exit(0);
}

const rows = [
  ['small', 'label: demo', 'demo', 64],
  ['miss', 'row value ', 'demo', 100000],
  ['sparse', 'demo' + '.'.repeat(99996), 'demo', 100000],
  ['dense 8k', 'demo,', 'demo', 8192],
  ['dense', 'demo,', 'demo', 100000],
  ['table', 'id: demo, value: 12\n', 'demo', 100000],
  ['unicode', '名字:示例😀\n', '示例', 100000],
  ['overlap', 'ab', 'ababa', 100000],
  ['work cap', 'a', 'a'.repeat(40), 100000],
  ['dense 1M', 'demo,', 'demo', 1000000],
  ['pair miss', 'row value ', ['demo', 'id42'], 100000],
  ['pair', 'demo,id42,', ['demo', 'id42'], 100000],
  ['pair overlap', 'abcdef!', ['abcd', 'cdef'], 100000],
  ['pair 1M', 'demo,id42,', ['demo', 'id42'], 1000000],
].map(([name, unit, pattern, size]) => ({ name, text: unit.repeat(Math.ceil(size / unit.length)).slice(0, size),
  patterns: Array.isArray(pattern) ? pattern : [pattern] }));

function measure({ text, patterns }) {
  const run = () => maskText(text, patterns).charCodeAt(0); // flatten JS ropes
  for (let i = 0; i < 10; i++) run();
  const samples = [];
  const count = text.length < 1000 ? 1000 : text.length < 100000 ? 5 : 1;
  for (let i = 0; i < 100; i++) {
    const start = performance.now();
    for (let j = 0; j < count; j++) run();
    samples.push((performance.now() - start) * 1000 / count);
  }
  samples.sort((a, b) => a - b);
  return [49, 94, 98].map(i => +samples[i].toFixed(3));
}
if (process.argv[2] === 'js') {
  console.log(JSON.stringify(rows.map(measure)));
} else {
  const expected = rows.map(row => maskText(row.text, row.patterns));
  assert.equal(await initRust(await readFile(new URL('../extension/core.wasm', import.meta.url))), true);
  rows.forEach((row, i) => assert.equal(maskText(row.text, row.patterns), expected[i]));
  const js = JSON.parse(execFileSync(process.execPath, [process.argv[1], 'js'], { timeout: 120000 }));
  console.log('10 warmups, 100 samples, P50/P95/P99 in µs');
  rows.forEach((row, i) => {
    const ready = measure(row);
    console.log(`${row.name}: JS ${js[i]}, ready ${ready}, ${(js[i][0] / ready[0]).toFixed(2)}x`);
  });
}
