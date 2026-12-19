import test from 'node:test';
import assert from 'node:assert/strict';
import { previewClip } from '../extension/visual-preview.js';
import { previewInfo } from '../src/preview-info.js';

test('preview bounds both physical axes and area, never upscales', () => {
  for (const [width, height] of [[300, 150], [8000, 20000], [2000, 2000], [3000, 250], [800, 3500]]) {
    for (const dpr of [0.5, 1, 1.25, 2, 5]) {
      const { scale } = previewClip({ x: 42, y: 400, width, height, dpr });
      const w = Math.round(width * dpr * scale), h = Math.round(height * dpr * scale);
      assert.ok(scale > 0 && scale <= 1 && w <= 1280 && h <= 1280 && w * h <= 720000);
    }
  }
  const small = { x: 0, y: 0, width: 300, height: 150, dpr: 2 };
  assert.equal(previewClip(small).scale, 1);
  assert.equal(previewClip(small, 240).scale, 0.4);
  for (const invalid of [{ x: -1 }, { y: Infinity }, { dpr: NaN }, { width: 0 }, { height: 20000, width: 1 }]) {
    assert.throws(() => previewClip({ ...small, ...invalid }), /SCREENSHOT_EMPTY/);
  }
});

test('host verifies actual preview dimensions before saving and keeps only expected coordinates', () => {
  const pageRect = { x: 5, y: 42, width: 640, height: 480 };
  const result = { pageRect: { ...pageRect, ignored: 'not output' }, partial: true, format: 'png' };
  const header = Buffer.alloc(33);
  header.writeUInt32BE(13, 8);
  header.write('IHDR', 12);
  header.writeUInt32BE(320, 16);
  header.writeUInt32BE(240, 20);
  assert.deepEqual(previewInfo(header, result), { pageRect, partial: true, pixelWidth: 320, pixelHeight: 240 });
  assert.throws(() => previewInfo(header, result, 300), /SCREENSHOT_TOO_LARGE/);
  assert.throws(() => previewInfo(header.subarray(0, 22), result), /INVALID_SCREENSHOT/);
  assert.throws(() => previewInfo(header, { ...result, pageRect: { ...pageRect, x: -1 } }), /INVALID_SCREENSHOT/);
  header.writeUInt32BE(1000, 16);
  header.writeUInt32BE(721, 20);
  assert.throws(() => previewInfo(header, result), /SCREENSHOT_TOO_LARGE/);
});
