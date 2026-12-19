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
      ranges ??= new Uint32Array(end);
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
