import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import pngjs from 'pngjs';
import { MAX_PNG_BYTES, pixelDiff, pixelDiffAsync, sha256 } from '../src/diagnostics-image.js';
import { nativeCore } from '../src/native.js';

const { PNG } = pngjs;
const core = nativeCore();
if (process.env.DSH_CHROME_USE_REQUIRE_RUST === '1') {
  assert.equal(typeof core?.pixelDiff, 'function');
  assert.equal(typeof core?.pixelDiffAsync, 'function');
}

function image(width, height, colorType = 6) {
  const png = new PNG({ width, height });
  for (let i = 0; i < width * height; i++) {
    png.data.set([i % 256, (i * 23) % 256, (i * 37) % 256, (i * 5) % 256], i * 4);
  }
  return PNG.sync.write(png, { colorType });
}

function jsDiff(input) {
  const previous = process.env.DSH_CHROME_USE_DISABLE_RUST;
  process.env.DSH_CHROME_USE_DISABLE_RUST = '1';
  try {
    assert.equal(nativeCore(), null);
    return pixelDiff(input);
  } finally {
    if (previous === undefined) delete process.env.DSH_CHROME_USE_DISABLE_RUST;
    else process.env.DSH_CHROME_USE_DISABLE_RUST = previous;
  }
}

function decoded({ stats: { diff, ...stats }, diffPng }) {
  assert.deepEqual(diff, { bytes: diffPng.length, sha256: sha256(diffPng) });
  const { width, height, data } = PNG.sync.read(diffPng);
  assert.equal(width, stats.width);
  assert.equal(height, stats.height);
  return { stats, data };
}

test('sync and async pixel stats and decoded RGBA match pngjs', async () => {
  const icon = readFileSync(new URL('../extension/icon-128.png', import.meta.url));
  // Two RGB pixels, with (11,22,33) keyed transparent via tRNS.
  const keyed = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAABnRSTlMACwAWACFNtPkcAAAAD0lEQVR4AWPgFlNkZGIGAAFFAEnbS1UMAAAAAElFTkSuQmCC', 'base64');
  const rgba = image(129, 113);
  const rgb = image(127, 131, 2);
  const ignoreRegions = [
    { x: -2, y: -2, width: 8, height: 8 },
    { x: 2, y: 2, width: 50, height: 500 },
    { x: 500, y: 0, width: 1, height: 1 },
  ];
  for (const input of [
    { before: icon, after: icon },
    { before: image(1, 1), after: keyed, threshold: 0 },
    { before: rgba, after: rgba, threshold: 0 },
    { before: rgba, after: rgb, threshold: 8.9, ignoreRegions },
    { before: rgb, after: rgba, threshold: 255 },
    { before: icon, after: rgba, ignoreRegions: [{ x: 0, y: 0, width: 200, height: 200 }] },
    { before: image(8, 3, 0), after: rgba }, // valid grayscale selects pngjs
  ]) {
    const expected = decoded(jsDiff(input));
    assert.deepEqual(decoded(pixelDiff(input)), expected);
    assert.deepEqual(decoded(await pixelDiffAsync(input)), expected);
  }
});

test('comparison rejects invalid inputs and abort before scheduling', async () => {
  const valid = image(3, 2);
  const badCrc = Buffer.from(valid);
  badCrc[29] ^= 1;
  const badData = Buffer.from(valid);
  badData[badData.indexOf('IDAT') + 4] ^= 1;
  for (const before of [badCrc, badData, valid.subarray(0, 34), Buffer.alloc(MAX_PNG_BYTES + 1)]) {
    assert.throws(() => pixelDiff({ before, after: valid }), /INVALID_PNG/);
    await assert.rejects(pixelDiffAsync({ before, after: valid }), /INVALID_PNG/);
  }
  const input = { before: image(5000, 1), after: image(1, 5000) };
  await assert.rejects(pixelDiffAsync(input), /comparison canvas/);
  await assert.rejects(pixelDiffAsync(input, AbortSignal.abort()), { name: 'AbortError' });
});

test('native binding independently bounds inputs and owns worker bytes', { skip: !core }, async () => {
  const valid = image(128, 64);
  const huge = Buffer.from(valid);
  huge.writeUInt32BE(0xffffffff, 16);
  for (const before of [huge, Buffer.alloc(MAX_PNG_BYTES + 1), Buffer.from('bad')]) {
    assert.throws(() => core.pixelDiff(before, valid, 0, []), /INVALID_PNG/);
    assert.throws(() => core.pixelDiffAsync(before, valid, 0, []), /INVALID_PNG/);
  }
  assert.throws(() => core.pixelDiff(image(5000, 1), image(1, 5000), 0, []), /comparison canvas/);
  assert.throws(() => core.pixelDiff(valid, valid, NaN, []), /threshold/);
  assert.throws(() => core.pixelDiff(valid, valid, 0, [{ x: 127, y: 1, width: 2, height: 1 }]), /regions/);
  // A flat, fully masked diff should not approach the raw RGBA size.
  const flat = core.pixelDiff(valid, valid, 0, [{ x: 0, y: 0, width: 128, height: 64 }]);
  assert.ok(flat.diffPng.length < 4096);
  const copy = Buffer.from(valid);
  const pending = core.pixelDiffAsync(copy, valid, 0, []);
  copy.fill(0);
  assert.equal((await pending).changedPixels, 0);
});

test('supported input and native errors never retry pngjs', { skip: !core }, async t => {
  const before = image(8, 4, 2);
  const after = image(8, 4);
  const read = t.mock.method(PNG.sync, 'read', () => assert.fail('unexpected fallback'));
  pixelDiff({ before, after });
  await pixelDiffAsync({ before, after });
  before[29] ^= 1;
  assert.throws(() => pixelDiff({ before, after }), /INVALID_PNG/);
  await assert.rejects(pixelDiffAsync({ before, after }), /INVALID_PNG/);
  assert.equal(read.mock.callCount(), 0);
});
