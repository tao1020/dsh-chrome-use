// Offline paired samples: same structured value and same complete handles.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { renderOutput } from '../src/index.js';
import { clearBaseline, projectSnapshot } from '../extension/ax-delta.js';

const dir = process.env.DSH_BENCH_TOKENIZER_DIR;
const encoder = dir ? createRequire(resolve(dir, 'package.json'))('js-tiktoken').getEncoding('o200k_base') : null;
const prefixes = ['r8uDY9fpZ_Z5gXPk-', 'rASd3t1L2FaPn8kBq', 'rjas7QgbWCw5YM95x'];
const cases = {
  buttons: i => ({ role: 'button', name: `Item ${i}`, disabled: false }),
  form: i => [
    { role: 'textbox', name: `地址 ${i}`, required: true },
    { role: 'checkbox', name: 'Remember', checked: i % 8 ? 'mixed' : false },
    { role: 'link', name: 'Details', frame: true, frameUrl: 'https://example.org/' },
    { role: 'button', name: 'Submit', disabled: false },
  ][i % 4],
  long: i => ({ role: 'heading', name: `Heading ${i}: ${'a long accessible name '.repeat(20)}` }),
  find: () => ({ role: 'button', name: 'Save' }),
  tiny: () => ({ role: 'link', name: 'Home' }),
};

function measure(tool, value, mode) {
  const render = () => renderOutput(tool, value, mode)[0].text;
  const text = render();
  const { elements, ...meta } = JSON.parse(text.slice(text.indexOf('\n') + 1));
  const decoded = Array.isArray(elements) ? elements : elements.rows.map(cells => {
    const item = { ...elements.common };
    cells.forEach((cell, index) => {
      const key = elements.columns[index];
      if (key === 'attributes') Object.assign(item, cell);
      else if (key === 'refSuffix' && cell !== null) item.ref = elements.refPrefix + cell;
      else if (cell !== null) item[key] = cell;
    });
    return item;
  });
  assert.deepEqual({ ...meta, elements: decoded }, value);
  for (let i = 0; i < 10; i++) render();
  const times = [];
  for (let i = 0; i < 100; i++) {
    const start = performance.now();
    render();
    times.push(performance.now() - start);
  }
  return { bytes: Buffer.byteLength(text), tokens: encoder?.encode(text).length, times };
}

function summarize(samples) {
  const sorted = samples.flatMap(s => s.times).sort((a, b) => a - b);
  const mean = key => Math.round(samples.reduce((sum, s) => sum + s[key], 0) / samples.length);
  return { bytes: mean('bytes'), tokens: encoder ? mean('tokens') : null,
    p50p95p99Ms: [.5, .95, .99].map(p => +sorted[Math.ceil(p * sorted.length) - 1].toFixed(4)) };
}

for (const [name, make] of Object.entries(cases)) {
  const length = name === 'tiny' ? 2 : name === 'find' ? 20 : 500;
  const tool = name === 'find' ? 'chrome_find' : 'chrome_snapshot';
  const json = [], compact = [];
  for (const prefix of prefixes) {
    const elements = Array.from({ length }, (_, i) => ({ ...make(i), ref: `${prefix}${i + 1}` }));
    const value = { tabId: 7, title: 'Fixture', elements, truncated: false };
    json.push(measure(tool, value, 'json'));
    compact.push(measure(tool, value, 'compact'));
  }
  console.log(JSON.stringify({ name, length, json: summarize(json), compact: summarize(compact) }));
}

// Include fresh response metadata. Projection time excludes CDP, transport,
// host rendering and tokenizer work. Full and patch share the exact refs.
for (const changed of [0, 1, 500]) {
  const state = {};
  const before = Array.from({ length: 500 }, (_, i) => ({ ...cases.buttons(i), ref: `${prefixes[0]}${i + 1}` }));
  const after = before.map((row, i) => i < changed ? { ...row, disabled: true } : row);
  const info = { tabId: 7, url: 'https://example.org/', title: 'Fixture', challenge: null, dialog: null, truncated: false };
  const times = [];
  let result;
  for (let i = 0; i < 110; i++) {
    const { baselineId } = projectSnapshot(state, { baselineId: 'new' }, { ...info, elements: before });
    const start = performance.now();
    result = projectSnapshot(state, { baselineId }, { ...info, elements: after });
    if (i >= 10) times.push(performance.now() - start);
    const restored = result.elements ?? before.slice();
    if (result.delta) {
      assert.equal(result.delta.from, baselineId);
      for (const { at, remove, insert } of result.delta.splices) restored.splice(at, remove, ...insert);
    }
    assert.deepEqual(restored, after);
    assert.equal(Boolean(result.delta), changed < 500);
  }
  clearBaseline(state);
  const size = value => ({ wireBytes: Buffer.byteLength(JSON.stringify(value)),
    tokens: encoder?.encode(renderOutput('chrome_snapshot', value, 'compact')[0].text).length ?? null });
  times.sort((a, b) => a - b);
  console.log(JSON.stringify({ changed, full: size({ ...info, elements: after }), projected: size(result),
    projectionMs: [49, 94, 98].map(i => +times[i].toFixed(4)) }));
}
