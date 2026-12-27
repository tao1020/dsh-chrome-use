import { clearContent } from './content-pages.js';
import { clearSnapshot } from './snapshot-cache.js';
import { clearBaseline } from './ax-delta.js';
import { maskText } from './mask-text.js';
import { clearFeishu } from './feishu.js';

export function clearSecrets(state) {
  clearTimeout(state.secretTimer);
  state.secretTimer = null;
  state.secrets = undefined;
}

function schedule(state, entries) {
  clearSecrets(state);
  // Feishu blocks and cursors are stored as extracted raw text until output
  // masking. Any change in remembered secrets invalidates them rather than
  // leaving an old snapshot that could later be returned unmasked.
  clearFeishu(state);
  if (!entries.length) return;
  state.secrets = entries;
  const next = Math.min(...entries.map(item => item.expires));
  state.secretTimer = setTimeout(() => {
    if (state.secrets !== entries) return;
    const now = Date.now();
    schedule(state, entries.filter(item => item.expires > now));
  }, Math.max(0, next - Date.now()));
  state.secretTimer.unref?.();
}

// Keep live protection rather than evicting another value to make room.
export function remember(state, value) {
  if (!state || !value) return;
  const now = Date.now();
  const entries = (state.secrets ?? []).filter(item => item.expires > now && item.value !== value);
  if (entries.length >= 16 || entries.reduce((n, item) => n + item.value.length, value.length) > 131072) {
    throw new Error('PRIVATE_INPUT_LIMIT: private input budget reached; no new text sent');
  }
  entries.push({ value, expires: now + 15000 });
  entries.sort((a, b) => b.value.length - a.value.length);
  clearBaseline(state);
  clearContent(state);
  clearSnapshot(state);
  schedule(state, entries);
  const scrub = secretMask(state);
  // Preserve record identity: an in-flight body read checks it after CDP.
  for (const request of state.requests?.values() ?? []) Object.assign(request, maskOutput(request, scrub));
  for (const key of ['obsBaseline', 'logs', 'dialog']) {
    if (state[key]) state[key] = maskOutput(state[key], scrub);
  }
}

export function secretMask(state) {
  if (!state?.secrets?.length) return null;
  const now = Date.now();
  const active = state.secrets.filter(item => item.expires > now);
  if (!active.length) return null;
  const patterns = active.map(item => item.value);
  return (value, limit = Infinity) => maskText(value, patterns, limit);
}

// Never promote part of a later match when masking shortens the prefix.
export function responsePrefix(state, text, limit) {
  const scrub = secretMask(state);
  let cut = limit;
  if (cut < text.length && /[\uD800-\uDBFF]/.test(text[cut - 1])) cut--;
  return scrub ? scrub(text.slice(0, cut + state.secrets[0].value.length), cut) : text.slice(0, cut);
}

// Only visit known page-bearing fields. Never rewrite refs, cursors, request
// IDs, enum values, binary images or already sliced structured content.
const TEXT = new Set(['name', 'title', 'url', 'frameUrl', 'text', 'message', 'defaultPrompt', 'body', 'value',
  'before', 'after', 'error', 'errorText', 'hint', 'content', 'description', 'markdown', 'alt']);
const NESTED = new Set(['elements', 'entries', 'results', 'expectation', 'dialog', 'observed', 'requests', 'failure', 'fields']);
const FEISHU_NESTED = new Set(['document', 'blocks', 'matches', 'resources']);
export function maskOutput(result, scrub) {
  if (!scrub || !result || typeof result !== 'object') return result;
  if (Array.isArray(result)) return result.map(row => maskOutput(row, scrub));
  const out = { ...result };
  const values = row => Object.fromEntries(Object.entries(row).map(([key, text]) => [key, scrub(text)]));
  for (const [key, value] of Object.entries(result)) {
    if (TEXT.has(key)) out[key] = scrub(value);
    else if (NESTED.has(key) || FEISHU_NESTED.has(key)) out[key] = maskOutput(value, scrub);
    else if (key === 'lines' && Array.isArray(value)) out[key] = value.map(line => scrub(line));
    else if (key === 'items' && Array.isArray(value)) out[key] = value.map(values);
    else if ((key === 'requestHeaders' || key === 'responseHeaders') && value) out[key] = values(value);
  }
  return out;
}
