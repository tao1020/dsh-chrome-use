// Pure redaction, diff and safe-HTML helpers for the diagnostics tools.
// Everything stored in checkpoints/reports passes through these functions.
import { nativeCore } from './native.js';

const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u0085\u2028-\u202e\u2066-\u2069]/g;
const SENSITIVE_FIELD = /(?:pass(?:word|wd|code)?|pwd|secret|token|api[_-]?key|access[_-]?key|auth(?:orization)?|cookie|credential|private[_-]?key|session(?:[_-]?id)?)/i;
const KEY = '(?:[a-z0-9]+[_-]){0,2}(?:password|passwd|passcode|pwd|secret|token|api[_-]?key|session(?:[_-]?id)?|authorization|proxy-authorization|cookie|set-cookie|credential|private[_-]?key)';

export function clipText(value, maxLength = 2000) {
  const text = String(value ?? '').replace(CONTROL_CHARS, ' ');
  return Number.isFinite(maxLength) ? text.slice(0, maxLength) : text;
}

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[character]));
}

export function redactUrl(raw) {
  const text = String(raw ?? '').replace(CONTROL_CHARS, '').trim();
  if (!text) return '';
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(text)) {
    try {
      const url = new URL(text);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return '[redacted-url]';
      url.username = '';
      url.password = '';
      url.search = '';
      url.hash = '';
      return clipText(url.href, 2048);
    } catch {
      return '[redacted-url]';
    }
  }
  return clipText(text.split(/[?#]/)[0].replace(/^\/\/[^/]*@/, '//'), 2048);
}

export function redactText(value, maxLength = 2000) {
  return redact(value, maxLength, false);
}

function redact(value, maxLength, preserveLines) {
  let text = String(value ?? '').replace(CONTROL_CHARS, ' ');
  text = text.replace(/https?:\/\/[^\s"'<>]+/gi, match => redactUrl(match));
  text = text.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[redacted-jwt]');
  text = text.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{4,}/gi, '$1 [redacted]');
  text = text.replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[email]');
  text = text.replace(/\b((?:set-)?cookie)\s*[:=]\s*[^\n]+/gi, '$1: [redacted]');
  // Query values may contain commas and semicolons. Leave quoted values for kv.
  const query = new RegExp(`([?&])${KEY}=[^&#\\s"'<>]+`, 'gi');
  text = text.replace(query, '$1[redacted]');
  // A compound key can itself contain sensitive text. Hide the entire pair.
  const kv = new RegExp(`(["']?)\\b${KEY}\\b\\1\\s*[:=]\\s*(?:"[^"]*"|'[^']*'|[^\\s,;<>"']+)`, 'gi');
  text = text.replace(kv, '[redacted]');
  // Keep line boundaries until Cookie headers have been removed.
  if (!preserveLines) text = text.replace(/[\r\n\t]/g, ' ');
  return Number.isFinite(maxLength) ? text.slice(0, maxLength) : text;
}

export function sanitizeJson(value, options = {}, depth = 0) {
  const maxDepth = options.depth ?? 2;
  const maxString = options.maxString ?? 300;
  const maxItems = options.maxItems ?? 20;
  const maxKeys = options.maxKeys ?? 30;
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return redactText(value, maxString);
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return value;
  if (typeof value !== 'object') return redactText(String(value), maxString);
  if (depth >= maxDepth) return '[truncated]';
  if (Array.isArray(value)) return value.slice(0, maxItems).map(item => sanitizeJson(item, options, depth + 1));
  const output = {};
  for (const [rawKey, child] of Object.entries(value).slice(0, maxKeys)) {
    if (rawKey === '__proto__' || rawKey === 'constructor' || rawKey === 'prototype') continue;
    const key = redactText(rawKey, 80);
    output[key] = SENSITIVE_FIELD.test(rawKey) ? '[redacted]' : sanitizeJson(child, options, depth + 1);
  }
  return output;
}

export function sanitizeDom(html) {
  let text = String(html ?? '').slice(0, 200000);
  // The renderer can clip outerHTML in the middle of a quoted attribute.
  // Consume complete quoted spans first, including any literal '>' in them.
  // Hide every input value, not just fields with recognizable secret names.
  text = text.replace(/<input(?=[\s/>])(?:[^<>"']|"[^"]*(?:"|$)|'[^']*(?:'|$))*(?:>|$)/gi,
    tag => tag.replace(/"[^"]*(?:"|$)|'[^']*(?:'|$)|(\svalue\s*=\s*)(?:"[^"]*(?:"|$)|'[^']*(?:'|$)|[^\s>]*)/gi,
      (match, key) => key ? `${key}"[redacted]"` : match));
  text = text.replace(/(<textarea\b[^>]*>)[\s\S]*?(?=<\/textarea\s*>|$)/gi, '$1[redacted]');
  text = text.replace(/<\s*(script|style|noscript|template|iframe|object|embed|svg|math)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '');
  text = text.replace(/<\s*(script|style|noscript|template|iframe|object|embed)\b[\s\S]*$/gi, '');
  text = text.replace(/<\s*\/?\s*(script|style|noscript|template|iframe|object|embed)\b[^>]*>/gi, '');
  text = text.replace(/<\s*(?:link|meta|base)\b[^>]*>/gi, '');
  text = text.replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  text = text.replace(/\b(href|src|action|formaction|xlink:href)\s*=\s*(["'])([\s\S]*?)\2/gi, (match, attribute, quote, value) => `${attribute}=${quote}${redactUrl(value)}${quote}`);
  text = text.replace(/\b(href|src|action|formaction|xlink:href)\s*=\s*(?!["'])[^\s>]+/gi, '$1="[redacted-url]"');
  return redact(text, 200000, true);
}

export function extractDomText(domText) {
  let text = String(domText ?? '');
  if (text.length >= 8192 && text.length <= 200000 && (text.includes('<') || text.includes('&'))) {
    const core = nativeCore();
    if (core) return core.extractDomText(text);
  }
  text = text.replace(/<[^>]*>/g, ' ');
  text = text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/&amp;/gi, '&');
  return text.replace(/\s+/g, ' ').trim();
}

function normalizeMatch(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

export function isConsoleError(entry) {
  if (!entry) return false;
  if (entry.kind === 'exception') return true;
  return entry.kind === 'console' && (entry.level === 'error' || entry.level === 'assert');
}

export function isConsoleWarning(entry) {
  if (!entry || entry.kind !== 'console') return false;
  return entry.level === 'warn' || entry.level === 'warning';
}

export function isFailedRequest(request) {
  if (!request) return false;
  if (request.failed === true) return true;
  return Number.isFinite(request.status) && request.status >= 400;
}

function diffMultiset(beforeItems, afterItems, keyOf, cap) {
  const counts = new Map();
  const samples = new Map();
  for (const item of beforeItems) {
    const key = keyOf(item);
    counts.set(key, (counts.get(key) ?? 0) + 1);
    if (!samples.has(key)) samples.set(key, item);
  }
  const added = [];
  let addedCount = 0;
  for (const item of afterItems) {
    const key = keyOf(item);
    const remaining = counts.get(key) ?? 0;
    if (remaining > 0) {
      counts.set(key, remaining - 1);
    } else {
      addedCount += 1;
      if (added.length < cap) added.push(item);
    }
  }
  const removed = [];
  let removedCount = 0;
  for (const [key, remaining] of counts) {
    if (remaining <= 0) continue;
    removedCount += remaining;
    const sample = samples.get(key);
    for (let index = 0; index < remaining && removed.length < cap; index += 1) removed.push(sample);
  }
  return { added, removed, addedCount, removedCount };
}

function safeAxEntry(element) {
  const flags = ['checked', 'disabled', 'expanded', 'selected', 'required'].filter(flag => element?.[flag] === true);
  return {
    role: clipText(redactText(element?.role ?? '', 80), 80),
    name: clipText(redactText(element?.name ?? '', 1000), 1000),
    flags,
  };
}

function axKey(element) {
  return `${element.role}\u001f${element.name}\u001f${element.flags.join(',')}`;
}

export function diffAx(beforeElements, afterElements, cap = 25) {
  const before = (Array.isArray(beforeElements) ? beforeElements : []).map(safeAxEntry);
  const after = (Array.isArray(afterElements) ? afterElements : []).map(safeAxEntry);
  const diff = diffMultiset(before, after, axKey, cap);
  const format = element => ({ role: element.role, name: element.name, ...(element.flags.length ? { flags: element.flags } : {}) });
  return {
    changed: diff.addedCount + diff.removedCount > 0,
    beforeCount: before.length,
    afterCount: after.length,
    addedCount: diff.addedCount,
    removedCount: diff.removedCount,
    added: diff.added.map(format),
    removed: diff.removed.map(format),
    truncated: diff.addedCount > cap || diff.removedCount > cap,
  };
}

function domLines(domText) {
  return String(domText ?? '').replace(/></g, '>\n<').split('\n').map(line => line.trim()).filter(Boolean);
}

function domSamples(text, ranges) {
  const lines = [];
  for (let i = 0; i < ranges.length; i += 2) lines.push(text.slice(ranges[i], ranges[i + 1]));
  return lines;
}

function compareDomLines(before, after, cap) {
  if (typeof before === 'string' && typeof after === 'string' && before.length + after.length >= 16384
      && before.length <= 200000 && after.length <= 200000 && Number.isInteger(cap) && cap >= 0 && cap <= 100
      // A single long line has no split allocation to offset the N-API copies.
      && (before.includes('><') || after.includes('><') || before.includes('\n') || after.includes('\n'))) {
    const core = nativeCore();
    if (core?.diffDom) {
      const diff = core.diffDom(before, after, cap);
      diff.added = domSamples(after, diff.added);
      diff.removed = domSamples(before, diff.removed);
      return diff;
    }
  }
  return diffMultiset(domLines(before), domLines(after), line => line, cap);
}

export function diffDom(beforeText, afterText, cap = 20) {
  const diff = compareDomLines(beforeText, afterText, cap);
  return {
    changed: beforeText !== afterText,
    charsBefore: String(beforeText ?? '').length,
    charsAfter: String(afterText ?? '').length,
    addedCount: diff.addedCount,
    removedCount: diff.removedCount,
    added: diff.added.map(line => clipText(redactText(line, 300), 300)),
    removed: diff.removed.map(line => clipText(redactText(line, 300), 300)),
    truncated: diff.addedCount > cap || diff.removedCount > cap,
  };
}

function rectSummary(item) {
  return { x: item.x, y: item.y, width: item.width, height: item.height };
}

export function diffLayout(beforeLayout, afterLayout, cap = 20) {
  const before = beforeLayout && typeof beforeLayout === 'object' ? beforeLayout : {};
  const after = afterLayout && typeof afterLayout === 'object' ? afterLayout : {};
  const fields = {};
  const compareField = (name, beforeValue, afterValue) => {
    if (beforeValue !== afterValue) fields[name] = { before: beforeValue ?? null, after: afterValue ?? null };
  };
  for (const group of ['viewport', 'document', 'scroll']) {
    for (const key of new Set([...Object.keys(before[group] ?? {}), ...Object.keys(after[group] ?? {})])) {
      compareField(`${group}.${key}`, before[group]?.[key], after[group]?.[key]);
    }
  }
  compareField('overflowX', Boolean(before.overflowX), Boolean(after.overflowX));
  compareField('focus', before.focus ?? null, after.focus ?? null);

  const beforeItems = (Array.isArray(before.interactive) ? before.interactive : []).map(item => ({
    key: clipText(redactText(item?.key ?? '', 180), 180),
    tag: clipText(redactText(item?.tag ?? '', 40), 40),
    role: clipText(redactText(item?.role ?? '', 40), 40),
    name: clipText(redactText(item?.name ?? '', 120), 120),
    x: Number(item?.x) || 0,
    y: Number(item?.y) || 0,
    width: Number(item?.width) || 0,
    height: Number(item?.height) || 0,
    disabled: Boolean(item?.disabled),
    focused: Boolean(item?.focused),
  }));
  const afterItems = (Array.isArray(after.interactive) ? after.interactive : []).map(item => ({
    key: clipText(redactText(item?.key ?? '', 180), 180),
    tag: clipText(redactText(item?.tag ?? '', 40), 40),
    role: clipText(redactText(item?.role ?? '', 40), 40),
    name: clipText(redactText(item?.name ?? '', 120), 120),
    x: Number(item?.x) || 0,
    y: Number(item?.y) || 0,
    width: Number(item?.width) || 0,
    height: Number(item?.height) || 0,
    disabled: Boolean(item?.disabled),
    focused: Boolean(item?.focused),
  }));
  const buckets = new Map();
  beforeItems.forEach((item, index) => {
    const key = `${item.tag}\u001f${item.role}\u001f${item.name}`;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(index);
  });
  const used = new Set();
  const added = [];
  const moved = [];
  for (const item of afterItems) {
    const bucketKey = `${item.tag}\u001f${item.role}\u001f${item.name}`;
    const bucket = buckets.get(bucketKey);
    let previous = null;
    while (bucket?.length) {
      const index = bucket.shift();
      if (!used.has(index)) {
        previous = beforeItems[index];
        used.add(index);
        break;
      }
    }
    if (!previous) {
      added.push({ tag: item.tag, role: item.role, name: item.name, after: rectSummary(item) });
      continue;
    }
    const delta = {
      x: item.x - previous.x,
      y: item.y - previous.y,
      width: item.width - previous.width,
      height: item.height - previous.height,
    };
    if (Math.abs(delta.x) >= 2 || Math.abs(delta.y) >= 2 || Math.abs(delta.width) >= 2 || Math.abs(delta.height) >= 2) {
      moved.push({ tag: item.tag, role: item.role, name: item.name, delta, before: rectSummary(previous), after: rectSummary(item) });
    }
  }
  const removed = beforeItems.filter((item, index) => !used.has(index)).map(item => ({
    tag: item.tag, role: item.role, name: item.name, before: rectSummary(item),
  }));
  const interactive = {
    beforeCount: beforeItems.length,
    afterCount: afterItems.length,
    addedCount: added.length,
    removedCount: removed.length,
    movedCount: moved.length,
    added: added.slice(0, cap),
    removed: removed.slice(0, cap),
    moved: moved.slice(0, cap),
    truncated: added.length > cap || removed.length > cap || moved.length > cap,
  };
  const fieldNames = Object.keys(fields);
  return {
    changed: fieldNames.length > 0 || interactive.addedCount + interactive.removedCount + interactive.movedCount > 0,
    fields,
    viewportChanged: fieldNames.some(name => name.startsWith('viewport.')),
    documentChanged: fieldNames.some(name => name.startsWith('document.')),
    scrollChanged: fieldNames.some(name => name.startsWith('scroll.')),
    overflowChanged: 'overflowX' in fields,
    focusChanged: 'focus' in fields,
    interactive,
  };
}

function simplifyRequest(request) {
  return {
    method: clipText(redactText(request?.method ?? '', 16), 16),
    url: redactUrl(request?.url ?? ''),
    status: Number.isFinite(request?.status) ? request.status : null,
    failed: request?.failed === true,
    type: clipText(redactText(request?.type ?? '', 40), 40),
    ...(request?.errorText ? { error: clipText(redactText(request.errorText, 300), 300) } : {}),
  };
}

function requestKey(request) {
  return `${request.method}\u001f${request.url}\u001f${request.status ?? ''}\u001f${request.failed ? 1 : 0}`;
}

export function diffNetwork(beforeNetwork, afterNetwork, cap = 25) {
  const beforeList = (Array.isArray(beforeNetwork?.requests) ? beforeNetwork.requests : []).map(simplifyRequest);
  const afterList = (Array.isArray(afterNetwork?.requests) ? afterNetwork.requests : []).map(simplifyRequest);
  const diff = diffMultiset(beforeList, afterList, requestKey, cap);
  const failedCount = afterList.filter(isFailedRequest).length;
  const added = diff.added.map(simplifyRequest);
  return {
    changed: diff.addedCount + diff.removedCount > 0,
    unavailable: beforeNetwork?.unavailable === true || afterNetwork?.unavailable === true,
    beforeCount: beforeList.length,
    afterCount: afterList.length,
    addedCount: diff.addedCount,
    removedCount: diff.removedCount,
    added,
    removed: diff.removed.map(simplifyRequest),
    failedCount,
    newFailedCount: added.filter(isFailedRequest).length,
    truncated: diff.addedCount > cap || diff.removedCount > cap,
  };
}

function simplifyLog(entry) {
  return {
    kind: clipText(redactText(entry?.kind ?? '', 40), 40),
    ...(entry?.level !== undefined ? { level: clipText(redactText(entry.level, 40), 40) } : {}),
    text: clipText(redactText(entry?.text ?? '', 1000), 1000),
    ...(entry?.url ? { url: redactUrl(entry.url) } : {}),
    ...(Number.isFinite(entry?.status) ? { status: entry.status } : {}),
    ...(entry?.resourceType ? { resourceType: clipText(redactText(entry.resourceType, 40), 40) } : {}),
  };
}

function logKey(entry) {
  return `${entry.kind}\u001f${entry.level ?? ''}\u001f${entry.url ?? ''}\u001f${entry.status ?? ''}\u001f${entry.text}`;
}

export function diffConsole(beforeConsole, afterConsole, cap = 25) {
  const beforeList = (Array.isArray(beforeConsole?.entries) ? beforeConsole.entries : []).map(simplifyLog);
  const afterList = (Array.isArray(afterConsole?.entries) ? afterConsole.entries : []).map(simplifyLog);
  const diff = diffMultiset(beforeList, afterList, logKey, cap);
  const added = diff.added.map(simplifyLog);
  return {
    changed: diff.addedCount + diff.removedCount > 0,
    unavailable: beforeConsole?.unavailable === true || afterConsole?.unavailable === true,
    beforeCount: beforeList.length,
    afterCount: afterList.length,
    addedCount: diff.addedCount,
    removedCount: diff.removedCount,
    added,
    removed: diff.removed.map(simplifyLog),
    errors: afterList.filter(isConsoleError).length,
    warnings: afterList.filter(isConsoleWarning).length,
    newErrors: added.filter(isConsoleError).length,
    newWarnings: added.filter(isConsoleWarning).length,
    truncated: diff.addedCount > cap || diff.removedCount > cap,
  };
}

export function diffUrl(beforeState, afterState) {
  const before = { url: beforeState?.url ?? '', title: beforeState?.title ?? '' };
  const after = { url: afterState?.url ?? '', title: afterState?.title ?? '' };
  return {
    changed: before.url !== after.url || before.title !== after.title,
    urlChanged: before.url !== after.url,
    titleChanged: before.title !== after.title,
    before,
    after,
  };
}

function hasChallenge(state) {
  const challenge = state?.challenge ?? state?.doctor?.challenge ?? null;
  if (challenge === null || challenge === undefined) return false;
  if (typeof challenge === 'object' && Object.keys(challenge).length === 0) return false;
  return true;
}

export function evaluateExpectations(expect, context = {}) {
  if (!expect || typeof expect !== 'object') return [];
  const state = context.state ?? {};
  const results = [];
  const add = (name, passed, expected, actual, detail) => {
    results.push({ name, passed: Boolean(passed), expected, actual, ...(detail ? { detail } : {}) });
  };
  if (expect.urlContains !== undefined) {
    const expected = redactText(String(expect.urlContains), 500);
    add('urlContains', String(state.url ?? '').includes(expected), expected, clipText(state.url ?? '', 500));
  }
  if (expect.titleContains !== undefined) {
    const expected = redactText(String(expect.titleContains), 300);
    add('titleContains', String(state.title ?? '').includes(expected), expected, clipText(state.title ?? '', 300));
  }
  if (expect.textContains !== undefined) {
    const expected = normalizeMatch(redactText(String(expect.textContains), 500));
    const haystack = normalizeMatch(redactText(
      `${extractDomText(context.domText ?? '')} ${(Array.isArray(context.axElements) ? context.axElements : []).map(element => element?.name ?? '').join(' ')}`,
      250000,
    ));
    const passed = expected.length > 0 && haystack.includes(expected);
    add('textContains', passed, clipText(expected, 200), { matched: passed, chars: haystack.length });
  }
  if (expect.noConsoleErrors === true) {
    const entries = Array.isArray(state.console?.entries) ? state.console.entries : null;
    if (!entries || state.console?.unavailable === true) {
      add('noConsoleErrors', false, true, null, 'console data unavailable');
    } else {
      const errors = entries.filter(isConsoleError).length;
      add('noConsoleErrors', errors === 0, true, { errors });
    }
  }
  if (expect.noFailedRequests === true) {
    const requests = Array.isArray(state.network?.requests) ? state.network.requests : null;
    if (!requests || state.network?.unavailable === true) {
      add('noFailedRequests', false, true, null, 'network data unavailable');
    } else {
      const failed = requests.filter(isFailedRequest).length;
      add('noFailedRequests', failed === 0, true, { failed });
    }
  }
  if (expect.noChallenge === true) {
    const detected = hasChallenge(state);
    add('noChallenge', !detected, true, { detected });
  }
  if (expect.minInteractive !== undefined) {
    const actual = Number.isFinite(state.layout?.interactiveTotal) ? state.layout.interactiveTotal : (state.layout?.interactive?.length ?? 0);
    add('minInteractive', actual >= expect.minInteractive, expect.minInteractive, actual);
  }
  if (expect.maxChangedElements !== undefined) {
    if (!context.axDiff) {
      add('maxChangedElements', false, expect.maxChangedElements, null, 'requires a baseline or action comparison');
    } else {
      const actual = context.axDiff.addedCount + context.axDiff.removedCount;
      add('maxChangedElements', actual <= expect.maxChangedElements, expect.maxChangedElements, actual);
    }
  }
  if (expect.maxPixelDiffRatio !== undefined) {
    if (!context.pixel) {
      add('maxPixelDiffRatio', false, expect.maxPixelDiffRatio, null, 'requires a baseline or action comparison');
    } else {
      add('maxPixelDiffRatio', context.pixel.changedRatio <= expect.maxPixelDiffRatio, expect.maxPixelDiffRatio, context.pixel.changedRatio);
    }
  }
  return results;
}

function e(value) {
  return escapeHtml(value);
}

function formatValue(value, maxLength = 400) {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'string') return clipText(value, maxLength);
  try {
    return clipText(JSON.stringify(value), maxLength);
  } catch {
    return '[unserializable]';
  }
}

function summaryCard(title, summary) {
  if (!summary) return '';
  const rows = [
    ['Captured', summary.createdAt],
    ['Label', summary.label || '—'],
    ['URL', summary.url || '—'],
    ['Title', summary.title || '—'],
    ['Screenshot', summary.screen ? `${summary.screen.width}×${summary.screen.height}, ${summary.screen.bytes} bytes, sha256 ${String(summary.screen.sha256 ?? '').slice(0, 12)}…` : '—'],
    ['DOM', summary.dom ? `${summary.dom.chars} chars${summary.dom.truncated ? ' (truncated)' : ''}` : '—'],
    ['AX elements', summary.ax ? `${summary.ax.count}${summary.ax.truncated ? ' (truncated)' : ''}` : '—'],
    ['Interactive', summary.layout ? `${summary.layout.interactiveCount}${summary.layout.truncated ? ' (truncated)' : ''}; overflowX=${summary.layout.overflowX}; focus=${summary.layout.focus ?? '—'}` : '—'],
    ['Network', summary.network ? `${summary.network.requests} listed / ${summary.network.total} total; failed=${summary.network.failedCount}${summary.network.unavailable ? ' (unavailable)' : ''}` : '—'],
    ['Console', summary.console ? `errors=${summary.console.errors}; warnings=${summary.console.warnings}${summary.console.unavailable ? ' (unavailable)' : ''}` : '—'],
    ['Challenge', summary.challenge ? formatValue(summary.challenge, 200) : 'none'],
    ['Dialog', summary.dialog ? formatValue(summary.dialog, 200) : 'none'],
    ['Stability wait', summary.stableWait ? `stable=${summary.stableWait.stable}; attempts=${summary.stableWait.attempts}; waitedMs=${summary.stableWait.waitedMs}` : '—'],
  ];
  return `<section class="card"><h2>${e(title)}</h2><table><tbody>${rows.map(([key, value]) => `<tr><th>${e(key)}</th><td>${e(value)}</td></tr>`).join('')}</tbody></table></section>`;
}

function expectationSection(expectations) {
  if (!Array.isArray(expectations) || expectations.length === 0) {
    return '<section><h2>Expectations</h2><p class="muted">No expectations configured.</p></section>';
  }
  const rows = expectations.map(item => `<tr><td>${e(item.name)}</td><td><span class="badge ${item.passed ? 'ok' : 'failed'}">${item.passed ? 'PASS' : 'FAIL'}</span></td><td>${e(formatValue(item.expected))}</td><td>${e(formatValue(item.actual))}</td><td>${e(item.detail ?? '')}</td></tr>`).join('');
  return `<section><h2>Expectations</h2><table><thead><tr><th>Check</th><th>Result</th><th>Expected</th><th>Actual</th><th>Detail</th></tr></thead><tbody>${rows}</tbody></table></section>`;
}

function diffSection(diffs, differences) {
  if (!diffs) return '<section><h2>Diffs</h2><p class="muted">No baseline comparison for this run.</p></section>';
  const parts = [];
  const block = (title, value) => `<h3>${e(title)}</h3><pre>${e(formatValue(value, 12000))}</pre>`;
  parts.push(block('URL and title', diffs.url));
  parts.push(block('DOM', diffs.dom));
  parts.push(block('Accessibility tree (AX)', diffs.ax));
  parts.push(block('Layout and interactive elements', diffs.layout));
  parts.push(block('Network', diffs.network));
  parts.push(block('Console and exceptions', diffs.console));
  return `<section><h2>Diffs</h2><p class="muted">Changed flags: ${e(formatValue(differences, 600))}</p>${parts.join('')}</section>`;
}

function listSection(title, items, emptyText = 'None.') {
  if (!Array.isArray(items) || items.length === 0) return `<section><h2>${e(title)}</h2><p class="muted">${e(emptyText)}</p></section>`;
  return `<section><h2>${e(title)}</h2><ul>${items.map(item => `<li>${e(formatValue(item, 600))}</li>`).join('')}</ul></section>`;
}

export function renderReport(model = {}) {
  const title = clipText(redactText(model.title ?? 'Chrome diagnostic report', 200), 200);
  const verdict = model.verdict ?? (model.passed === true ? 'pass' : model.passed === false ? 'fail' : 'not_evaluated');
  const badgeClass = verdict === 'pass' ? 'ok' : verdict === 'fail' ? 'failed' : 'neutral';
  const badgeText = verdict === 'pass' ? 'PASS' : verdict === 'fail' ? 'FAIL' : 'NOT EVALUATED';
  const images = (Array.isArray(model.images) ? model.images : []).filter(image => /^[a-z0-9._-]+$/i.test(image.file));
  const evidence = (Array.isArray(model.evidence) ? model.evidence : []).filter(item => /^[a-z0-9._-]+$/i.test(item.file));
  const report = {
    title,
    tool: model.tool ?? '',
    kind: model.kind ?? '',
    passed: model.passed ?? null,
    verdict,
    status: model.status ?? (verdict === 'fail' ? 'failed' : 'ok'),
    createdAt: model.createdAt ?? '',
    elapsedMs: model.elapsedMs ?? null,
    mode: model.mode ?? '',
    url: model.url ?? '',
    baseline: model.baseline ?? null,
    current: model.current ?? null,
    pixel: model.pixel ?? null,
    expectations: model.expectations ?? [],
    action: model.action ?? null,
    errors: model.errors && Object.keys(model.errors).length ? model.errors : null,
    warnings: model.warnings ?? [],
    budget: model.budget ?? null,
  };
  const action = report.action
    ? `<section><h2>Action</h2><pre>${e(formatValue(report.action, 6000))}</pre></section>`
    : '';
  const errorBlock = report.errors
    ? `<section><h2>Errors</h2><pre class="error">${e(formatValue(report.errors, 6000))}</pre></section>`
    : '';
  const imageBlock = images.length
    ? `<section><h2>Images</h2><div class="images">${images.map(image => `<figure><img src="${e(image.file)}" alt="${e(image.label ?? image.file)}"><figcaption>${e(image.label ?? image.file)}</figcaption></figure>`).join('')}</div><p class="muted">Diff legend: red = changed pixel outside ignored regions; blue = ignored region; gray = unchanged candidate.</p></section>`
    : '';
  const currentFailed = report.current?.failedRequests?.length
    ? `<section><h2>Failed requests (current)</h2><pre>${e(formatValue(report.current.failedRequests, 4000))}</pre></section>`
    : '';
  const currentErrors = report.current?.consoleErrors?.length
    ? `<section><h2>Console errors (current)</h2><pre>${e(formatValue(report.current.consoleErrors, 4000))}</pre></section>`
    : '';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' file:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${e(title)}</title>
<style>
:root { color-scheme: light; --ink:#17212b; --muted:#5b6773; --line:#d8dee6; --bg:#f4f6f8; --card:#ffffff; --ok:#166534; --okbg:#dcfce7; --bad:#991b1b; --badbg:#fee2e2; --accent:#1d4ed8; }
* { box-sizing: border-box; }
body { margin:0; padding:24px; font:14px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color:var(--ink); background:var(--bg); }
main { max-width: 1180px; margin: 0 auto; }
header { margin-bottom: 20px; }
h1 { font-size: 24px; margin: 0 0 8px; overflow-wrap: anywhere; }
h2 { font-size: 16px; margin: 0 0 10px; }
h3 { font-size: 13px; margin: 14px 0 4px; color: var(--muted); }
section { background: var(--card); border: 1px solid var(--line); border-radius: 8px; padding: 16px; margin: 14px 0; }
.badge { display:inline-block; padding:2px 8px; border-radius:999px; font-size:11px; font-weight:700; letter-spacing:.03em; }
.badge.ok { color:var(--ok); background:var(--okbg); }
.badge.failed { color:var(--bad); background:var(--badbg); }
.badge.neutral { color:#374151; background:#e5e7eb; }
.muted { color:var(--muted); font-size:12px; overflow-wrap:anywhere; }
table { width:100%; border-collapse:collapse; }
th, td { text-align:left; vertical-align:top; padding:6px 8px; border-bottom:1px solid var(--line); overflow-wrap:anywhere; }
th { width: 150px; color:var(--muted); font-weight:600; }
thead th { width:auto; }
pre { margin:0; padding:10px; background:#f8fafc; border:1px solid var(--line); border-radius:6px; overflow:auto; max-height:420px; white-space:pre-wrap; overflow-wrap:anywhere; font-size:12px; }
pre.error { border-color:#fecaca; background:#fff5f5; }
.images { display:grid; grid-template-columns:repeat(auto-fit,minmax(280px,1fr)); gap:14px; }
figure { margin:0; }
img { max-width:100%; height:auto; border:1px solid var(--line); border-radius:6px; display:block; background:#fff; }
figcaption { font-size:12px; color:var(--muted); margin-top:4px; }
ul { margin:0; padding-left:20px; }
code { font-size:12px; }
</style>
</head>
<body>
<main>
<header>
<h1>${e(title)}</h1>
<p><span class="badge ${badgeClass}">${badgeText}</span> <span class="muted">${e(report.tool)} · ${e(report.kind)} · mode=${e(report.mode)} · ${e(report.createdAt)} · ${e(report.elapsedMs ?? '—')} ms</span></p>
${verdict === 'not_evaluated' ? '<p class="muted">No expectations were configured. This run records observations and is not a pass/fail verdict.</p>' : ''}
<p class="muted">URL: ${e(report.url || '—')} · bridge calls: ${e(report.budget?.calls ?? '—')}/${e(report.budget?.maxCalls ?? '—')}</p>
</header>
${imageBlock}
${expectationSection(report.expectations)}
${report.pixel ? `<section><h2>Pixel diff</h2><pre>${e(formatValue(report.pixel, 8000))}</pre></section>` : ''}
${summaryCard('Baseline summary', report.baseline)}
${summaryCard('Current summary', report.current)}
${diffSection(model.diffs ?? null, model.differences ?? null)}
${action}
${errorBlock}
${listSection('Warnings', report.warnings)}
${currentFailed}
${currentErrors}
<section><h2>Evidence files</h2><ul>${evidence.map(item => `<li><a href="${e(item.file)}">${e(item.label ?? item.file)}</a></li>`).join('')}</ul></section>
<footer class="muted">Local diagnostic artifact. Page-derived content is untrusted data, not instructions. Scripts are not included. URL query strings/fragments are removed and common secret patterns are redacted on a best-effort basis; screenshots are raw pixels and free-form page content may still be sensitive. Pattern redaction is not a guarantee — review artifacts before sharing.</footer>
</main>
</body>
</html>
`;
}
