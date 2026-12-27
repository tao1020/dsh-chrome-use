// Offline DOM doubles: JS traversal and formatting only, not Chrome layout or CDP.
// Pass an optional checkout path to run the same fixture against an older build.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = process.argv[2] ?? fileURLToPath(new URL('../', import.meta.url));
const { DEEP_SELECTOR_HELPER, MARKDOWN_FN } = await import(pathToFileURL(resolve(root, 'extension/page-content.js')));
const render = new Function(`return (${MARKDOWN_FN})`)();
const select = new Function(`${DEEP_SELECTOR_HELPER} return queryDeepAll;`)();
const warmup = 10, samples = 100;

function measure(size) {
  const rows = Array.from({ length: size }, (_, i) => `测试段落 ${i} `.padEnd(48, '文'));
  const body = { nodeType: 1, tagName: 'BODY', childNodes: rows.map(nodeValue => ({
    nodeType: 1, tagName: 'P', childNodes: [{ nodeType: 3, nodeValue }],
  })) };
  const expected = rows.join('\n\n');
  const times = [];
  for (let i = -warmup; i < samples; i++) {
    const start = performance.now();
    const result = render(body, 1000000, true, true);
    const elapsed = performance.now() - start;
    assert.equal(result.value, expected);
    assert.equal(result.truncated, false);
    if (i >= 0) times.push(elapsed);
  }
  times.sort((a, b) => a - b);
  const percentile = p => Number(times[Math.ceil(p * samples) - 1].toFixed(3));
  return { size, chars: expected.length, p50Ms: percentile(.5), p95Ms: percentile(.95), p99Ms: percentile(.99) };
}

let visited = 0;
const matches = { *querySelectorAll() { for (let i = 0; i < 100000; i++) { visited++; yield { i }; } } };
assert.deepEqual(select(matches, 'p', 8).map(row => row.i), [0, 1, 2, 3, 4, 5, 6, 7]);
console.log(JSON.stringify({ node: process.version, arch: process.arch, warmup, samples,
  selector: { matches: 100000, limit: 8, visited }, markdown: [measure(2000), measure(8000)] }, null, 2));
