// No whitespace, URL-safe substitutions, missing padding or non-zero tail
// bits. Buffer.from alone accepts aliases; round-trip the bounded input
// instead of scanning it a third time with a regular expression.
export function decodeCanonical(data) {
  if (typeof data !== 'string' || !data.length || data.length > 7 * 1024 * 1024 || data.length % 4) return null;
  const bytes = Buffer.from(data, 'base64');
  return bytes.toString('base64') === data ? bytes : null;
}
