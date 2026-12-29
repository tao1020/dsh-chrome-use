// Synthetic fixtures only. DSH_BENCH_BASE optionally selects a 0.34.0 checkout.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { serialize, deserialize } from 'node:v8';
import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { nativeStatus } from '../src/native.js';

const workloads = ['screenshot', 'dom', 'text', 'pixels', 'csv', 'xlsx'];
const samples = 100, warmup = 10;
const signal = new AbortController().signal;

async function workload(name, mode) {
  const load = file => import(mode === 'js' && process.env.DSH_BENCH_BASE
    ? pathToFileURL(resolve(process.env.DSH_BENCH_BASE, 'src', file)) : new URL(`../src/${file}`, import.meta.url));
  if (name === 'dom') {
    const { diffDom } = await load('diagnostics-report.js');
    const lines = Array.from({ length: 3000 }, (_, i) => `<div>Item ${1000 + i}</div>`);
    const before = lines.join('');
    const after = lines.map((line, i) => i % 20 ? line : line.replace('Item', 'Edit')).join('');
    return () => diffDom(before, after);
  }
  if (name === 'text') {
    const { extractDomText } = await load('diagnostics-report.js');
    const dom = '<p>标题&nbsp;A &amp; B</p><i>check 👀</i>'.repeat(1800).slice(0, 60000);
    return () => extractDomText(dom);
  }
  if (name === 'pixels' || name === 'screenshot') {
    const { pixelDiffAsync, pixelDiff, decodeScreenshot } = await load('diagnostics-image.js');
    const { PNG } = (await import('pngjs')).default;
    const image = new PNG({ width: 1440, height: 900 });
    let seed = 42;
    for (let i = 0; i < image.data.length; i += 4) {
      if (i % 64 === 0) seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      image.data.writeUInt32BE((seed | 255) >>> 0, i);
    }
    const before = PNG.sync.write(image);
    if (name === 'screenshot') {
      const data = before.toString('base64');
      return () => decodeScreenshot(data);
    }
    for (let i = 0; i < image.data.length; i += 4 * 23) image.data[i] ^= 128;
    const after = PNG.sync.write(image);
    const ignoreRegions = [{ x: 20, y: 10, width: 240, height: 90 }];
    return () => (pixelDiffAsync ?? pixelDiff)({ before, after, ignoreRegions }, signal);
  }
  const { collectedBytes, tableBytes } = await load('table-files.js');
  const headers = Array.from({ length: 20 }, (_, i) => `Field ${i}`);
  const rows = Array.from({ length: 10000 }, (_, i) =>
    headers.map((_, j) => j ? `value-${i}-${j}` : `=row "${i}", <A&B>`));
  return () => {
    // Both collectors stringify every row to enforce the same byte budget.
    const collected = [];
    let bytes = 0;
    for (const row of rows) {
      const full = JSON.stringify(row);
      bytes += Buffer.byteLength(full);
      collected.push(mode === 'js' ? row : full);
    }
    assert.ok(bytes <= 8000000);
    return mode === 'js' ? tableBytes(name, headers, collected) : collectedBytes(name, headers, collected, signal);
  };
}

// Compare actual contents, not PNG compression metadata or ZIP timestamps.
async function normalize(name, output) {
  if (name === 'pixels') {
    const { PNG } = (await import('pngjs')).default;
    const { width, height, data } = PNG.sync.read(output.diffPng);
    const { diff, ...stats } = output.stats;
    return { width, height, data, stats };
  }
  if (name === 'xlsx') return (await import('fflate')).unzipSync(output);
  return name === 'csv' ? Buffer.from(output) : output;
}

async function measure(run) {
  const durations = [];
  for (let i = 0; i < warmup; i++) await run();
  const cpu = process.cpuUsage();
  for (let i = 0; i < samples; i++) {
    const start = performance.now();
    await run();
    durations.push(performance.now() - start);
  }
  const { user, system } = process.cpuUsage(cpu);
  durations.sort((a, b) => a - b);
  const at = p => +durations[Math.ceil(samples * p) - 1].toFixed(4);
  // Whole child high-water mark, including startup, fixtures and warmup.
  return { p50Ms: at(0.5), p95Ms: at(0.95), p99Ms: at(0.99), cpuMs: +((user + system) / (samples * 1000)).toFixed(4),
    peakMiB: +(process.resourceUsage().maxRSS / 1024).toFixed(2) };
}

function child(name, mode, phase) {
  const env = { ...process.env, DSH_CHROME_USE_DISABLE_RUST: mode === 'js' ? '1' : '0',
    DSH_CHROME_USE_REQUIRE_RUST: mode === 'rust' ? '1' : '0' };
  return deserialize(execFileSync(process.execPath, [process.argv[1], phase, name, mode],
    { env, maxBuffer: 32 * 1024 * 1024, timeout: 120000 }));
}

const [, , phase, name, mode] = process.argv;
if (phase === 'verify' || phase === 'measure') {
  assert.equal(nativeStatus(), mode === 'rust' ? 'rust-napi-v1' : 'js-disabled');
  const run = await workload(name, mode);
  const result = phase === 'verify' ? await normalize(name, await run()) : await measure(run);
  process.stdout.write(serialize(result));
} else {
  assert.ok(!phase || phase === '--check', 'Usage: node scripts/bench-core.mjs [--check]');
  const verified = workloads;
  for (const key of verified) {
    assert.ok(isDeepStrictEqual(child(key, 'js', 'verify'), child(key, 'rust', 'verify')), `${key}: outputs differ`);
  }
  const results = [];
  if (!phase) for (const key of verified) {
    results.push({ name: key, js: child(key, 'js', 'measure'), rust: child(key, 'rust', 'measure') });
  }
  console.log(JSON.stringify({ node: process.version, platform: process.platform, arch: process.arch,
    baseline: process.env.DSH_BENCH_BASE ?? 'JS fallback', verified, warmup, samples, results }, null, 2));
}
