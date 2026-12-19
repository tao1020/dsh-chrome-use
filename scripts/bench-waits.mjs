// node scripts/bench-waits.mjs [checkout]. Real timers, simulated Chrome API.
// Reports delay after the URL changed, not browser or model end-to-end time.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const root = process.argv[2] ? pathToFileURL(resolve(process.argv[2]) + '/') : new URL('../', import.meta.url);
const { BrowserController } = await import(new URL('extension/controller.js', root));
const listener = { addListener() {} };
let event;
let reads = 0;
let url;
const controller = new BrowserController({
  runtime: { getURL: path => `chrome-extension://test/${path}` },
  tabs: { onRemoved: listener, async get(id) { reads++; return { id, url }; } },
  debugger: {
    onDetach: listener, onEvent: { addListener(fn) { event = fn; } }, async attach() {},
    async sendCommand(_, method) { return method === 'Page.getFrameTree' ? { frameTree: { frame: { id: 'main' } } } : {}; },
  },
});
const tabId = 7;
url = 'https://example.org/';
await controller.execute('claim', { tabId });
for (const events of [true, false]) {
  const samples = [];
  const count = events ? 20 : 4;
  reads = 0;
  for (let i = 0; i < count; i++) {
    url = 'https://example.org/start';
    const wait = controller.execute('wait', { tabId, urlContains: '/done', timeoutMs: 2000 });
    await delay(10 + (i * 47) % 220);
    url = 'https://example.org/done';
    const start = performance.now();
    if (events) event({ tabId }, 'Page.navigatedWithinDocument', { frameId: 'main', url });
    const result = await wait;
    samples.push(performance.now() - start);
    assert.equal(result.gone, false);
    assert.equal(controller.attached.get(tabId).waitEvents.size, 0);
  }
  samples.sort((a, b) => a - b);
  const ms = q => Number(samples[Math.ceil(count * q) - 1].toFixed(3));
  console.log(JSON.stringify({ events, count, reads, p50Ms: ms(.5), p95Ms: ms(.95), maxMs: ms(1) }));
}
