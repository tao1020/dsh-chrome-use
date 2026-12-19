// Caller verified the signature and Base64. Read actual PNG dimensions, not
// the requested scale or an assumed device pixel ratio.
export function previewInfo(bytes, { format, pageRect, partial }, maxWidth = 1280) {
  if (format !== 'png' || bytes.length < 33 || bytes.readUInt32BE(8) !== 13 || bytes.toString('latin1', 12, 16) !== 'IHDR' ||
      typeof partial !== 'boolean' || !pageRect) throw new Error('INVALID_SCREENSHOT: missing preview metadata');
  const { x, y, width, height } = pageRect;
  if (![x, y, width, height].every(Number.isSafeInteger) || x < 0 || y < 0 || width < 1 || height < 1 || width > 8000 || height > 20000) {
    throw new Error('INVALID_SCREENSHOT: invalid page rectangle');
  }
  const w = bytes.readUInt32BE(16), h = bytes.readUInt32BE(20);
  if (!w || !h || w > Math.min(1280, maxWidth) || h > 1280 || w * h > 720000) {
    throw new Error('SCREENSHOT_TOO_LARGE: preview dimensions outside budget; choose a smaller region');
  }
  return { pageRect: { x, y, width, height }, partial, pixelWidth: w, pixelHeight: h };
}
