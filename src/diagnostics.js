import { lstat, mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { isAbsolute, join, parse as parsePath, resolve, sep } from 'node:path';
import { randomBytes } from 'node:crypto';
import { validateArgs } from '../extension/protocol.js';
import { decodeScreenshot, pixelDiffAsync, readPngInfo, sha256 } from './diagnostics-image.js';
import {
  clipText, redactUrl, redactText, sanitizeJson, sanitizeDom, diffAx, diffDom, diffLayout,
  diffNetwork, diffConsole, diffUrl, evaluateExpectations, isConsoleError, isConsoleWarning,
  isFailedRequest, renderReport,
} from './diagnostics-report.js';

const DEFAULT_SETTLE_MS = 1200;
const DEFAULT_THRESHOLD = 8;
const MAX_AX_ELEMENTS = 600;
const MAX_DOM_CHARS = 60000;
const MAX_NETWORK_ITEMS = 100;
const MAX_CONSOLE_ITEMS = 100;
const MAX_BRIDGE_CALLS = 64;
const MAX_REPORT_BYTES = 1024 * 1024;
const MAX_SUMMARY_BYTES = 1024 * 1024;
const MAX_STORED_FILE_BYTES = 8 * 1024 * 1024;
const CHECKPOINT_ID = /^ck-[a-f0-9]{12}$/;
const SAFE_FILE_NAME = /^[a-z0-9._-]+$/i;
const TOOL_SHORT_NAMES = new Set(['checkpoint', 'compare', 'action_diff', 'test_report']);

const STABILITY_EXPRESSION = `(() => {
  const root = document.documentElement;
  const body = document.body;
  const nodes = body ? Array.from(body.querySelectorAll('a,button,input,select,textarea,[role],[tabindex],[contenteditable="true"]')).slice(0, 80) : [];
  const target = nodes.map(el => [el.tagName, el.getAttribute('role') || '', el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('name') || '', el.disabled ? 1 : 0].join(':')).join('|').slice(0, 1500);
  const rects = nodes.map(el => { const r = el.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)].join(','); }).join(';').slice(0, 1500);
  return {
    url: String(location.href),
    ready: String(document.readyState),
    title: String(document.title).slice(0, 200),
    width: root ? root.scrollWidth : 0,
    height: root ? root.scrollHeight : 0,
    viewportWidth: innerWidth,
    viewportHeight: innerHeight,
    nodes: body ? body.getElementsByTagName('*').length : 0,
    textLength: body ? String(body.innerText || '').length : 0,
    target,
    rects
  };
})()`;

const LAYOUT_EXPRESSION = `(() => {
  const root = document.documentElement;
  const body = document.body;
  const clip = (value, limit) => String(value == null ? '' : value).replace(/\\s+/g, ' ').trim().slice(0, limit);
  const labelOf = el => clip(el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('name') || el.getAttribute('placeholder') || (el.tagName === 'INPUT' ? '' : (el.innerText || '')) || el.getAttribute('alt') || el.tagName.toLowerCase(), 120);
  const isVisible = el => {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const style = getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) !== 0;
  };
  const elements = body ? Array.from(body.querySelectorAll('a[href],button,input,select,textarea,summary,[role],[tabindex],[contenteditable="true"],[onclick]')) : [];
  const interactive = [];
  for (const el of elements) {
    if (interactive.length >= 120) break;
    let rect;
    try { rect = el.getBoundingClientRect(); } catch (error) { continue; }
    if (!isVisible(el)) continue;
    const role = el.getAttribute('role') || (el.tagName === 'A' ? 'link' : el.tagName === 'BUTTON' ? 'button' : el.tagName.toLowerCase());
    const name = labelOf(el);
    interactive.push({
      key: clip(role, 40) + ':' + name,
      tag: el.tagName.toLowerCase(),
      role: clip(role, 40),
      name,
      x: Math.round(rect.left + scrollX),
      y: Math.round(rect.top + scrollY),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      disabled: Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true'),
      focused: el === document.activeElement
    });
  }
  const focusEl = document.activeElement;
  return {
    viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio || 1 },
    document: { width: root ? root.scrollWidth : 0, height: root ? root.scrollHeight : 0 },
    scroll: { x: Math.round(scrollX), y: Math.round(scrollY) },
    overflowX: Boolean(root && root.scrollWidth > innerWidth + 1),
    focus: focusEl && focusEl !== body ? clip(focusEl.tagName.toLowerCase() + ':' + labelOf(focusEl), 160) : null,
    interactive,
    interactiveTotal: elements.length,
    truncated: elements.length > interactive.length
  };
})()`;

function abortedError(signal) {
  const reason = signal?.reason;
  if (reason instanceof Error) return reason;
  const error = new Error(reason === undefined ? 'CANCELED: diagnostic canceled' : String(reason));
  error.name = 'AbortError';
  error.code = reason === undefined ? 'CANCELED' : 'ABORTED';
  return error;
}

function checkAborted(signal) {
  if (signal?.aborted) throw abortedError(signal);
}

function isAbort(error, signal) {
  return Boolean(signal?.aborted) || error?.name === 'AbortError' || /^CANCELED\b/.test(String(error?.message ?? ''));
}

function sleep(ms, signal) {
  return new Promise((resolvePromise, rejectPromise) => {
    let timer;
    const onAbort = () => {
      clearTimeout(timer);
      signal?.removeEventListener?.('abort', onAbort);
      rejectPromise(abortedError(signal));
    };
    if (signal?.aborted) {
      onAbort();
      return;
    }
    timer = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort);
      resolvePromise();
    }, Math.max(0, ms));
    signal?.addEventListener?.('abort', onAbort, { once: true });
  });
}

function normalizeDirOption(dir) {
  if (typeof dir !== 'string' || !dir.trim() || /\p{Cc}/u.test(dir)) {
    throw new Error('DIAGNOSTICS_INVALID_DIR: dir must be an absolute private session directory');
  }
  if (!isAbsolute(dir)) throw new Error('DIAGNOSTICS_INVALID_DIR: dir must be an absolute private session directory');
  const resolved = resolve(dir);
  if (resolved === parsePath(resolved).root) throw new Error('DIAGNOSTICS_INVALID_DIR: refusing the filesystem root');
  return resolved;
}

function safeJoin(base, ...parts) {
  const root = resolve(base);
  const target = resolve(root, ...parts);
  if (target !== root && !target.startsWith(root + sep)) throw new Error('DIAGNOSTICS_UNSAFE_PATH: path escapes the private session directory');
  return target;
}

async function ensureBase(ctx) {
  if (ctx.realDir) return ctx.realDir;
  await mkdir(ctx.dir, { recursive: true, mode: 0o700 });
  const info = await stat(ctx.dir);
  if (!info.isDirectory()) throw new Error('DIAGNOSTICS_INVALID_DIR: session path is not a directory');
  ctx.realDir = await realpath(ctx.dir);
  return ctx.realDir;
}

async function existingBase(ctx) {
  if (ctx.realDir) return ctx.realDir;
  let info;
  try {
    info = await stat(ctx.dir);
  } catch (error) {
    if (error?.code === 'ENOENT') throw new Error('DIAGNOSTICS_CHECKPOINT_NOT_FOUND: session directory does not exist');
    throw error;
  }
  if (!info.isDirectory()) throw new Error('DIAGNOSTICS_INVALID_DIR: session path is not a directory');
  ctx.realDir = await realpath(ctx.dir);
  return ctx.realDir;
}

async function ensureSubdir(base, name) {
  const target = safeJoin(base, name);
  let info = null;
  try {
    info = await lstat(target);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  if (info) {
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error(`DIAGNOSTICS_UNSAFE_PATH: ${name} is not a private directory`);
  } else {
    await mkdir(target, { mode: 0o700 });
  }
  const real = await realpath(target);
  if (real !== target || !real.startsWith(base + sep)) throw new Error('DIAGNOSTICS_UNSAFE_PATH: subdirectory escapes the private session directory');
  return real;
}

async function makeUniqueDir(root, prefix) {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const id = `${prefix}-${randomBytes(6).toString('hex')}`;
    const dir = safeJoin(root, id);
    try {
      await mkdir(dir, { mode: 0o700 });
    } catch (error) {
      if (error?.code === 'EEXIST') continue;
      throw error;
    }
    const info = await lstat(dir);
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('DIAGNOSTICS_UNSAFE_PATH: allocated path is not a private directory');
    return { id, dir };
  }
  throw new Error('DIAGNOSTICS_ID_COLLISION: could not allocate a unique directory');
}

async function writePrivateFile(dir, name, data) {
  if (!SAFE_FILE_NAME.test(name)) throw new Error('DIAGNOSTICS_UNSAFE_PATH: invalid artifact name');
  const path = safeJoin(dir, name);
  await writeFile(path, data, { mode: 0o600, flag: 'wx' });
  return path;
}

function createCaller(call, signal, budget) {
  return async (action, params) => {
    checkAborted(signal);
    if (budget.calls >= budget.maxCalls) throw new Error(`DIAGNOSTICS_BUDGET: bridge call budget (${budget.maxCalls}) exceeded`);
    budget.calls += 1;
    const result = await call(action, params);
    checkAborted(signal);
    return result;
  };
}

function validateActionShape(input, typeKey, prefix = '') {
  const type = input[typeKey];
  const key = name => `${prefix}${name}`;
  if (input.count !== undefined && input.count !== 1) throw new Error(`INVALID_ARGUMENT: ${prefix}count: multi-click is not supported`);
  const forbidden = names => {
    for (const name of names) {
      if (input[name] !== undefined) throw new Error(`INVALID_ARGUMENT: ${prefix}${name} is not allowed for ${type}`);
    }
  };
  if (type === 'click') {
    if (input.ref === undefined && input.x === undefined && input.y === undefined) throw new Error('MISSING_ARGUMENT: ref or x and y');
    if (input.ref === undefined ? input.x === undefined || input.y === undefined : input.x !== undefined || input.y !== undefined) {
      throw new Error('INVALID_ARGUMENT: click requires ref or both x and y');
    }
    forbidden(['selector', 'text', 'value']);
  } else if (type === 'fill') {
    if (input.ref === undefined) throw new Error(`MISSING_ARGUMENT: ${key('ref')}`);
    if (!('text' in input)) throw new Error(`MISSING_ARGUMENT: ${key('text')}`);
    forbidden(['selector', 'x', 'y', 'value', 'mode', 'button', 'count']);
  } else if (type === 'select') {
    if (input.ref === undefined) throw new Error(`MISSING_ARGUMENT: ${key('ref')}`);
    if (!('value' in input)) throw new Error(`MISSING_ARGUMENT: ${key('value')}`);
    forbidden(['selector', 'x', 'y', 'text', 'mode', 'button', 'count']);
  } else if (type === 'hover') {
    forbidden(['text', 'value', 'mode', 'button', 'count']);
    const hasPoint = input.x !== undefined || input.y !== undefined;
    const hasTarget = input.ref !== undefined || input.selector !== undefined;
    if (hasPoint && hasTarget) throw new Error(`INVALID_ARGUMENT: ${prefix}hover takes ref/selector or x/y, not both`);
    if (hasPoint && (input.x === undefined || input.y === undefined)) throw new Error(`MISSING_ARGUMENT: ${key('x')} and ${key('y')} are both required`);
    if (hasTarget && input.ref !== undefined && input.selector !== undefined) throw new Error(`INVALID_ARGUMENT: ${prefix}hover takes only one of ref or selector`);
    if (!hasPoint && !hasTarget) throw new Error(`INVALID_ARGUMENT: ${prefix}hover requires ref, selector, or x and y`);
  } else {
    throw new Error(`INVALID_ARGUMENT: ${prefix}${typeKey}`);
  }
}

function validateDiagnosticsArgs(toolName, args) {
  // The common schema check stays in protocol.js so the extension and host
  // agree on types/unknown fields; only cross-field rules live here.
  const normalized = validateArgs(toolName, args);
  const short = toolName.slice(7);
  if (short === 'compare') {
    if (normalized.candidateId !== undefined && normalized.baselineId === undefined) {
      throw new Error('MISSING_ARGUMENT: baselineId is required with candidateId');
    }
    if (normalized.tabId === undefined && !(normalized.baselineId && normalized.candidateId)) {
      throw new Error('INVALID_ARGUMENT: compare requires tabId, or baselineId and candidateId');
    }
  }
  if (short === 'action_diff') validateActionShape(normalized, 'action');
  if (short === 'test_report' && normalized.action) validateActionShape(normalized.action, 'type', 'action.');
  return normalized;
}

function redactWarning(message) {
  return clipText(redactText(String(message ?? ''), 240), 240);
}

function finiteNumber(value, fallback = 0) {
  return Number.isFinite(value) ? value : fallback;
}

function sanitizeLayout(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('INVALID_BROWSER_RESPONSE: layout probe returned no object');
  const viewport = {
    width: Math.round(finiteNumber(raw.viewport?.width)),
    height: Math.round(finiteNumber(raw.viewport?.height)),
    dpr: finiteNumber(raw.viewport?.dpr, 1),
  };
  const documentSize = {
    width: Math.round(finiteNumber(raw.document?.width)),
    height: Math.round(finiteNumber(raw.document?.height)),
  };
  const scroll = {
    x: Math.round(finiteNumber(raw.scroll?.x)),
    y: Math.round(finiteNumber(raw.scroll?.y)),
  };
  const interactive = (Array.isArray(raw.interactive) ? raw.interactive : []).slice(0, 120).map(item => ({
    key: clipText(redactText(item?.key ?? '', 180), 180),
    tag: clipText(redactText(item?.tag ?? '', 40), 40),
    role: clipText(redactText(item?.role ?? '', 40), 40),
    name: clipText(redactText(item?.name ?? '', 120), 120),
    x: Math.round(finiteNumber(item?.x)),
    y: Math.round(finiteNumber(item?.y)),
    width: Math.max(0, Math.round(finiteNumber(item?.width))),
    height: Math.max(0, Math.round(finiteNumber(item?.height))),
    disabled: Boolean(item?.disabled),
    focused: Boolean(item?.focused),
  }));
  return {
    viewport,
    document: documentSize,
    scroll,
    overflowX: Boolean(raw.overflowX),
    focus: raw.focus === null || raw.focus === undefined ? null : clipText(redactText(raw.focus, 160), 160),
    interactive,
    interactiveTotal: Number.isFinite(raw.interactiveTotal) ? Math.max(0, Math.round(raw.interactiveTotal)) : interactive.length,
    truncated: Boolean(raw.truncated),
  };
}

function sanitizeAx(snapshot) {
  if (!snapshot || typeof snapshot !== 'object' || !Array.isArray(snapshot.elements)) {
    throw new Error('INVALID_BROWSER_RESPONSE: snapshot did not return AX elements');
  }
  const elements = snapshot.elements.slice(0, MAX_AX_ELEMENTS).map(element => {
    const clean = {
      role: clipText(redactText(element?.role ?? '', 80), 80),
      name: clipText(redactText(element?.name ?? '', 1000), 1000),
    };
    for (const flag of ['checked', 'disabled', 'expanded', 'selected', 'required', 'frame']) {
      if (typeof element?.[flag] === 'boolean') clean[flag] = element[flag];
    }
    return clean;
  });
  const truncated = Boolean(snapshot.truncated || snapshot.hasMore || snapshot.nextOffset !== undefined || snapshot.elements.length > MAX_AX_ELEMENTS || snapshot.elements.length >= MAX_AX_ELEMENTS);
  return { elements, truncated, json: JSON.stringify(elements, null, 2) };
}

function sanitizeNetwork(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.requests)) {
    throw new Error('INVALID_BROWSER_RESPONSE: network did not return requests');
  }
  const requests = raw.requests.slice(0, MAX_NETWORK_ITEMS).map(request => {
    const clean = {
      method: clipText(redactText(request?.method ?? '', 16), 16),
      url: redactUrl(request?.url ?? ''),
      status: Number.isFinite(request?.status) ? request.status : null,
      failed: request?.failed === true,
      type: clipText(redactText(request?.type ?? '', 40), 40),
    };
    if (request?.errorText) clean.errorText = clipText(redactText(request.errorText, 300), 300);
    if (Number.isFinite(request?.ttfbMs)) clean.ttfbMs = request.ttfbMs;
    if (Number.isFinite(request?.durationMs)) clean.durationMs = request.durationMs;
    return clean;
  });
  return {
    requests,
    total: Number.isFinite(raw.total) ? raw.total : requests.length,
    unavailable: false,
  };
}

function sanitizeConsole(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.entries)) {
    throw new Error('INVALID_BROWSER_RESPONSE: logs did not return entries');
  }
  const entries = raw.entries.slice(-MAX_CONSOLE_ITEMS).map(entry => {
    const clean = {
      seq: Number.isFinite(entry?.seq) ? entry.seq : 0,
      kind: clipText(redactText(entry?.kind ?? '', 40), 40),
      text: clipText(redactText(entry?.text ?? '', 1000), 1000),
    };
    if (entry?.level !== undefined) clean.level = clipText(redactText(entry.level, 40), 40);
    if (entry?.url) clean.url = redactUrl(entry.url);
    if (Number.isFinite(entry?.status)) clean.status = entry.status;
    if (entry?.resourceType) clean.resourceType = clipText(redactText(entry.resourceType, 40), 40);
    if (typeof entry?.canceled === 'boolean') clean.canceled = entry.canceled;
    return clean;
  });
  return {
    entries,
    nextSeq: Number.isFinite(raw.nextSeq) ? raw.nextSeq : 0,
    dropped: Number.isFinite(raw.dropped) ? raw.dropped : 0,
    unavailable: false,
  };
}

function sanitizeDoctor(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  return {
    ...(typeof raw.attached === 'boolean' ? { attached: raw.attached } : {}),
    ...(raw.visibility !== undefined ? { visibility: clipText(redactText(raw.visibility, 40), 40) } : {}),
    ...(raw.readyState !== undefined ? { readyState: clipText(redactText(raw.readyState, 40), 40) } : {}),
    ...(raw.dialog !== undefined ? { dialog: sanitizeJson(raw.dialog, { depth: 3, maxString: 300, maxItems: 20 }) } : {}),
    ...(raw.challenge !== undefined ? { challenge: sanitizeJson(raw.challenge, { depth: 3, maxString: 300, maxItems: 20 }) } : {}),
    ...(Number.isFinite(raw.pageErrors) ? { pageErrors: raw.pageErrors } : {}),
    ...(raw.network && typeof raw.network === 'object' ? { network: { inFlight: Math.max(0, Math.round(finiteNumber(raw.network.inFlight))), pending: Math.max(0, Math.round(finiteNumber(raw.network.pending))) } } : {}),
    ...(raw.emulation ? { emulation: sanitizeJson(raw.emulation, { depth: 2, maxString: 120, maxItems: 10 }) } : {}),
  };
}

function nullableJson(value, options) {
  const clean = sanitizeJson(value, options);
  if (clean === null || clean === undefined) return null;
  if (typeof clean === 'object' && !Array.isArray(clean) && Object.keys(clean).length === 0) return null;
  return clean;
}

async function optionalRead(ctx, operation, fallback, warnings, label) {
  try {
    return await operation();
  } catch (error) {
    if (isAbort(error, ctx.signal)) throw error;
    warnings.push(`${label}: ${redactWarning(error?.message ?? String(error))}`);
    return fallback;
  }
}

async function waitStable(ctx, tabId, settleMs) {
  const started = Date.now();
  const warnings = [];
  if (!settleMs) return { result: { waitedMs: 0, attempts: 0, stable: true, timedOut: false, networkIdle: null }, warnings };
  const deadline = started + settleMs;
  let networkIdle = null;
  if (settleMs >= 100) {
    try {
      await ctx.call('wait', { tabId, networkIdle: true, timeoutMs: Math.min(settleMs, 5000) });
      networkIdle = true;
    } catch (error) {
      if (isAbort(error, ctx.signal)) throw error;
      networkIdle = false;
      warnings.push(`stability: network idle wait did not finish (${redactWarning(error?.message ?? String(error))})`);
    }
  }
  let attempts = 0;
  let previous = null;
  let stable = false;
  let probeError = null;
  while (attempts < 16) {
    checkAborted(ctx.signal);
    let value;
    try {
      const probe = await ctx.call('evaluate', { tabId, expression: STABILITY_EXPRESSION });
      value = probe?.value;
    } catch (error) {
      if (isAbort(error, ctx.signal)) throw error;
      probeError = error;
      break;
    }
    attempts += 1;
    const signature = value && typeof value === 'object' ? JSON.stringify(value) : null;
    if (signature && signature === previous) {
      stable = true;
      break;
    }
    previous = signature;
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await sleep(Math.min(120, Math.max(10, remaining)), ctx.signal);
  }
  if (!stable && probeError) warnings.push(`stability: state probe failed (${redactWarning(probeError?.message ?? String(probeError))})`);
  else if (!stable) warnings.push('stability: page did not settle within settleMs; captured state may still be changing');
  return {
    result: { waitedMs: Date.now() - started, attempts, stable, timedOut: !stable, networkIdle },
    warnings,
  };
}

async function capturePage(ctx, { tabId, fullPage = false, settleMs = DEFAULT_SETTLE_MS, label = '' }) {
  const stability = await waitStable(ctx, tabId, settleMs);
  const warnings = [...stability.warnings];
  const layoutResult = await ctx.call('evaluate', { tabId, expression: LAYOUT_EXPRESSION });
  const layout = sanitizeLayout(layoutResult?.value);
  const shot = await ctx.call('screenshot', { tabId, format: 'png', ...(fullPage ? { fullPage: true } : {}) });
  if (!shot || typeof shot !== 'object') throw new Error('INVALID_BROWSER_RESPONSE: screenshot returned no result');
  const decoded = decodeScreenshot(shot.data);
  const png = decoded.bytes;
  const snapshot = await ctx.call('snapshot', { tabId, format: 'ax', maxElements: MAX_AX_ELEMENTS });
  const ax = sanitizeAx(snapshot);
  const domResult = await ctx.call('content', { tabId, format: 'html', maxChars: MAX_DOM_CHARS });
  if (!domResult || typeof domResult !== 'object' || typeof domResult.content !== 'string') {
    throw new Error('INVALID_BROWSER_RESPONSE: content did not return HTML');
  }
  const domText = sanitizeDom(domResult.content);
  const domTruncated = Boolean(domResult.truncated);
  const network = await optionalRead(ctx, async () => sanitizeNetwork(await ctx.call('network', { tabId, limit: MAX_NETWORK_ITEMS })), { requests: [], total: 0, unavailable: true }, warnings, 'network');
  const consoleData = await optionalRead(ctx, async () => sanitizeConsole(await ctx.call('logs', { tabId })), { entries: [], nextSeq: 0, dropped: 0, unavailable: true }, warnings, 'console');
  const doctorRaw = await optionalRead(ctx, () => ctx.call('doctor', { tabId }), null, warnings, 'doctor');
  const doctor = sanitizeDoctor(doctorRaw);
  const url = redactUrl(snapshot?.url ?? domResult?.url ?? doctor?.url ?? '');
  const title = clipText(sanitizeDom(snapshot?.title ?? domResult?.title ?? ''), 300);
  const dialog = nullableJson(snapshot?.dialog ?? doctor?.dialog ?? null, { depth: 3, maxString: 300, maxItems: 20 });
  const challenge = nullableJson(snapshot?.challenge ?? doctor?.challenge ?? null, { depth: 3, maxString: 300, maxItems: 20 });
  const screen = { width: decoded.width, height: decoded.height, bytes: png.length, sha256: decoded.hash };
  const dom = { chars: domText.length, truncated: domTruncated, sha256: sha256(Buffer.from(domText, 'utf8')) };
  const axInfo = { count: ax.elements.length, truncated: ax.truncated, sha256: sha256(Buffer.from(ax.json, 'utf8')) };
  const state = {
    version: 1,
    createdAt: new Date().toISOString(),
    label: clipText(redactText(label ?? '', 120), 120),
    fullPage: Boolean(fullPage),
    url,
    title,
    screen,
    dom,
    ax: axInfo,
    layout,
    network,
    console: consoleData,
    doctor,
    challenge,
    dialog,
    stableWait: stability.result,
    warnings,
  };
  return { state, png, domText, axElements: ax.elements, axJson: ax.json };
}

function summarizeState(state) {
  if (!state) return null;
  const requests = Array.isArray(state.network?.requests) ? state.network.requests : [];
  const entries = Array.isArray(state.console?.entries) ? state.console.entries : [];
  const failedRequests = requests.filter(isFailedRequest).slice(0, 10).map(request => ({
    method: request.method,
    url: request.url,
    status: request.status,
    type: request.type,
    ...(request.errorText ? { error: request.errorText } : {}),
  }));
  const consoleErrors = entries.filter(isConsoleError).slice(0, 10).map(entry => ({
    kind: entry.kind,
    level: entry.level ?? null,
    text: entry.text,
    ...(entry.url ? { url: entry.url } : {}),
  }));
  return {
    createdAt: state.createdAt,
    label: state.label,
    url: state.url,
    title: state.title,
    fullPage: state.fullPage,
    screen: state.screen,
    dom: { chars: state.dom.chars, truncated: state.dom.truncated },
    ax: { count: state.ax.count, truncated: state.ax.truncated },
    layout: {
      viewport: state.layout.viewport,
      document: state.layout.document,
      scroll: state.layout.scroll,
      overflowX: state.layout.overflowX,
      focus: state.layout.focus,
      interactiveCount: state.layout.interactiveTotal ?? state.layout.interactive.length,
      listedInteractive: state.layout.interactive.length,
      truncated: Boolean(state.layout.truncated),
    },
    network: {
      requests: requests.length,
      total: Number.isFinite(state.network.total) ? state.network.total : requests.length,
      failedCount: requests.filter(isFailedRequest).length,
      unavailable: state.network.unavailable === true,
    },
    console: {
      entries: entries.length,
      errors: entries.filter(isConsoleError).length,
      warnings: entries.filter(isConsoleWarning).length,
      unavailable: state.console.unavailable === true,
    },
    challenge: state.challenge ?? null,
    dialog: state.dialog ?? null,
    stableWait: state.stableWait ?? null,
    warnings: Array.isArray(state.warnings) ? state.warnings : [],
    failedRequests,
    consoleErrors,
  };
}

async function writeCheckpoint(ctx, page) {
  checkAborted(ctx.signal);
  const base = await ensureBase(ctx);
  const root = await ensureSubdir(base, 'checkpoints');
  const { id, dir } = await makeUniqueDir(root, 'ck');
  const state = { ...page.state, checkpointId: id };
  const stateText = JSON.stringify(state, null, 2);
  if (Buffer.byteLength(stateText, 'utf8') > MAX_SUMMARY_BYTES) throw new Error('DIAGNOSTICS_BUDGET: checkpoint state exceeds size budget');
  await writePrivateFile(dir, 'screen.png', page.png);
  await writePrivateFile(dir, 'dom.txt', page.domText);
  await writePrivateFile(dir, 'ax.json', page.axJson);
  await writePrivateFile(dir, 'state.json', stateText);
  return {
    id,
    dir,
    state,
    files: {
      screen: join(dir, 'screen.png'),
      dom: join(dir, 'dom.txt'),
      ax: join(dir, 'ax.json'),
      state: join(dir, 'state.json'),
    },
  };
}

async function readStoredFile(dir, name, id) {
  const path = safeJoin(dir, name);
  let info;
  try {
    info = await lstat(path);
  } catch (error) {
    if (error?.code === 'ENOENT') throw new Error(`DIAGNOSTICS_CHECKPOINT_INVALID: ${id} is missing ${name}`);
    throw error;
  }
  if (info.isSymbolicLink() || !info.isFile()) throw new Error(`DIAGNOSTICS_CHECKPOINT_INVALID: ${id} ${name} is not a regular file`);
  if (info.size > MAX_STORED_FILE_BYTES) throw new Error(`DIAGNOSTICS_CHECKPOINT_INVALID: ${id} ${name} exceeds size budget`);
  return readFile(path);
}

function validateStoredState(state, id) {
  const invalid = reason => new Error(`DIAGNOSTICS_CHECKPOINT_INVALID: ${id} (${reason})`);
  if (!state || typeof state !== 'object' || Array.isArray(state)) throw invalid('state is not an object');
  if (state.version !== 1) throw invalid('unsupported state version');
  if (state.checkpointId !== id) throw invalid('checkpointId mismatch');
  if (typeof state.url !== 'string' || typeof state.title !== 'string') throw invalid('missing url/title');
  for (const field of ['screen', 'dom', 'ax']) if (!state[field] || typeof state[field] !== 'object') throw invalid(`missing ${field}`);
  if (!Number.isSafeInteger(state.screen.width) || !Number.isSafeInteger(state.screen.height) || state.screen.width < 1 || state.screen.height < 1) throw invalid('invalid screenshot dimensions');
  if (typeof state.screen.sha256 !== 'string' || typeof state.dom.sha256 !== 'string' || typeof state.ax.sha256 !== 'string') throw invalid('missing hashes');
  if (!state.layout || typeof state.layout !== 'object' || !Array.isArray(state.layout.interactive)) throw invalid('missing layout');
  if (!state.network || typeof state.network !== 'object' || !Array.isArray(state.network.requests)) throw invalid('missing network');
  if (!state.console || typeof state.console !== 'object' || !Array.isArray(state.console.entries)) throw invalid('missing console');
  if (state.warnings !== undefined && !Array.isArray(state.warnings)) throw invalid('invalid warnings');
}

async function loadCheckpoint(ctx, id) {
  if (typeof id !== 'string' || !CHECKPOINT_ID.test(id)) throw new Error('DIAGNOSTICS_INVALID_CHECKPOINT_ID: expected ck- followed by 12 lowercase hex characters');
  const base = await existingBase(ctx);
  const root = safeJoin(base, 'checkpoints');
  let rootInfo;
  try {
    rootInfo = await lstat(root);
  } catch (error) {
    if (error?.code === 'ENOENT') throw new Error(`DIAGNOSTICS_CHECKPOINT_NOT_FOUND: ${id}`);
    throw error;
  }
  if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) throw new Error('DIAGNOSTICS_UNSAFE_PATH: checkpoints store is not a private directory');
  const dir = safeJoin(root, id);
  let info;
  try {
    info = await lstat(dir);
  } catch (error) {
    if (error?.code === 'ENOENT') throw new Error(`DIAGNOSTICS_CHECKPOINT_NOT_FOUND: ${id}`);
    throw error;
  }
  if (info.isSymbolicLink() || !info.isDirectory()) throw new Error(`DIAGNOSTICS_CHECKPOINT_INVALID: ${id} is not a directory`);
  const realDir = await realpath(dir);
  if (!realDir.startsWith(root + sep)) throw new Error('DIAGNOSTICS_UNSAFE_PATH: checkpoint escapes the private session directory');
  let state;
  try {
    state = JSON.parse((await readStoredFile(dir, 'state.json', id)).toString('utf8'));
  } catch (error) {
    if (error?.message?.startsWith('DIAGNOSTICS_CHECKPOINT_')) throw error;
    throw new Error(`DIAGNOSTICS_CHECKPOINT_INVALID: ${id} state.json is not valid JSON`);
  }
  validateStoredState(state, id);
  const png = await readStoredFile(dir, 'screen.png', id);
  let pngInfo;
  try {
    pngInfo = readPngInfo(png);
  } catch (error) {
    throw new Error(`DIAGNOSTICS_CHECKPOINT_INVALID: ${id} screen.png (${error?.message ?? 'invalid PNG'})`);
  }
  if (pngInfo.width !== state.screen.width || pngInfo.height !== state.screen.height) throw new Error(`DIAGNOSTICS_CHECKPOINT_INVALID: ${id} screenshot dimensions do not match state`);
  if (sha256(png) !== state.screen.sha256) throw new Error(`DIAGNOSTICS_CHECKPOINT_INVALID: ${id} screen.png hash mismatch`);
  const domBuffer = await readStoredFile(dir, 'dom.txt', id);
  if (sha256(domBuffer) !== state.dom.sha256) throw new Error(`DIAGNOSTICS_CHECKPOINT_INVALID: ${id} dom.txt hash mismatch`);
  const axBuffer = await readStoredFile(dir, 'ax.json', id);
  if (sha256(axBuffer) !== state.ax.sha256) throw new Error(`DIAGNOSTICS_CHECKPOINT_INVALID: ${id} ax.json hash mismatch`);
  let axElements;
  try {
    axElements = JSON.parse(axBuffer.toString('utf8'));
  } catch {
    throw new Error(`DIAGNOSTICS_CHECKPOINT_INVALID: ${id} ax.json is not valid JSON`);
  }
  if (!Array.isArray(axElements) || (Number.isFinite(state.ax.count) && axElements.length !== state.ax.count)) throw new Error(`DIAGNOSTICS_CHECKPOINT_INVALID: ${id} AX elements do not match state`);
  return {
    state: { ...state, checkpointId: id },
    png,
    domText: domBuffer.toString('utf8'),
    axElements,
    axJson: axBuffer.toString('utf8'),
    source: 'stored',
  };
}

async function runCheckpoint(ctx, normalized, started) {
  const page = await capturePage(ctx, {
    tabId: normalized.tabId,
    fullPage: normalized.fullPage === true,
    settleMs: normalized.settleMs ?? DEFAULT_SETTLE_MS,
    label: normalized.label ?? '',
  });
  const saved = await writeCheckpoint(ctx, page);
  return {
    status: 'ok',
    tool: 'chrome_checkpoint',
    checkpointId: saved.id,
    directory: saved.dir,
    files: saved.files,
    url: saved.state.url,
    title: saved.state.title,
    screen: saved.state.screen,
    dom: saved.state.dom,
    ax: saved.state.ax,
    layout: saved.state.layout,
    summary: summarizeState(saved.state),
    warnings: saved.state.warnings,
    elapsedMs: Date.now() - started,
    budget: { calls: ctx.calls, maxCalls: ctx.maxCalls },
  };
}

function differencesSummary(pixelStats, diffs) {
  if (!pixelStats || !diffs) return null;
  const pixelChanged = pixelStats.changedPixels > 0 || pixelStats.dimensionMismatch;
  const any = pixelChanged || diffs.dom.changed || diffs.ax.changed || diffs.url.changed || diffs.layout.changed || diffs.network.changed || diffs.console.changed;
  return {
    any,
    pixel: pixelChanged,
    dom: diffs.dom.changed,
    ax: diffs.ax.changed,
    url: diffs.url.changed,
    layout: diffs.layout.changed,
    network: diffs.network.changed,
    console: diffs.console.changed,
  };
}

async function computeDiffs(before, after, ignoreRegions, threshold, signal) {
  const pixelResult = await pixelDiffAsync({ before: before.png, after: after.png, ignoreRegions, threshold }, signal);
  return {
    pixelResult,
    diffs: {
      dom: diffDom(before.domText, after.domText),
      ax: diffAx(before.axElements, after.axElements),
      url: diffUrl(before.state, after.state),
      layout: diffLayout(before.state.layout, after.state.layout),
      network: diffNetwork(before.state.network, after.state.network),
      console: diffConsole(before.state.console, after.state.console),
    },
  };
}

async function writeRunOutcome(ctx, { outcome, pageArtifacts, images, started }) {
  outcome.elapsedMs = Date.now() - started;
  outcome.budget = { calls: ctx.calls, maxCalls: ctx.maxCalls };
  outcome.files = Object.fromEntries([...pageArtifacts.map(artifact => [artifact.key, artifact.name]), ['summary', 'summary.json'], ['report', 'report.html']]);
  const reportHtml = renderReport({
    ...outcome,
    images,
    evidence: [
      ...pageArtifacts.map(artifact => ({ file: artifact.name, label: artifact.label })),
      { file: 'summary.json', label: 'summary.json' },
      { file: 'report.html', label: 'report.html' },
    ],
  });
  const summaryText = JSON.stringify(outcome, null, 2);
  if (Buffer.byteLength(reportHtml, 'utf8') > MAX_REPORT_BYTES) throw new Error('DIAGNOSTICS_BUDGET: HTML report exceeds the 1 MiB budget');
  if (Buffer.byteLength(summaryText, 'utf8') > MAX_SUMMARY_BYTES) throw new Error('DIAGNOSTICS_BUDGET: summary.json exceeds the 1 MiB budget');
  checkAborted(ctx.signal);
  const base = await ensureBase(ctx);
  const root = await ensureSubdir(base, 'runs');
  const { dir } = await makeUniqueDir(root, 'run');
  const files = {};
  for (const artifact of pageArtifacts) files[artifact.key] = await writePrivateFile(dir, artifact.name, artifact.data);
  files.summary = await writePrivateFile(dir, 'summary.json', summaryText);
  files.report = await writePrivateFile(dir, 'report.html', reportHtml);
  return {
    ...outcome,
    directory: dir,
    reportPath: files.report,
    summaryPath: files.summary,
    files,
  };
}

async function finalizeOutcome(ctx, params) {
  const {
    tool, kind, mode, title, label = '', before = null, after = null, expect = null,
    threshold = DEFAULT_THRESHOLD, ignoreRegions = [], action = null, actionError = null,
    afterError = null, started,
  } = params;
  let pixelResult = null;
  let diffs = null;
  if (before && after) {
    const computed = await computeDiffs(before, after, ignoreRegions, threshold, ctx.signal);
    pixelResult = computed.pixelResult;
    diffs = computed.diffs;
  }
  let expectations = [];
  if (after) {
    expectations = evaluateExpectations(expect, {
      state: after.state,
      domText: after.domText,
      axElements: after.axElements,
      axDiff: diffs?.ax ?? null,
      pixel: pixelResult?.stats ?? null,
    });
  }
  const configured = Boolean(expect && typeof expect === 'object' && Object.keys(expect).length > 0);
  const actionFailed = Boolean(actionError) || Boolean(action && action.outcome !== 'completed');
  const captureFailed = !after;
  let passed;
  let verdict;
  let status;
  if (actionFailed || captureFailed) {
    passed = false;
    verdict = 'fail';
    status = 'failed';
  } else if (!configured) {
    // Observation without expectations is not evidence of a passing test.
    passed = null;
    verdict = 'not_evaluated';
    status = 'ok';
  } else {
    passed = expectations.length > 0 && expectations.every(item => item.passed);
    verdict = passed ? 'pass' : 'fail';
    status = passed ? 'ok' : 'failed';
  }
  const errors = {};
  if (actionError) errors.action = actionError;
  if (afterError) errors.after = afterError;
  const warnings = [];
  for (const page of [before, after]) {
    for (const warning of page?.state?.warnings ?? []) if (!warnings.includes(warning)) warnings.push(warning);
  }
  const pageArtifacts = [];
  const images = [];
  if (before && after) {
    pageArtifacts.push(
      { key: 'before', name: 'before.png', label: 'Before screenshot', data: before.png },
      { key: 'after', name: 'after.png', label: 'After screenshot', data: after.png },
      { key: 'diff', name: 'diff.png', label: 'Pixel diff', data: pixelResult.diffPng },
      { key: 'domBefore', name: 'dom-before.txt', label: 'Before DOM (sanitized)', data: before.domText },
      { key: 'domAfter', name: 'dom-after.txt', label: 'After DOM (sanitized)', data: after.domText },
      { key: 'axBefore', name: 'ax-before.json', label: 'Before AX (sanitized)', data: before.axJson },
      { key: 'axAfter', name: 'ax-after.json', label: 'After AX (sanitized)', data: after.axJson },
      { key: 'stateBefore', name: 'state-before.json', label: 'Before state', data: JSON.stringify(before.state, null, 2) },
      { key: 'stateAfter', name: 'state-after.json', label: 'After state', data: JSON.stringify(after.state, null, 2) },
    );
    images.push(
      { file: 'before.png', label: 'Before' },
      { file: 'after.png', label: 'After' },
      { file: 'diff.png', label: 'Pixel diff (red=changed, blue=ignored, gray=unchanged)' },
    );
  } else if (after) {
    pageArtifacts.push(
      { key: 'current', name: 'current.png', label: 'Current screenshot', data: after.png },
      { key: 'dom', name: 'dom.txt', label: 'DOM (sanitized)', data: after.domText },
      { key: 'ax', name: 'ax.json', label: 'AX (sanitized)', data: after.axJson },
      { key: 'state', name: 'state.json', label: 'Page state', data: JSON.stringify(after.state, null, 2) },
    );
    images.push({ file: 'current.png', label: 'Current page' });
  } else if (before) {
    pageArtifacts.push(
      { key: 'before', name: 'before.png', label: 'Before screenshot', data: before.png },
      { key: 'domBefore', name: 'dom-before.txt', label: 'Before DOM (sanitized)', data: before.domText },
      { key: 'axBefore', name: 'ax-before.json', label: 'Before AX (sanitized)', data: before.axJson },
      { key: 'stateBefore', name: 'state-before.json', label: 'Before state', data: JSON.stringify(before.state, null, 2) },
    );
    images.push({ file: 'before.png', label: 'Before' });
  }
  const differenceSummary = differencesSummary(pixelResult?.stats ?? null, diffs);
  const outcome = {
    tool,
    kind,
    mode,
    status,
    passed,
    verdict,
    evaluated: expectations.length > 0,
    expectationsConfigured: configured,
    createdAt: new Date().toISOString(),
    title: clipText(redactText(title, 200), 200),
    label: clipText(redactText(label, 120), 120),
    url: after?.state?.url ?? before?.state?.url ?? '',
    baseline: before ? summarizeState(before.state) : null,
    current: after ? summarizeState(after.state) : null,
    pixel: pixelResult ? pixelResult.stats : null,
    diffs,
    differences: differenceSummary,
    changed: differenceSummary ? differenceSummary.any : null,
    expectations,
    action,
    errors,
    warnings,
  };
  return writeRunOutcome(ctx, { outcome, pageArtifacts, images, started });
}

function serializeError(error, secretText = null) {
  let message = String(error?.message ?? error ?? 'unknown error');
  if (typeof secretText === 'string' && secretText.length > 0) message = message.split(secretText).join('[redacted]');
  const failure = error?.failure && typeof error.failure === 'object' ? error.failure : null;
  const codeMatch = /^([A-Z][A-Z0-9_]+)\b/.exec(message);
  const output = { message: clipText(redactText(message, 1000), 1000) };
  const code = codeMatch?.[1] ?? (typeof error?.code === 'string' ? error.code : failure?.code);
  if (typeof code === 'string' && code) output.code = clipText(redactText(code, 80), 80);
  if (failure) {
    if (typeof failure.actionSent === 'boolean' || failure.actionSent === null) output.actionSent = failure.actionSent;
    if (typeof failure.retry === 'string') output.retry = clipText(redactText(failure.retry, 80), 80);
    if (typeof failure.hint === 'string') output.hint = clipText(redactText(failure.hint, 300), 300);
  }
  return output;
}

function sanitizeActionResult(raw, type) {
  if (!raw || typeof raw !== 'object') return sanitizeJson(raw, { depth: 1, maxString: 200, maxItems: 5 });
  const allowed = ['completed', 'action', 'button', 'count', 'inputMode', 'dialog', 'openedTabId', 'chooserArmed', 'chooserMode', 'chooserFrameId', 'hovered', 'x', 'y', 'value', 'label', 'pressed', 'modifiers', 'command', 'note', 'frame'];
  const output = {};
  for (const key of allowed) {
    if (raw[key] === undefined) continue;
    if (key === 'text' || key === 'textValue') continue;
    if (key === 'value' && type === 'select') {
      output.value = clipText(redactText(String(raw.value), 200), 200);
    } else {
      output[key] = sanitizeJson(raw[key], { depth: 2, maxString: 300, maxItems: 10 });
    }
  }
  return output;
}

function actionCompleted(type, result) {
  if (!result || typeof result !== 'object') return false;
  if (type === 'hover') return result.hovered === true;
  if (type === 'select') return typeof result.value === 'string' || result.completed === true;
  return result.completed === true;
}

function buildActionPlan(source, typeKey, tabId) {
  const type = source[typeKey];
  const bridgeArgs = { tabId };
  const target = {};
  let secretText = null;
  let ref = null;
  if (type === 'click') {
    const location = source.ref === undefined ? { x: source.x, y: source.y } : { ref: source.ref };
    Object.assign(bridgeArgs, location, { count: 1 });
    Object.assign(target, location, { count: 1 });
    ref = source.ref ?? null;
    if (source.mode !== undefined) { bridgeArgs.mode = source.mode; target.mode = source.mode; }
    if (source.button !== undefined) { bridgeArgs.button = source.button; target.button = source.button; }
  } else if (type === 'fill') {
    bridgeArgs.ref = source.ref;
    bridgeArgs.text = source.text;
    target.ref = source.ref;
    target.textLength = source.text.length;
    ref = source.ref;
    secretText = source.text;
  } else if (type === 'hover') {
    if (source.ref !== undefined) {
      bridgeArgs.ref = source.ref;
      target.ref = source.ref;
      ref = source.ref;
    } else if (source.selector !== undefined) {
      bridgeArgs.selector = source.selector;
      target.selector = source.selector;
    } else {
      bridgeArgs.x = source.x;
      bridgeArgs.y = source.y;
      target.x = source.x;
      target.y = source.y;
    }
  } else if (type === 'select') {
    bridgeArgs.ref = source.ref;
    bridgeArgs.value = source.value;
    target.ref = source.ref;
    target.value = clipText(redactText(source.value, 120), 120);
    target.valueLength = source.value.length;
    ref = source.ref;
  } else {
    throw new Error(`INVALID_ARGUMENT: unsupported action ${type}`);
  }
  return { type, bridgeArgs, recordTarget: target, secretText, ref };
}

async function preflightRef(ctx, tabId, ref) {
  let snapshot;
  try {
    snapshot = await ctx.call('snapshot', { tabId, format: 'ax', maxElements: 2000 });
  } catch (error) {
    if (isAbort(error, ctx.signal)) throw error;
    return { ok: false, error: serializeError(error) };
  }
  const elements = Array.isArray(snapshot?.elements) ? snapshot.elements : [];
  if (!elements.some(element => element?.ref === ref)) {
    const truncated = Boolean(snapshot?.hasMore || snapshot?.truncated || snapshot?.nextOffset !== undefined);
    return {
      ok: false,
      error: {
        code: 'STALE_ELEMENT',
        message: `ref is not present in the refreshed AX snapshot${truncated ? ' (first 2000 elements)' : ''}; take a fresh snapshot before acting; no action was sent`,
        actionSent: false,
        retry: 'fresh-snapshot',
      },
    };
  }
  return { ok: true };
}

async function runActionReport(ctx, { normalized, source, typeKey, tool, kind, title, started }) {
  const plan = buildActionPlan(source, typeKey, normalized.tabId);
  const label = normalized.label ?? '';
  const mode = normalized.baselineId ? 'action_baseline' : 'action_live';
  let before;
  if (normalized.baselineId) before = await loadCheckpoint(ctx, normalized.baselineId);
  else {
    before = await capturePage(ctx, {
      tabId: normalized.tabId,
      fullPage: normalized.fullPage === true,
      settleMs: normalized.settleMs ?? DEFAULT_SETTLE_MS,
      label: 'before',
    });
  }
  checkAborted(ctx.signal);
  if (plan.ref) {
    const preflight = await preflightRef(ctx, normalized.tabId, plan.ref);
    if (!preflight.ok) {
      const actionRecord = { attempted: false, outcome: 'blocked', type: plan.type, target: plan.recordTarget };
      return finalizeOutcome(ctx, {
        tool, kind, mode, title, label, before, after: null, action: actionRecord, actionError: preflight.error,
        expect: normalized.expect ?? null, ignoreRegions: normalized.ignoreRegions ?? [], threshold: normalized.threshold ?? DEFAULT_THRESHOLD, started,
      });
    }
  }
  checkAborted(ctx.signal);
  // The write is dispatched exactly once. No branch below retries it, even when
  // the outcome is an error or an unknown timeout.
  let actionResult = null;
  let actionError = null;
  let actionOutcome = 'completed';
  try {
    actionResult = await ctx.call(plan.type, plan.bridgeArgs);
  } catch (error) {
    if (isAbort(error, ctx.signal)) throw error;
    actionError = serializeError(error, plan.secretText);
    actionOutcome = 'failed';
  }
  if (!actionError && !actionCompleted(plan.type, actionResult)) {
    actionError = { code: 'ACTION_OUTCOME_UNKNOWN', message: 'action did not confirm completion; inspect the page before any further action', actionSent: true, retry: 'inspect' };
    actionOutcome = 'unknown';
  }
  const actionRecord = {
    attempted: true,
    outcome: actionOutcome,
    type: plan.type,
    target: plan.recordTarget,
    ...(actionResult ? { result: sanitizeActionResult(actionResult, plan.type) } : {}),
    ...(actionError ? { error: actionError } : {}),
  };
  let after = null;
  let afterError = null;
  try {
    after = await capturePage(ctx, {
      tabId: normalized.tabId,
      fullPage: normalized.fullPage === true,
      settleMs: normalized.settleMs ?? DEFAULT_SETTLE_MS,
      label: 'after',
    });
  } catch (error) {
    if (isAbort(error, ctx.signal)) throw error;
    afterError = serializeError(error, plan.secretText);
  }
  return finalizeOutcome(ctx, {
    tool, kind, mode, title, label, before, after, action: actionRecord, actionError, afterError,
    expect: normalized.expect ?? null, ignoreRegions: normalized.ignoreRegions ?? [], threshold: normalized.threshold ?? DEFAULT_THRESHOLD, started,
  });
}

async function runCompare(ctx, normalized, started) {
  const label = normalized.label ?? '';
  const title = label ? `Compare: ${label}` : 'Chrome compare';
  if (normalized.baselineId && normalized.candidateId) {
    // Stored-to-stored comparison never touches the browser, even if tabId is also supplied.
    const before = await loadCheckpoint(ctx, normalized.baselineId);
    const after = await loadCheckpoint(ctx, normalized.candidateId);
    checkAborted(ctx.signal);
    return finalizeOutcome(ctx, {
      tool: 'chrome_compare', kind: 'compare', mode: 'stored', title, label, before, after,
      expect: normalized.expect ?? null, ignoreRegions: normalized.ignoreRegions ?? [], threshold: normalized.threshold ?? DEFAULT_THRESHOLD, started,
    });
  }
  if (normalized.baselineId) {
    const before = await loadCheckpoint(ctx, normalized.baselineId);
    const after = await capturePage(ctx, {
      tabId: normalized.tabId,
      fullPage: normalized.fullPage === true,
      settleMs: normalized.settleMs ?? DEFAULT_SETTLE_MS,
      label: label || 'candidate',
    });
    return finalizeOutcome(ctx, {
      tool: 'chrome_compare', kind: 'compare', mode: 'live_compare', title, label, before, after,
      expect: normalized.expect ?? null, ignoreRegions: normalized.ignoreRegions ?? [], threshold: normalized.threshold ?? DEFAULT_THRESHOLD, started,
    });
  }
  const after = await capturePage(ctx, {
    tabId: normalized.tabId,
    fullPage: normalized.fullPage === true,
    settleMs: normalized.settleMs ?? DEFAULT_SETTLE_MS,
    label: label || 'current',
  });
  return finalizeOutcome(ctx, {
    tool: 'chrome_compare', kind: 'compare', mode: 'single', title: label ? `Diagnosis: ${label}` : 'Current page diagnosis', label, after,
    expect: normalized.expect ?? null, started,
  });
}

async function runTestReport(ctx, normalized, started) {
  const name = normalized.name ?? '';
  const title = name ? `Test report: ${name}` : 'Chrome test report';
  if (normalized.action) {
    return runActionReport(ctx, {
      normalized, source: normalized.action, typeKey: 'type', tool: 'chrome_test_report', kind: 'test_report', title, started,
    });
  }
  if (normalized.baselineId) {
    const before = await loadCheckpoint(ctx, normalized.baselineId);
    const after = await capturePage(ctx, {
      tabId: normalized.tabId,
      fullPage: normalized.fullPage === true,
      settleMs: normalized.settleMs ?? DEFAULT_SETTLE_MS,
      label: name || 'current',
    });
    return finalizeOutcome(ctx, {
      tool: 'chrome_test_report', kind: 'test_report', mode: 'live_compare', title, label: name, before, after,
      expect: normalized.expect ?? null, ignoreRegions: normalized.ignoreRegions ?? [], threshold: normalized.threshold ?? DEFAULT_THRESHOLD, started,
    });
  }
  const after = await capturePage(ctx, {
    tabId: normalized.tabId,
    fullPage: normalized.fullPage === true,
    settleMs: normalized.settleMs ?? DEFAULT_SETTLE_MS,
    label: name || 'current',
  });
  return finalizeOutcome(ctx, {
    tool: 'chrome_test_report', kind: 'test_report', mode: 'single', title, label: name, after,
    expect: normalized.expect ?? null, started,
  });
}

/**
 * Run one frontend diagnostic tool against the host-provided private directory.
 * `call(action, args)` is the existing bridge.call result before host unpacking;
 * the caller wires owner/lease identity and an AbortSignal. The four tool names
 * may be passed with or without the `chrome_` prefix.
 */
export async function diagnostics(action, args, options = {}) {
  const requested = typeof action === 'string' ? action : '';
  const short = requested.startsWith('chrome_') ? requested.slice(7) : requested;
  if (!TOOL_SHORT_NAMES.has(short)) throw new Error(`UNKNOWN_ACTION: ${requested || String(action)}`);
  const toolName = `chrome_${short}`;
  const normalized = validateDiagnosticsArgs(toolName, args);
  const call = options?.call;
  if (typeof call !== 'function') throw new Error('DIAGNOSTICS_CALL_REQUIRED: options.call must be a function');
  const dir = normalizeDirOption(options?.dir);
  const signal = options?.signal ?? new AbortController().signal;
  checkAborted(signal);
  const ctx = { call: null, dir, realDir: null, signal, calls: 0, maxCalls: MAX_BRIDGE_CALLS };
  ctx.call = createCaller(call, signal, ctx);
  const started = Date.now();
  if (short === 'checkpoint') return runCheckpoint(ctx, normalized, started);
  if (short === 'compare') return runCompare(ctx, normalized, started);
  if (short === 'action_diff') {
    const label = normalized.label ?? '';
    const title = `Action diff: ${normalized.action}${label ? ` — ${label}` : ''}`;
    return runActionReport(ctx, {
      normalized, source: normalized, typeKey: 'action', tool: toolName, kind: 'action_diff', title, started,
    });
  }
  return runTestReport(ctx, normalized, started);
}
