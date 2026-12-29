import { withScratch } from './rust-core.js';

// Preserve a leading BOM. A fatal decoder rejects lone surrogates rather than
// changing them to U+FFFD; withScratch then falls back to the exact JS path.
let decoder;
function maskDense(text, [a = '', b = ''], end) {
  const bytes = 2 * (text.length + a.length + b.length);
  return withScratch(bytes, (exports, ptr, buffer) => {
    if (exports.mask.length !== 5) return undefined;
    const units = new Uint16Array(buffer, ptr, bytes / 2);
    for (let i = 0; i < text.length; i++) units[i] = text.charCodeAt(i);
    for (let i = 0; i < a.length; i++) units[text.length + i] = a.charCodeAt(i);
    for (let i = 0; i < b.length; i++) units[text.length + a.length + i] = b.charCodeAt(i);
    const size = exports.mask(ptr, text.length, a.length, end, b.length);
    if (!Number.isInteger(size) || size < 0 || size > end) return undefined;
    decoder ??= new TextDecoder('utf-16le', { fatal: true, ignoreBOM: true });
    return decoder.decode(new Uint8Array(buffer, ptr, size * 2));
  }, { sensitive: true });
}

// Four hits in 40 units favors repeated values over ordinary sparse echoes.
function denseMiddle(text, pattern, end) {
  const sample = text.slice(end / 2, end / 2 + 40);
  let pos = -1;
  for (let i = 0; i < 4; i++) {
    pos = sample.indexOf(pattern, pos + 1);
    if (pos < 0) return false;
  }
  return true;
}

// Match on the original string: replacing "abc" first must not expose the
// suffix of "bcd" in "abcd". Only allocate a range index on an actual hit.
export function maskText(text, patterns, limit = Infinity) {
  if (typeof text !== 'string') return text;
  const end = Math.min(text.length, limit);
  let ranges;
  let work = 0;
  for (const pattern of patterns) {
    if (!pattern || pattern.length > text.length) continue;
    for (let pos = text.indexOf(pattern); pos >= 0 && pos < end; pos = text.indexOf(pattern, pos + 1)) {
      // Highly repetitive overlapping matches must not turn into quadratic work.
      work += pattern.length;
      if (work > 32 * text.length) return '••••'.slice(0, end);
      if (!ranges) {
        // Avoid copying sparse inputs. Sample the middle as well, so an
        // initial burst alone doesn't send a large document through Wasm.
        if (end >= 8192 && Number.isInteger(end) && text.length <= end + pattern.length &&
            pos < 32 && Array.isArray(patterns) && patterns.length <= 2 &&
            patterns.every(p => typeof p === 'string' && p.length > 0 && p.length <= 12) &&
            denseMiddle(text, pattern, end)) {
          const masked = maskDense(text, patterns, end);
          if (masked !== undefined) return masked;
        }
        ranges = new Uint32Array(end);
      }
      ranges[pos] = Math.max(ranges[pos], pos + pattern.length);
    }
  }
  if (!ranges) return text.slice(0, end);
  let cursor = 0;
  let output = '';
  for (let i = 0; i < end;) {
    if (!ranges[i]) { i++; continue; }
    const start = i;
    let stop = ranges[i++];
    while (i < stop && i < end) stop = Math.max(stop, ranges[i++]);
    output += text.slice(cursor, start);
    if (stop > end) return output;
    output += '••••'.slice(0, stop - start);
    cursor = stop;
  }
  return output + text.slice(cursor, end);
}
