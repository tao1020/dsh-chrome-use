import test from 'node:test';
import assert from 'node:assert/strict';
import pngjs from 'pngjs';
import { decodeScreenshot, pixelDiff, readPngInfo } from '../src/diagnostics-image.js';

const { PNG } = pngjs;

function makePng(width, height, fill = () => [10, 20, 30, 255]) {
  const png = new PNG({ width, height });
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a = 255] = fill(x, y);
      png.data.set([r, g, b, a], (y * width + x) * 4);
    }
  }
  return PNG.sync.write(png);
}

function pixelReader(pngBuffer) {
  const image = PNG.sync.read(pngBuffer);
  return (x, y) => Array.from(image.data.subarray((y * image.width + x) * 4, (y * image.width + x) * 4 + 4));
}

test('pixel diff highlights changed pixels red, ignored regions blue, unchanged gray', () => {
  const before = makePng(4, 4, () => [0, 0, 0, 255]);
  const after = makePng(4, 4, (x, y) => (
    (x === 1 && y === 1) || (x === 2 && y === 2) || (x === 3 && y === 0)
      ? [255, 255, 255, 255]
      : [0, 0, 0, 255]
  ));
  const result = pixelDiff({ before, after, ignoreRegions: [{ x: 2, y: 2, width: 1, height: 1 }], threshold: 8 });
  assert.equal(result.stats.width, 4);
  assert.equal(result.stats.height, 4);
  assert.equal(result.stats.totalPixels, 16);
  assert.equal(result.stats.ignoredPixels, 1);
  assert.equal(result.stats.comparedPixels, 15);
  assert.equal(result.stats.changedPixels, 2);
  assert.equal(result.stats.changedRatio, 2 / 15);
  assert.deepEqual(result.stats.boundingBox, { x: 1, y: 0, width: 3, height: 2 });
  assert.deepEqual(result.stats.regions, [{ x: 2, y: 2, width: 1, height: 1 }]);
  assert.equal(result.stats.dimensionMismatch, false);
  assert.match(result.stats.diff.sha256, /^[a-f0-9]{64}$/);
  assert.ok(result.diffPng.length > 0);
  const px = pixelReader(result.diffPng);
  assert.deepEqual(px(1, 1), [255, 0, 0, 255]);
  assert.deepEqual(px(3, 0), [255, 0, 0, 255]);
  assert.deepEqual(px(2, 2), [64, 128, 255, 255]);
  assert.equal(px(0, 0)[0], px(0, 0)[1]);
  assert.notDeepEqual(px(0, 0), [255, 0, 0, 255]);
});

test('pixel diff threshold is strict and ignore regions are clamped to the canvas', () => {
  const before = makePng(3, 3, () => [0, 0, 0, 255]);
  const after = makePng(3, 3, (x, y) => (x === 0 && y === 0 ? [10, 0, 0, 255] : [0, 0, 0, 255]));
  assert.equal(pixelDiff({ before, after, threshold: 8 }).stats.changedPixels, 1);
  assert.equal(pixelDiff({ before, after, threshold: 10 }).stats.changedPixels, 0);
  const ignored = pixelDiff({ before, after, threshold: 0, ignoreRegions: [{ x: 2, y: 2, width: 99, height: 99 }, { x: 0, y: 0, width: 1, height: 1 }] });
  assert.equal(ignored.stats.ignoredPixels, 2);
  assert.equal(ignored.stats.changedPixels, 0);
  assert.equal(ignored.stats.changedRatio, 0);
  assert.deepEqual(ignored.stats.regions, [{ x: 2, y: 2, width: 1, height: 1 }, { x: 0, y: 0, width: 1, height: 1 }]);
  const allIgnored = pixelDiff({ before, after, threshold: 0, ignoreRegions: [{ x: 0, y: 0, width: 3, height: 3 }] });
  assert.equal(allIgnored.stats.comparedPixels, 0);
  assert.equal(allIgnored.stats.changedRatio, 0);
  assert.equal(allIgnored.stats.boundingBox, null);
});

test('pixel diff handles dimension mismatches within budget', () => {
  const before = makePng(2, 2, () => [1, 2, 3, 255]);
  const after = makePng(3, 2, () => [1, 2, 3, 255]);
  const result = pixelDiff({ before, after, threshold: 8 });
  assert.equal(result.stats.width, 3);
  assert.equal(result.stats.dimensionMismatch, true);
  assert.equal(result.stats.changedPixels, 2);
  assert.deepEqual(result.stats.boundingBox, { x: 2, y: 0, width: 1, height: 2 });
  assert.equal(result.stats.changedRatio, 2 / 6);
});

test('PNG validation rejects bad signatures, truncation, oversize headers, and invalid base64', () => {
  assert.throws(() => readPngInfo(Buffer.from('not a png')), /INVALID_PNG/);
  const valid = makePng(2, 2);
  assert.deepEqual({ ...readPngInfo(valid), bytes: undefined }, { width: 2, height: 2, bytes: undefined });
  assert.throws(() => readPngInfo(valid.subarray(0, 30)), /INVALID_PNG/);
  const oversize = Buffer.from(valid);
  oversize.writeUInt32BE(20000, 16);
  oversize.writeUInt32BE(20000, 20);
  assert.throws(() => readPngInfo(oversize), /pixel budget/);
  const tall = Buffer.from(valid);
  tall.writeUInt32BE(20001, 20);
  assert.throws(() => readPngInfo(tall), /side exceeds/);
  assert.throws(() => pixelDiff({ before: Buffer.from('bad'), after: valid }), /INVALID_PNG/);
  assert.throws(() => pixelDiff({ before: valid, after: valid, threshold: 300 }), /threshold/);
});

test('screenshot base64 decoding returns validated PNG bytes and hash', () => {
  const png = makePng(2, 2);
  const decoded = decodeScreenshot(png.toString('base64'));
  assert.equal(decoded.width, 2);
  assert.equal(decoded.height, 2);
  assert.equal(Buffer.compare(decoded.bytes, png), 0);
  assert.match(decoded.hash, /^[a-f0-9]{64}$/);
  assert.throws(() => decodeScreenshot('***not-base64***'), /INVALID_SCREENSHOT/);
  assert.throws(() => decodeScreenshot(Buffer.from('nope').toString('base64')), /INVALID_PNG/);
  assert.throws(() => decodeScreenshot(undefined), /INVALID_SCREENSHOT/);
});
