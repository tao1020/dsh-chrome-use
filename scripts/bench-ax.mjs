// Offline controller benchmark. No browser, page content, accounts or network.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = process.argv[2] ?? fileURLToPath(new URL('../', import.meta.url));
const moduleAt = file => import(pathToFileURL(resolve(root, file)).href);
const { BrowserController } = await moduleAt('extension/controller.js');
const { TOOLS } = await moduleAt('extension/protocol.js');
const { renderOutput } = await moduleAt('src/index.js');
const tokenizer = process.env.DSH_BENCH_TOKENIZER_DIR;
const encoding = tokenizer ? createRequire(resolve(tokenizer, 'package.json'))('js-tiktoken').getEncoding('o200k_base') : null;
const measure = text => ({ bytes: Buffer.byteLength(text), tokens: encoding?.encode(text).length ?? null });
const samples = 100;
const warmup = 10;
const signal = new AbortController().signal;

async function run(size) {
  const nodes = Array.from({ length: size }, (_, i) => ({
    role: { value: 'button' }, name: { value: `Item ${i}` }, backendDOMNodeId: i + 1,
    properties: [{ name: 'disabled', value: { value: false } }],
  }));
  const listener = { addListener() {} };
  let commands = 0;
  let tabReads = 0;
  const controller = new BrowserController({
    runtime: { getURL: path => `chrome-extension://test/${path}` },
    tabs: { onRemoved: listener, async get(id) {
      tabReads++;
      return { id, url: 'https://example.org/', title: 'Example' };
    } },
    debugger: {
      onDetach: listener, onEvent: listener, async attach() {},
      async sendCommand(target, method) {
        commands++;
        if (method === 'Accessibility.getFullAXTree') return { nodes };
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
        if (method === 'Runtime.evaluate') return { result: { value: null } };
        return {};
      },
    },
  });
  const tabId = 7;
  await controller.execute('claim', { tabId });
  const actions = {
    snapshot: () => controller.execute('snapshot', { tabId }),
    find: () => controller.execute('find', { tabId, role: 'button' }),
    observe: () => controller.observeDiff(tabId, signal),
  };
  const timings = {};
  for (const [name, action] of Object.entries(actions)) {
    for (let i = 0; i < warmup; i++) await action();
    commands = tabReads = 0;
    const durations = [];
    for (let i = 0; i < samples; i++) {
      const start = performance.now();
      const result = await action();
      durations.push(performance.now() - start);
      if (name === 'observe') assert.equal(result.obs, 'unchanged');
      else {
        const count = name === 'find' ? 20 : 500;
        assert.equal(result.elements.length, count);
        assert.equal(result.truncated, size > count);
        if (name === 'find') assert.equal(result.matched, size);
        for (const [index, item] of result.elements.entries()) {
          assert.equal(item.name, `Item ${index}`);
          assert.equal(item.disabled, false);
          assert.equal(controller.attached.get(tabId).refs.get(item.ref)?.backendNodeId, index + 1);
        }
      }
    }
    durations.sort((a, b) => a - b);
    const percentile = p => Number(durations[Math.ceil(p * samples) - 1].toFixed(4));
    timings[name] = { p50Ms: percentile(.5), p95Ms: percentile(.95), p99Ms: percentile(.99),
      cdpPerCall: commands / samples, tabsGetPerCall: tabReads / samples };
  }
  const outputs = [];
  for (let i = 0; i < 12; i++) {
    const snapshot = await actions.snapshot();
    outputs.push(measure(renderOutput('chrome_snapshot', snapshot)[0].text));
  }
  const mean = key => Math.round(outputs.reduce((sum, item) => sum + item[key], 0) / outputs.length);
  return { size, timings, snapshot: { samples: outputs.length, bytes: mean('bytes'), tokens: encoding ? mean('tokens') : null } };
}

const results = [];
for (const size of [500, 20000, 100000]) results.push(await run(size));
console.log(JSON.stringify({ node: process.version, platform: process.platform, arch: process.arch,
  encoding: encoding ? 'o200k_base' : null, warmup, samples, toolDefinitions: measure(JSON.stringify(TOOLS)), results }, null, 2));
