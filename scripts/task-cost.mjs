// DSH_TASK_ROUNDS=100 DSH_BENCH_TOKENIZER_DIR=... node scripts/integration.mjs
// Measures the extension-page controller, not model or bridge latency.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { renderOutput } from '../src/index.js';

export async function measureTasks({ tasks, action, driverEval, resetCount, verify, rounds }) {
  assert.ok(Number.isSafeInteger(rounds) && rounds >= 1 && rounds <= 500, 'Expected 1..500 task rounds');
  const dir = process.env.DSH_BENCH_TOKENIZER_DIR;
  const encoder = dir && createRequire(resolve(dir, 'package.json'))('js-tiktoken').getEncoding('o200k_base');
  const warmup = 2;
  const samples = { individual: [], plan: [] };
  const count = text => encoder.encode(text).length;
  for (let round = -warmup; round < rounds; round++) {
    const order = Object.keys(samples);
    if (round % 2) order.reverse();
    for (const mode of order) {
      await resetCount();
      const calls = [];
      const run = async (name, args) => {
        const result = await action(name, args);
        calls.push({ name: `chrome_${name}`, args, result });
        return result;
      };
      // This extension page belongs exclusively to the disposable profile.
      // Count actual debugger calls, including routes bypassing controller.command.
      await driverEval(`(() => {
        const api = chrome.debugger;
        const original = api.sendCommand;
        let total = 0;
        api.sendCommand = function (...args) { total++; return original.apply(api, args); };
        globalThis.endTaskCount = () => { api.sendCommand = original; delete globalThis.endTaskCount; return total; };
      })()`);
      let commands, ms;
      try {
        const start = performance.now();
        await tasks[mode](run);
        ms = performance.now() - start;
      } finally {
        commands = await driverEval('globalThis.endTaskCount()');
      }
      await verify();
      assert.ok(Number.isSafeInteger(commands) && commands > 0);
      assert.equal(calls.length, mode === 'individual' ? 5 : 1);
      if (round < 0) continue;
      let input = 0, output = 0;
      if (encoder) for (const { name, args, result } of calls) {
        input += count(JSON.stringify({ name, arguments: args }));
        output += count(renderOutput(name, result)[0].text);
      }
      samples[mode].push({ ms, commands, calls: calls.length, input, output, total: input + output });
    }
  }
  const quantiles = rounds < 100 ? [0.5] : [0.5, 0.95, 0.99];
  for (const [mode, rows] of Object.entries(samples)) {
    const result = { mode, rounds, warmup, successes: rows.length, quantiles };
    for (const field of Object.keys(rows[0])) {
      const values = rows.map(row => row[field]).sort((a, b) => a - b);
      result[field] = !encoder && ['input', 'output', 'total'].includes(field) ? null :
        quantiles.map(q => Number(values[Math.ceil(q * rounds) - 1].toFixed(3)));
    }
    console.log('task cost:', JSON.stringify(result));
  }
}
