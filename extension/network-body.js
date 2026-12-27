import { responsePrefix } from './private-echo.js';

// Chrome may send text as base64. Both network tools must decode it before
// masking or slicing, and must never project binary bytes as text.
export function isTextResponse(mimeType) {
  if (!mimeType) return true;
  const type = mimeType.split(';', 1)[0].trim().toLowerCase();
  return type.startsWith('text/') || /^(?:application\/(?:json|json-seq|x-ndjson|javascript|xml|x-www-form-urlencoded|graphql|[\w.+-]+\+(?:json|xml))|image\/svg(?:\+xml)?)$/.test(type);
}

export function bodyBytes(raw, base64Encoded) {
  if (base64Encoded) {
    const padding = raw.endsWith('==') ? 2 : raw.endsWith('=') ? 1 : 0;
    return Math.max(0, Math.floor(raw.length * 3 / 4) - padding);
  }
  if (!/[^\x00-\x7f]/.test(raw)) return raw.length;
  // Count UTF-8 bytes without allocating a second full-sized response.
  const encoder = new TextEncoder();
  const buffer = new Uint8Array(Math.min(raw.length * 3, 65536));
  let bytes = 0;
  for (let offset = 0; offset < raw.length;) {
    const { read, written } = encoder.encodeInto(raw.slice(offset), buffer);
    offset += read;
    bytes += written;
  }
  return bytes;
}

export function responseText(state, raw, base64Encoded, limit) {
  let text = raw;
  if (base64Encoded) {
    // Three UTF-8 bytes per UTF-16 unit suffice, plus a possible BOM and one
    // extra unit to detect truncation. Keep whole base64 groups and enough
    // lookahead for responsePrefix to mask a secret crossing the visible cut.
    const groups = limit + (state.secrets?.[0]?.value.length ?? 0) + 2;
    let binary;
    try { binary = atob(raw.slice(0, groups * 4)); }
    catch { throw new Error('NETWORK_BODY_UNAVAILABLE: Chrome returned an unreadable body'); }
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    text = new TextDecoder().decode(bytes, { stream: raw.length > groups * 4 });
  }
  return { text: responsePrefix(state, text, limit), truncated: text.length > limit };
}
