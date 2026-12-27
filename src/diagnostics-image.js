import pngjs from 'pngjs';
import { createHash } from 'node:crypto';

const { PNG } = pngjs;

export const MAX_IMAGE_PIXELS = 16000000;
export const MAX_IMAGE_SIDE = 20000;
export const MAX_PNG_BYTES = 6 * 1024 * 1024;
export const MAX_PNG_BASE64 = 7 * 1024 * 1024;
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

export function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

export function readPngInfo(bytes) {
  if (!Buffer.isBuffer(bytes) && !(bytes instanceof Uint8Array)) throw new Error('INVALID_PNG: expected image bytes');
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  if (buffer.length < 33) throw new Error('INVALID_PNG: image is truncated');
  if (buffer.length > MAX_PNG_BYTES) throw new Error('INVALID_PNG: image exceeds the 6 MiB byte budget');
  for (let index = 0; index < PNG_SIGNATURE.length; index += 1) {
    if (buffer[index] !== PNG_SIGNATURE[index]) throw new Error('INVALID_PNG: bad PNG signature');
  }
  if (buffer.toString('ascii', 12, 16) !== 'IHDR' || buffer.readUInt32BE(8) !== 13) throw new Error('INVALID_PNG: missing IHDR');
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) throw new Error('INVALID_PNG: invalid dimensions');
  if (width > MAX_IMAGE_SIDE || height > MAX_IMAGE_SIDE) throw new Error(`INVALID_PNG: side exceeds ${MAX_IMAGE_SIDE}px budget`);
  if (width * height > MAX_IMAGE_PIXELS) throw new Error(`INVALID_PNG: image exceeds ${MAX_IMAGE_PIXELS} pixel budget`);
  return { width, height, bytes: buffer.length };
}

export function decodeScreenshot(data) {
  if (typeof data !== 'string' || !data.length) throw new Error('INVALID_SCREENSHOT: screenshot did not return base64 PNG data');
  if (data.length > MAX_PNG_BASE64) throw new Error('INVALID_SCREENSHOT: screenshot base64 exceeds the 7 MiB budget');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data) || data.length % 4 !== 0) throw new Error('INVALID_SCREENSHOT: invalid base64 PNG data');
  const bytes = Buffer.from(data, 'base64');
  if (!bytes.length || bytes.toString('base64') !== data) throw new Error('INVALID_SCREENSHOT: invalid base64 PNG data');
  const info = readPngInfo(bytes);
  return { ...info, hash: sha256(bytes), bytes };
}

function clampRegion(region, width, height) {
  const x = Math.min(Math.max(0, Number(region.x)), width);
  const y = Math.min(Math.max(0, Number(region.y)), height);
  const right = Math.min(width, Math.max(0, Number(region.x) + Number(region.width)));
  const bottom = Math.min(height, Math.max(0, Number(region.y) + Number(region.height)));
  return { x, y, width: Math.max(0, right - x), height: Math.max(0, bottom - y) };
}

/**
 * Compare two PNG buffers and return a diff PNG plus stats.
 * Changed pixels outside ignored regions are red; ignored regions are blue;
 * unchanged pixels are dimmed grayscale candidate pixels.
 */
export function pixelDiff({ before, after, ignoreRegions = [], threshold = 8 }) {
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 255) throw new Error('INVALID_ARGUMENT: threshold out of range');
  readPngInfo(before);
  readPngInfo(after);
  let baseImage;
  let nextImage;
  try {
    baseImage = PNG.sync.read(before);
    nextImage = PNG.sync.read(after);
  } catch (error) {
    throw new Error(`INVALID_PNG: ${error?.message ?? 'decode failed'}`);
  }
  const baseWidth = baseImage.width;
  const baseHeight = baseImage.height;
  const nextWidth = nextImage.width;
  const nextHeight = nextImage.height;
  const width = Math.max(baseWidth, nextWidth);
  const height = Math.max(baseHeight, nextHeight);
  if (width > MAX_IMAGE_SIDE || height > MAX_IMAGE_SIDE || width * height > MAX_IMAGE_PIXELS) {
    throw new Error('INVALID_PNG: comparison canvas exceeds the pixel/side budget');
  }
  const mask = new Uint8Array(width * height);
  const regions = [];
  for (const region of Array.isArray(ignoreRegions) ? ignoreRegions : []) {
    const clamped = clampRegion(region, width, height);
    if (clamped.width < 1 || clamped.height < 1) continue;
    regions.push(clamped);
    for (let y = clamped.y; y < clamped.y + clamped.height; y += 1) {
      const start = y * width + clamped.x;
      mask.fill(1, start, start + clamped.width);
    }
  }
  let ignoredPixels = 0;
  for (let index = 0; index < mask.length; index += 1) ignoredPixels += mask[index];
  const output = new PNG({ width, height });
  output.data = Buffer.alloc(width * height * 4);
  let changedPixels = 0;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  const pixelAt = (image, x, y) => {
    if (x >= image.width || y >= image.height) return [0, 0, 0, 0];
    const offset = (y * image.width + x) * 4;
    return [image.data[offset], image.data[offset + 1], image.data[offset + 2], image.data[offset + 3]];
  };
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      const offset = index * 4;
      const basePixel = pixelAt(baseImage, x, y);
      const nextPixel = pixelAt(nextImage, x, y);
      const differs = Math.abs(basePixel[0] - nextPixel[0]) > threshold
        || Math.abs(basePixel[1] - nextPixel[1]) > threshold
        || Math.abs(basePixel[2] - nextPixel[2]) > threshold
        || Math.abs(basePixel[3] - nextPixel[3]) > threshold;
      if (mask[index]) {
        output.data[offset] = 64;
        output.data[offset + 1] = 128;
        output.data[offset + 2] = 255;
        output.data[offset + 3] = 255;
        continue;
      }
      if (differs) {
        changedPixels += 1;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        output.data[offset] = 255;
        output.data[offset + 1] = 0;
        output.data[offset + 2] = 0;
        output.data[offset + 3] = 255;
      } else {
        const gray = Math.round((0.299 * nextPixel[0] + 0.587 * nextPixel[1] + 0.114 * nextPixel[2]) * 0.45 + 120);
        output.data[offset] = gray;
        output.data[offset + 1] = gray;
        output.data[offset + 2] = gray;
        output.data[offset + 3] = 255;
      }
    }
  }
  let diffPng;
  try {
    diffPng = PNG.sync.write(output);
  } catch (error) {
    throw new Error(`DIAGNOSTICS_DIFF_FAILED: ${error?.message ?? 'encode failed'}`);
  }
  const totalPixels = width * height;
  const comparedPixels = totalPixels - ignoredPixels;
  const stats = {
    width,
    height,
    before: { width: baseWidth, height: baseHeight },
    after: { width: nextWidth, height: nextHeight },
    dimensionMismatch: baseWidth !== nextWidth || baseHeight !== nextHeight,
    totalPixels,
    ignoredPixels,
    comparedPixels,
    changedPixels,
    changedRatio: comparedPixels > 0 ? changedPixels / comparedPixels : 0,
    boundingBox: changedPixels > 0 ? { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 } : null,
    threshold,
    regions,
    diff: { bytes: diffPng.length, sha256: sha256(diffPng) },
  };
  return { diffPng, stats };
}
