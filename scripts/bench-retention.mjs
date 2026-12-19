// node --expose-gc scripts/bench-retention.mjs [baseline-checkout]
// Shared CDP fixture excluded from heap deltas. No browser or network.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

assert.ok(global.gc, 'run with --expose-gc');
const baseline = process.argv[2];
const { BrowserController } = await import(baseline
  ? pathToFileURL(resolve(baseline, 'extension/controller.js')).href
  : '../extension/controller.js');
const nodes = Array.from({ length: 20000 }, (_, i) => ({
  backendDOMNodeId: i + 1, name: { value: `Row ${i}` }, role: { value: 'button' },
}));
const event = { addListener() {} };
const controller = new BrowserController({
  runtime: { getURL: path => `chrome-extension://test/${path}` },
  tabs: { onRemoved: event, async get(id) { return { id, url: 'https://example.org/' }; } },
  debugger: {
    onDetach: event, onEvent: event, async attach() {}, async detach() {},
    async sendCommand(_, method) {
      if (method === 'Accessibility.getFullAXTree') return { nodes };
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
      if (method === 'Runtime.evaluate') return { result: { value: null } };
      return {};
    },
  },
});
const ids = Array.from({ length: 24 }, (_, i) => i + 1);
for (const tabId of ids) await controller.execute('claim', { tabId });
const heap = () => { global.gc(); return process.memoryUsage().heapUsed; };
const start = heap();
let peakRows = 0, live = 0;
const retainedMiB = [];
const durations = [];
for (let i = 0; i < 1000; i++) {
  const tabId = ids[i % ids.length];
  const before = performance.now();
  const result = await controller.execute('snapshot', { tabId, maxElements: 50 });
  durations.push(performance.now() - before);
  const state = controller.attached.get(tabId);
  assert.equal(result.nextOffset, 50);
  assert.equal(state.refs.size, 50);
  for (const [index, row] of result.elements.entries()) assert.equal(state.refs.get(row.ref).backendNodeId, index + 1);
  if (!result.snapshotId) { live++; assert.match(result.paginationNote, /live/); }
  assert.equal(result.snapshotId, state.snapshot?.id);
  const rows = Array.from(controller.attached.values()).reduce((n, tab) => n + (tab.snapshot?.total ?? 0), 0);
  peakRows = Math.max(peakRows, rows);
  if (!baseline) assert.ok(rows <= 200000);
  if ((i + 1) % 200 === 0) retainedMiB.push(+((heap() - start) / 1048576).toFixed(2));
}
if (!baseline) assert.ok(live > 0);
for (const tabId of ids) await controller.execute('release', { tabId });
assert.equal(controller.attached.size, 0);
durations.sort((a, b) => a - b);
console.log({ node: process.version, calls: durations.length, tabs: ids.length, peakRows, live, retainedMiB,
  releasedMiB: +((heap() - start) / 1048576).toFixed(2),
  p50p95p99Ms: [499, 949, 989].map(i => +durations[i].toFixed(3)) });
