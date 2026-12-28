import test from 'node:test';
import assert from 'node:assert/strict';
import pngjs from 'pngjs';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, isAbsolute } from 'node:path';
import { diagnostics } from '../src/diagnostics.js';
import { validateArgs } from '../extension/protocol.js';
import { diagnosticsTools } from '../extension/diagnostics-tools.js';

const { PNG } = pngjs;
const SIGNAL = new AbortController().signal;

function makePng(width, height, fill = () => [0, 0, 0, 255]) {
  const png = new PNG({ width, height });
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a = 255] = fill(x, y);
      png.data.set([r, g, b, a], (y * width + x) * 4);
    }
  }
  return PNG.sync.write(png);
}

function layout(overrides = {}) {
  return {
    viewport: { width: 800, height: 600, dpr: 1 },
    document: { width: 800, height: 900 },
    scroll: { x: 0, y: 0 },
    overflowX: false,
    focus: null,
    interactive: [{ key: 'button:Save', tag: 'button', role: 'button', name: 'Save', x: 10, y: 20, width: 80, height: 30, disabled: false, focused: false }],
    interactiveTotal: 1,
    truncated: false,
    ...overrides,
  };
}

function makePage(overrides = {}) {
  return {
    png: overrides.png ?? makePng(4, 4, () => [0, 0, 0, 255]),
    html: overrides.html ?? '<html><body><div><span>Hello</span><button>Save</button></div></body></html>',
    ax: overrides.ax ?? [{ ref: 'r1', role: 'button', name: 'Save' }],
    layout: overrides.layout ?? layout(),
    url: overrides.url ?? 'https://example.test/form?token=urlsecret#frag',
    title: overrides.title ?? 'Form',
    requests: overrides.requests ?? [{ method: 'GET', url: 'https://example.test/form?x=1', status: 200, failed: false, type: 'Document' }],
    logs: overrides.logs ?? [{ seq: 1, kind: 'console', level: 'log', text: 'ready' }],
    doctor: overrides.doctor ?? { attached: true, visibility: 'visible', readyState: 'complete', dialog: null, challenge: null, pageErrors: 0, network: { inFlight: 0, pending: 0 } },
    challenge: overrides.challenge ?? null,
    dialog: overrides.dialog ?? null,
    truncated: overrides.truncated ?? false,
  };
}

function makeBridge({ page, hooks = {}, overrides = {} }) {
  const calls = [];
  let current = page;
  const call = async (action, args) => {
    calls.push({ action, args: structuredClone(args) });
    const context = { calls, setPage: value => { current = value; }, getPage: () => current };
    if (hooks[action]) await hooks[action](args, context);
    if (overrides[action]) return overrides[action](args, context);
    switch (action) {
      case 'wait':
        return { tabId: args.tabId, passed: true, waitedMs: 1 };
      case 'screenshot':
        return { tabId: args.tabId, data: current.png.toString('base64'), format: 'png' };
      case 'snapshot':
        return {
          tabId: args.tabId, url: current.url, title: current.title, dialog: current.dialog,
          challenge: current.challenge, elements: current.ax, ...(current.axTruncated ? { hasMore: true } : {}),
        };
      case 'content':
        return { tabId: args.tabId, url: current.url, title: current.title, format: 'html', content: current.html, chars: current.html.length, truncated: current.truncated };
      case 'network':
        return { tabId: args.tabId, requests: current.requests, total: current.requests.length };
      case 'logs':
        return { tabId: args.tabId, entries: current.logs, nextSeq: current.logs.length, dropped: 0, limit: 100 };
      case 'doctor':
        return { tabId: args.tabId, ...current.doctor };
      case 'evaluate':
        if (String(args.expression).includes('interactiveTotal')) return { value: current.layout, type: 'object' };
        return {
          value: { url: current.url, ready: 'complete', title: current.title, width: current.layout.document.width, height: current.layout.document.height, viewportWidth: 800, viewportHeight: 600, nodes: 5, textLength: 10, target: 'button:Save', rects: '10,20,80,30' },
          type: 'object',
        };
      case 'click':
        return { tabId: args.tabId, action: 'click', button: args.button ?? 'left', count: 1, completed: true };
      case 'fill':
        return { tabId: args.tabId, action: 'fill', completed: true };
      case 'select':
        return { tabId: args.tabId, value: args.value, label: `Option ${args.value}` };
      case 'hover':
        return { tabId: args.tabId, x: args.x ?? 15, y: args.y ?? 25, hovered: true };
      default:
        throw new Error(`UNEXPECTED_BRIDGE_ACTION: ${action}`);
    }
  };
  return { call, calls, getPage: () => current };
}

async function makeSession(t, prefix = 'dsh-diag-') {
  const root = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(root, { recursive: true, force: true }));
  return join(root, 'private-session');
}

async function readTreeText(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  let text = '';
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) text += await readTreeText(path);
    else if (entry.name !== 'screen.png' && entry.name !== 'before.png' && entry.name !== 'after.png' && entry.name !== 'diff.png' && entry.name !== 'current.png') text += await readFile(path, 'utf8');
  }
  return text;
}

test('diagnostics tools are native-shaped and reuse protocol.validateArgs', () => {
  assert.deepEqual(diagnosticsTools.map(tool => tool.name), ['chrome_checkpoint', 'chrome_compare', 'chrome_action_diff', 'chrome_test_report']);
  for (const tool of diagnosticsTools) {
    assert.equal(tool.parameters.type, 'object');
    assert.equal(tool.parameters.additionalProperties, false);
    assert.equal(typeof tool.description, 'string');
  }
  assert.equal(validateArgs('chrome_checkpoint', { tabId: 1 }).tabId, 1);
  assert.equal(validateArgs('chrome_action_diff', { tabId: 1, action: 'click', ref: 'r1', count: 1 }).count, 1);
  assert.throws(() => validateArgs('chrome_action_diff', { tabId: 1, action: 'click', ref: 'r1', count: 2 }), /INVALID_ARGUMENT: count out of range/);
  assert.throws(() => validateArgs('chrome_checkpoint', { tabId: 1, extra: true }), /INVALID_ARGUMENT: extra$/);
  assert.throws(() => validateArgs('chrome_compare', { tabId: 'nope' }), /INVALID_ARGUMENT: tabId/);
});

test('diagnostics rejects invalid cross-field arguments before touching the browser or filesystem', async t => {
  const dir = await makeSession(t);
  const bridge = makeBridge({ page: makePage() });
  const reject = async (action, args, pattern, options = { call: bridge.call, dir, signal: SIGNAL }) => {
    await assert.rejects(diagnostics(action, args, options), pattern);
  };
  await reject('action_diff', { tabId: 7, action: 'click', ref: 'r1', text: 'x' }, /INVALID_ARGUMENT: text is not allowed for click/);
  await reject('action_diff', { tabId: 7, action: 'fill', ref: 'r1' }, /MISSING_ARGUMENT: text/);
  await reject('action_diff', { tabId: 7, action: 'select', ref: 'r1' }, /MISSING_ARGUMENT: value/);
  await reject('action_diff', { tabId: 7, action: 'hover' }, /INVALID_ARGUMENT: hover requires/);
  await reject('action_diff', { tabId: 7, action: 'hover', ref: 'r1', selector: 'a' }, /INVALID_ARGUMENT: hover takes only one/);
  await reject('action_diff', { tabId: 7, action: 'hover', x: 1 }, /MISSING_ARGUMENT: x and y are both required/);
  await reject('test_report', { tabId: 7, action: { type: 'hover', y: 1 } }, /MISSING_ARGUMENT: action\.x and action\.y are both required/);
  await reject('action_diff', { tabId: 7, action: 'click', ref: 'r1', count: 2 }, /INVALID_ARGUMENT: count out of range/);
  await reject('compare', { tabId: 7, candidateId: 'ck-0123456789ab' }, /MISSING_ARGUMENT: baselineId/);
  await reject('compare', {}, /INVALID_ARGUMENT: compare requires/);
  await reject('test_report', { tabId: 7, action: { type: 'fill', ref: 'r1' } }, /MISSING_ARGUMENT: action.text/);
  await reject('test_report', { tabId: 7, action: { type: 'click', ref: 'r1', count: 2 } }, /INVALID_ARGUMENT: action.count/);
  await reject('unknown', {}, /UNKNOWN_ACTION/);
  await reject('checkpoint', { tabId: 7 }, /DIAGNOSTICS_CALL_REQUIRED/, { dir, signal: SIGNAL });
  await reject('checkpoint', { tabId: 7 }, /DIAGNOSTICS_INVALID_DIR/, { call: bridge.call, dir: 'relative/path', signal: SIGNAL });
  await reject('checkpoint', { tabId: 7 }, /DIAGNOSTICS_INVALID_DIR/, { call: bridge.call, dir: '/', signal: SIGNAL });
  assert.equal(bridge.calls.length, 0);
  await assert.rejects(stat(dir), { code: 'ENOENT' });
});

test('chrome_checkpoint saves sanitized artifacts with private permissions, hashes and stable wait diagnostics', async t => {
  const dir = await makeSession(t);
  const page = makePage({
    png: makePng(3, 3, () => [10, 20, 30, 255]),
    html: '<html><body onload="evil()"><script>alert(1)</script><div onclick="steal()">Hello <a href="https://example.test/next?token=domsecret#frag">Next</a></div></body></html>',
    ax: [{ ref: 'r1', role: 'button', name: 'Pay user@example.com' }, { ref: 'r2', role: 'link', name: 'Next' }],
    layout: layout({ focus: 'button:Pay user@example.com', interactive: [{ key: 'button:Pay user@example.com', tag: 'button', role: 'button', name: 'Pay user@example.com', x: 10, y: 20, width: 80, height: 30 }], interactiveTotal: 1 }),
    title: 'App <img src=x onerror=alert(1)>',
    requests: [{ method: 'POST', url: 'https://example.test/api?token=netsecret', status: 500, failed: false, type: 'XHR' }],
    logs: [{ seq: 1, kind: 'console', level: 'error', text: 'Boom at https://example.test/a?token=logsecret password=hunter2 email user@example.com' }],
    dialog: { message: 'Enter password=hunter2' },
    doctor: { attached: true, visibility: 'visible', readyState: 'complete', dialog: { message: 'Enter password=hunter2' }, challenge: null, pageErrors: 1, network: { inFlight: 0, pending: 0 } },
  });
  const bridge = makeBridge({ page, hooks: { wait: async () => { throw new Error('WAIT_TIMEOUT: 120ms (inFlight=1, urls=https://example.test/x?token=waitsecret)'); } } });
  const result = await diagnostics('checkpoint', { tabId: 7, label: 'home token=labelsecret', settleMs: 120 }, { call: bridge.call, dir, signal: SIGNAL });
  assert.equal(result.status, 'ok');
  assert.equal(result.tool, 'chrome_checkpoint');
  assert.match(result.checkpointId, /^ck-[a-f0-9]{12}$/);
  assert.equal(isAbsolute(result.directory), true);
  for (const file of Object.values(result.files)) {
    assert.equal(isAbsolute(file), true);
    const info = await stat(file);
    assert.ok(info.isFile());
    if (process.platform !== 'win32') assert.equal(info.mode & 0o777, 0o600);
  }
  const directory = await stat(result.directory);
  assert.ok(directory.isDirectory());
  if (process.platform !== 'win32') assert.equal(directory.mode & 0o777, 0o700);
  assert.deepEqual((await readdir(result.directory)).sort(), ['ax.json', 'dom.txt', 'screen.png', 'state.json']);
  assert.equal(bridge.calls[0].action, 'wait');
  assert.equal(bridge.calls[0].args.networkIdle, true);
  const state = JSON.parse(await readFile(result.files.state, 'utf8'));
  assert.equal(state.checkpointId, result.checkpointId);
  assert.equal(state.url, 'https://example.test/form');
  assert.equal(state.stableWait.stable, true);
  assert.equal(state.stableWait.networkIdle, false);
  assert.ok(state.warnings.some(warning => /network idle wait did not finish/.test(warning)));
  assert.equal(JSON.stringify(state).includes('urlsecret'), false);
  assert.equal(result.summary.network.failedCount, 1);
  assert.equal(result.summary.console.errors, 1);
  const ax = JSON.parse(await readFile(result.files.ax, 'utf8'));
  assert.equal(ax.length, 2);
  assert.equal(ax[0].ref, undefined);
  assert.equal(ax[0].name, 'Pay [email]');
  const allText = await readTreeText(dir);
  for (const secret of ['hunter2', 'urlsecret', 'domsecret', 'netsecret', 'logsecret', 'labelsecret', 'waitsecret', 'user@example.com', 'alert(1)', '<script', 'onload=', 'onclick=', 'data:']) {
    assert.equal(allText.includes(secret), false, `checkpoint leaked ${secret}`);
  }
  assert.match(allText, /\[redacted\]/);
  const resultText = JSON.stringify(result);
  assert.equal(resultText.includes('urlsecret'), false);
  assert.equal(resultText.includes('base64'), false);
});

test('chrome_compare compares saved checkpoints offline with pixel diff, structured diffs, expectations and safe report', async t => {
  const dir = await makeSession(t);
  const baselinePage = makePage({ png: makePng(4, 4, () => [0, 0, 0, 255]), logs: [{ seq: 1, kind: 'console', level: 'log', text: 'ready' }] });
  const candidatePage = makePage({
    png: makePng(4, 4, (x, y) => ((x === 1 && y === 1) || (x === 2 && y === 2) ? [255, 255, 255, 255] : [0, 0, 0, 255])),
    html: '<div><span>Hello</span><button>Submit</button><script>alert(1)</script></div>',
    ax: [{ ref: 'r9', role: 'button', name: 'Submit' }],
    layout: layout({ interactive: [{ key: 'button:Save', tag: 'button', role: 'button', name: 'Save', x: 14, y: 20, width: 80, height: 30 }] }),
    title: 'Form <script>alert(1)</script>',
    requests: [
      { method: 'GET', url: 'https://example.test/form?x=1', status: 200, failed: false, type: 'Document' },
      { method: 'POST', url: 'https://example.test/api?token=reqsecret', status: 500, failed: true, type: 'XHR', errorText: 'failed token=errsecret' },
    ],
    logs: [
      { seq: 1, kind: 'console', level: 'log', text: 'ready' },
      { seq: 2, kind: 'console', level: 'error', text: 'Boom password=hunter2' },
      { seq: 3, kind: 'exception', text: 'TypeError: broken at https://example.test/x?token=excsecret' },
    ],
    challenge: { type: 'captcha', signal: 'challenge-secret-token=abc' },
    doctor: { attached: true, visibility: 'visible', readyState: 'complete', dialog: { text: 'dialog token=dlgsecret' }, challenge: { type: 'captcha' }, pageErrors: 1, network: { inFlight: 0, pending: 0 } },
  });
  const baseline = await diagnostics('checkpoint', { tabId: 7, settleMs: 0 }, { call: makeBridge({ page: baselinePage }).call, dir, signal: SIGNAL });
  const candidate = await diagnostics('checkpoint', { tabId: 7, settleMs: 0 }, { call: makeBridge({ page: candidatePage }).call, dir, signal: SIGNAL });
  const offline = makeBridge({ page: makePage() });
  const options = { call: async () => { throw new Error('OFFLINE_COMPARE_MUST_NOT_CALL_BRIDGE'); }, dir, signal: SIGNAL };
  const ignoreRegions = [{ x: 2, y: 2, width: 1, height: 1 }];

  const passing = await diagnostics('compare', {
    baselineId: baseline.checkpointId, candidateId: candidate.checkpointId, tabId: 99, ignoreRegions, threshold: 8,
    expect: { urlContains: '/form', titleContains: 'Form', textContains: 'Hello', minInteractive: 1, maxPixelDiffRatio: 0.1, maxChangedElements: 2 },
  }, options);
  assert.equal(offline.calls.length, 0);
  assert.equal(passing.mode, 'stored');
  assert.equal(passing.status, 'ok');
  assert.equal(passing.passed, true);
  assert.equal(passing.verdict, 'pass');
  assert.equal(passing.evaluated, true);
  assert.equal(passing.pixel.changedPixels, 1);
  assert.equal(passing.pixel.ignoredPixels, 1);
  assert.equal(passing.pixel.changedRatio, 1 / 15);
  assert.equal(passing.diffs.dom.changed, true);
  assert.ok(passing.diffs.dom.added.some(line => line.includes('Submit')));
  assert.equal(passing.diffs.ax.addedCount, 1);
  assert.equal(passing.diffs.ax.removedCount, 1);
  assert.equal(passing.diffs.url.changed, true);
  assert.equal(passing.diffs.layout.interactive.movedCount, 1);
  assert.equal(passing.diffs.network.addedCount, 1);
  assert.equal(passing.diffs.network.newFailedCount, 1);
  assert.equal(passing.diffs.console.errors, 2);
  assert.equal(passing.diffs.console.newErrors, 2);
  assert.equal(passing.differences.any, true);
  assert.equal(passing.changed, true);
  for (const file of Object.values(passing.files)) assert.equal((await stat(file)).isFile(), true);
  assert.deepEqual((await readdir(passing.directory)).sort(), [
    'after.png', 'ax-after.json', 'ax-before.json', 'before.png', 'diff.png', 'dom-after.txt', 'dom-before.txt',
    'report.html', 'state-after.json', 'state-before.json', 'summary.json',
  ]);
  const diffImage = PNG.sync.read(await readFile(passing.files.diff));
  assert.deepEqual(Array.from(diffImage.data.subarray((1 * 4 + 1) * 4, (1 * 4 + 1) * 4 + 4)), [255, 0, 0, 255]);
  assert.deepEqual(Array.from(diffImage.data.subarray((2 * 4 + 2) * 4, (2 * 4 + 2) * 4 + 4)), [64, 128, 255, 255]);
  const report = await readFile(passing.files.report, 'utf8');
  assert.match(report, /Content-Security-Policy/);
  assert.match(report, />PASS</);
  assert.equal(report.includes('<script'), false);
  for (const secret of ['reqsecret', 'errsecret', 'hunter2', 'excsecret', 'challenge-secret', 'dlgsecret']) assert.equal(report.includes(secret), false);
  const summary = JSON.parse(await readFile(passing.files.summary, 'utf8'));
  assert.equal(summary.passed, true);
  assert.equal(summary.files.report, 'report.html');
  assert.equal(await readFile(passing.files.before).then(buffer => Buffer.compare(buffer, PNG.sync.write(PNG.sync.read(buffer)))), 0);

  const failing = await diagnostics('compare', {
    baselineId: baseline.checkpointId, candidateId: candidate.checkpointId, ignoreRegions,
    expect: { noFailedRequests: true, noConsoleErrors: true, noChallenge: true, maxPixelDiffRatio: 0.01 },
  }, options);
  assert.equal(failing.status, 'failed');
  assert.equal(failing.passed, false);
  assert.equal(failing.verdict, 'fail');
  assert.equal(failing.expectations.every(item => item.passed === false), true);
  assert.equal((await stat(failing.files.report)).isFile(), true);
  assert.match(await readFile(failing.files.report, 'utf8'), />FAIL</);

  const unjudged = await diagnostics('compare', { baselineId: baseline.checkpointId, candidateId: candidate.checkpointId, ignoreRegions }, options);
  assert.equal(unjudged.status, 'ok');
  assert.equal(unjudged.passed, null);
  assert.equal(unjudged.verdict, 'not_evaluated');
  assert.equal(unjudged.evaluated, false);
  assert.match(await readFile(unjudged.files.report, 'utf8'), /NOT EVALUATED/);
});

test('chrome_compare supports single-page diagnosis and live baseline comparison, with capture race retry forbidden', async t => {
  const dir = await makeSession(t);
  const page = makePage();
  const singleBridge = makeBridge({ page });
  const single = await diagnostics('compare', { tabId: 7, settleMs: 0, label: 'home' }, { call: singleBridge.call, dir, signal: SIGNAL });
  assert.equal(single.mode, 'single');
  assert.equal(single.status, 'ok');
  assert.equal(single.passed, null);
  assert.equal(single.verdict, 'not_evaluated');
  assert.equal(single.diffs, null);
  assert.equal(single.pixel, null);
  assert.equal(single.baseline, null);
  assert.equal(single.current.url, 'https://example.test/form');
  assert.equal(single.current.title, 'Form');
  assert.equal(single.current.failedRequests.length, 0);
  assert.deepEqual((await readdir(single.directory)).sort(), ['ax.json', 'current.png', 'dom.txt', 'report.html', 'state.json', 'summary.json']);
  assert.match(await readFile(single.files.report, 'utf8'), /NOT EVALUATED/);
  assert.equal(singleBridge.calls.filter(call => ['click', 'fill', 'hover', 'select'].includes(call.action)).length, 0);

  const singleFail = await diagnostics('compare', { tabId: 7, settleMs: 0, expect: { maxPixelDiffRatio: 0.5, textContains: 'Hello' } }, { call: makeBridge({ page }).call, dir, signal: SIGNAL });
  assert.equal(singleFail.status, 'failed');
  assert.equal(singleFail.passed, false);
  assert.equal(singleFail.expectations.find(item => item.name === 'maxPixelDiffRatio').passed, false);
  assert.match(singleFail.expectations.find(item => item.name === 'maxPixelDiffRatio').detail, /requires a baseline/);
  assert.equal((await stat(singleFail.files.report)).isFile(), true);

  const baseline = await diagnostics('checkpoint', { tabId: 7, settleMs: 0 }, { call: makeBridge({ page }).call, dir, signal: SIGNAL });
  const livePage = makePage({
    png: makePng(4, 4, (x, y) => (x === 1 && y === 1 ? [255, 255, 255, 255] : [0, 0, 0, 255])),
    requests: [{ method: 'GET', url: 'https://example.test/form?x=1', status: 200, failed: false, type: 'Document' }, { method: 'GET', url: 'https://example.test/missing?token=live', status: 404, failed: false, type: 'XHR' }],
    logs: [{ seq: 1, kind: 'console', level: 'log', text: 'ready' }, { seq: 2, kind: 'console', level: 'error', text: 'Missing password=livepass' }],
  });
  const liveBridge = makeBridge({ page: livePage });
  const live = await diagnostics('compare', { tabId: 7, baselineId: baseline.checkpointId, settleMs: 0, expect: { noFailedRequests: true, noConsoleErrors: true } }, { call: liveBridge.call, dir, signal: SIGNAL });
  assert.equal(live.mode, 'live_compare');
  assert.equal(live.status, 'failed');
  assert.equal(live.passed, false);
  assert.equal(live.diffs.network.newFailedCount, 1);
  assert.equal(live.diffs.console.newErrors, 1);
  assert.equal(live.current.network.failedCount, 1);
  assert.ok(liveBridge.calls.some(call => call.action === 'screenshot'));
  assert.equal((await stat(live.files.report)).isFile(), true);
  assert.equal(liveBridge.calls.some(call => ['click', 'fill', 'hover', 'select'].includes(call.action)), false);
});

test('chrome_action_diff dispatches click exactly once, blocks stale refs, and distinguishes pass from not_evaluated', async t => {
  const dir = await makeSession(t);
  const beforePage = makePage({ png: makePng(4, 4, () => [0, 0, 0, 255]) });
  const afterPage = makePage({
    png: makePng(4, 4, (x, y) => (x === 1 && y === 1 ? [255, 255, 255, 255] : [0, 0, 0, 255])),
    html: '<div><span>Success</span><button>Save</button></div>',
    url: 'https://example.test/done?token=aftersecret#frag',
    title: 'Done',
  });
  let changed = false;
  const bridge = makeBridge({ page: beforePage, hooks: { click: async (args, ctx) => { if (!changed) { changed = true; ctx.setPage(afterPage); } } } });
  const result = await diagnostics('action_diff', { tabId: 7, action: 'click', ref: 'r1', button: 'right', settleMs: 0, expect: { urlContains: '/done', textContains: 'Success', maxPixelDiffRatio: 0.1 } }, { call: bridge.call, dir, signal: SIGNAL });
  assert.equal(bridge.calls.filter(call => call.action === 'click').length, 1);
  const clickCall = bridge.calls.find(call => call.action === 'click');
  assert.deepEqual(clickCall.args, { tabId: 7, ref: 'r1', count: 1, button: 'right' });
  assert.equal(bridge.calls.filter(call => call.action === 'snapshot').length, 3); // before capture, preflight, after capture
  assert.equal(result.status, 'ok');
  assert.equal(result.passed, true);
  assert.equal(result.verdict, 'pass');
  assert.equal(result.tool, 'chrome_action_diff');
  assert.equal(result.kind, 'action_diff');
  assert.equal(result.mode, 'action_live');
  assert.equal(result.action.attempted, true);
  assert.equal(result.action.outcome, 'completed');
  assert.equal(result.action.result.completed, true);
  assert.equal(result.pixel.changedPixels, 1);
  assert.equal(result.diffs.url.changed, true);
  assert.equal(result.diffs.dom.changed, true);
  assert.equal(result.differences.any, true);
  assert.match(await readFile(result.files.report, 'utf8'), />PASS</);

  const unjudged = await diagnostics('action_diff', { tabId: 7, action: 'click', ref: 'r1', settleMs: 0 }, { call: makeBridge({ page: beforePage }).call, dir, signal: SIGNAL });
  assert.equal(unjudged.status, 'ok');
  assert.equal(unjudged.passed, null);
  assert.equal(unjudged.verdict, 'not_evaluated');
  assert.match(await readFile(unjudged.files.report, 'utf8'), /NOT EVALUATED/);

  const stalePage = makePage({ ax: [{ ref: 'r-other', role: 'button', name: 'Delete' }] });
  const staleBridge = makeBridge({ page: stalePage });
  const stale = await diagnostics('action_diff', { tabId: 7, action: 'click', ref: 'r1', settleMs: 0, expect: { urlContains: '/done' } }, { call: staleBridge.call, dir, signal: SIGNAL });
  assert.equal(staleBridge.calls.some(call => ['click', 'fill', 'hover', 'select'].includes(call.action)), false);
  assert.equal(stale.status, 'failed');
  assert.equal(stale.passed, false);
  assert.equal(stale.verdict, 'fail');
  assert.equal(stale.action.attempted, false);
  assert.equal(stale.action.outcome, 'blocked');
  assert.equal(stale.errors.action.code, 'STALE_ELEMENT');
  assert.equal(stale.errors.action.actionSent, false);
  assert.equal(stale.current, null);
  assert.equal('after' in stale.files, false);
  assert.deepEqual((await readdir(stale.directory)).sort(), ['ax-before.json', 'before.png', 'dom-before.txt', 'report.html', 'state-before.json', 'summary.json']);
  const staleReport = await readFile(stale.files.report, 'utf8');
  assert.equal(staleReport.includes('<script'), false);
  assert.match(staleReport, /STALE_ELEMENT/);
});

test('chrome_action_diff fill text is sent once but never persisted, and errors/unknown outcomes are not retried', async t => {
  const dir = await makeSession(t);
  const typed = 'S3cr3t-typed-value!';
  const beforePage = makePage();
  const afterPage = makePage({ html: '<div><span>Welcome back</span><button>Save</button></div>', url: 'https://example.test/done', title: 'Done' });
  const okBridge = makeBridge({ page: beforePage, hooks: { fill: async (args, ctx) => { assert.equal(args.text, typed); ctx.setPage(afterPage); } } });
  const ok = await diagnostics('action_diff', { tabId: 7, action: 'fill', ref: 'r1', text: typed, settleMs: 0, expect: { urlContains: '/done', textContains: 'Welcome back' } }, { call: okBridge.call, dir, signal: SIGNAL });
  assert.equal(okBridge.calls.filter(call => call.action === 'fill').length, 1);
  assert.equal(okBridge.calls.find(call => call.action === 'fill').args.text, typed);
  assert.equal(ok.action.outcome, 'completed');
  assert.equal(ok.action.type, 'fill');
  assert.equal(ok.action.target.textLength, typed.length);
  assert.equal(JSON.stringify(ok).includes(typed), false);
  assert.equal((await readTreeText(dir)).includes(typed), false);
  const okReport = await readFile(ok.files.report, 'utf8');
  assert.match(okReport, /textLength/);
  assert.equal(okReport.includes(typed), false);

  const failure = Object.assign(new Error(`BROWSER_TIMEOUT: fill did not echo ${typed} before timeout`), { failure: { code: 'BROWSER_TIMEOUT', actionSent: true, retry: 'inspect', hint: 'Check the field before another action; input may have reached it.' } });
  const failBridge = makeBridge({ page: beforePage, hooks: { fill: async () => { throw failure; } } });
  const failed = await diagnostics('action_diff', { tabId: 7, action: 'fill', ref: 'r1', text: typed, settleMs: 0, expect: { urlContains: '/done' } }, { call: failBridge.call, dir, signal: SIGNAL });
  assert.equal(failBridge.calls.filter(call => call.action === 'fill').length, 1);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.passed, false);
  assert.equal(failed.verdict, 'fail');
  assert.equal(failed.action.outcome, 'failed');
  assert.equal(failed.errors.action.code, 'BROWSER_TIMEOUT');
  assert.equal(failed.errors.action.actionSent, true);
  assert.equal(failed.errors.action.retry, 'inspect');
  assert.equal(JSON.stringify(failed).includes(typed), false);
  assert.equal(JSON.stringify(failed.errors).includes(typed), false);
  const failedText = await readTreeText(dir);
  assert.equal(failedText.includes(typed), false);
  assert.match(failedText, /\[redacted\]/);
  assert.equal((await stat(failed.files.report)).isFile(), true);
  assert.equal((await stat(failed.files.after)).isFile(), true);

  let screenshots = 0;
  const captureFailBridge = makeBridge({
    page: beforePage,
    hooks: { click: async () => { throw new Error('BROWSER_TIMEOUT: click outcome unknown'); } },
    overrides: { screenshot: () => { screenshots += 1; if (screenshots > 1) throw new Error('BROWSER_TIMEOUT: screenshot after action failed'); return { tabId: 7, data: beforePage.png.toString('base64'), format: 'png' }; } },
  });
  const captureFailed = await diagnostics('action_diff', { tabId: 7, action: 'click', ref: 'r1', settleMs: 0 }, { call: captureFailBridge.call, dir, signal: SIGNAL });
  assert.equal(captureFailBridge.calls.filter(call => call.action === 'click').length, 1);
  assert.equal(captureFailed.status, 'failed');
  assert.equal(captureFailed.passed, false);
  assert.equal(captureFailed.current, null);
  assert.equal(captureFailed.errors.action.code, 'BROWSER_TIMEOUT');
  assert.match(captureFailed.errors.after.message, /screenshot after action failed/);
  assert.equal('after' in captureFailed.files, false);
  assert.equal((await stat(captureFailed.files.before)).isFile(), true);
  assert.equal((await stat(captureFailed.files.report)).isFile(), true);
});

test('chrome_action_diff supports select/hover, baseline-as-before mode and reports unknown completion as failure', async t => {
  const dir = await makeSession(t);
  const baseline = await diagnostics('checkpoint', { tabId: 7, settleMs: 0 }, { call: makeBridge({ page: makePage() }).call, dir, signal: SIGNAL });
  const afterPage = makePage({ png: makePng(4, 4, (x, y) => (x === 0 && y === 0 ? [200, 200, 200, 255] : [0, 0, 0, 255])), url: 'https://example.test/form?step=2', title: 'Step 2' });
  const selectBridge = makeBridge({ page: afterPage });
  const selected = await diagnostics('action_diff', { tabId: 7, action: 'select', ref: 'r1', value: 'paid', baselineId: baseline.checkpointId, settleMs: 0 }, { call: selectBridge.call, dir, signal: SIGNAL });
  assert.equal(selected.mode, 'action_baseline');
  assert.equal(selected.status, 'ok');
  assert.equal(selected.passed, null);
  assert.equal(selected.verdict, 'not_evaluated');
  assert.equal(selectBridge.calls[0].action, 'snapshot'); // preflight before any write
  assert.equal(selectBridge.calls[1].action, 'select');
  assert.deepEqual(selectBridge.calls[1].args, { tabId: 7, ref: 'r1', value: 'paid' });
  assert.equal(selectBridge.calls.filter(call => call.action === 'select').length, 1);
  assert.equal(selectBridge.calls.filter(call => call.action === 'screenshot').length, 1); // only after capture
  assert.equal(selected.action.result.value, 'paid');
  assert.equal(selected.action.result.label, 'Option paid');
  assert.equal(selected.differences.url, true);
  assert.equal(selected.differences.pixel, true);

  const hoverBridge = makeBridge({ page: makePage() });
  const hovered = await diagnostics('action_diff', { tabId: 7, action: 'hover', selector: 'button.save', settleMs: 0 }, { call: hoverBridge.call, dir, signal: SIGNAL });
  assert.equal(hoverBridge.calls.filter(call => call.action === 'hover').length, 1);
  assert.equal(hoverBridge.calls.find(call => call.action === 'hover').args.selector, 'button.save');
  assert.equal(hoverBridge.calls.filter(call => call.action === 'snapshot').length, 2); // capture only; no ref preflight
  assert.equal(hovered.action.result.hovered, true);
  assert.equal(hovered.passed, null);

  const unknownBridge = makeBridge({ page: makePage(), overrides: { click: () => ({ tabId: 7, action: 'click', completed: false }) } });
  const unknown = await diagnostics('action_diff', { tabId: 7, action: 'click', ref: 'r1', settleMs: 0 }, { call: unknownBridge.call, dir, signal: SIGNAL });
  assert.equal(unknownBridge.calls.filter(call => call.action === 'click').length, 1);
  assert.equal(unknown.status, 'failed');
  assert.equal(unknown.passed, false);
  assert.equal(unknown.action.outcome, 'unknown');
  assert.equal(unknown.errors.action.code, 'ACTION_OUTCOME_UNKNOWN');
  assert.equal((await stat(unknown.files.report)).isFile(), true);
});

test('chrome_test_report supports named action runs and current-page checks with escaped reports', async t => {
  const dir = await makeSession(t);
  const typed = 'test-report-secret-input';
  const beforePage = makePage();
  const afterPage = makePage({
    png: makePng(4, 4, (x, y) => (x === 2 && y === 1 ? [255, 255, 255, 255] : [0, 0, 0, 255])),
    html: '<div><span>Welcome back</span><button>Save</button></div>',
    url: 'https://example.test/done?token=reporturlsecret', title: 'Done <img src=x onerror=alert(9)>',
  });
  const bridge = makeBridge({ page: beforePage, hooks: { fill: async (_args, ctx) => { ctx.setPage(afterPage); } } });
  const injectionName = 'checkout <script>alert(1)</script> token=namesecret';
  const result = await diagnostics('test_report', {
    tabId: 7, name: injectionName, action: { type: 'fill', ref: 'r1', text: typed }, settleMs: 0,
    expect: { urlContains: '/done', titleContains: 'Done', textContains: 'Welcome back', maxPixelDiffRatio: 0.1, noChallenge: true },
  }, { call: bridge.call, dir, signal: SIGNAL });
  assert.equal(bridge.calls.filter(call => call.action === 'fill').length, 1);
  assert.equal(result.tool, 'chrome_test_report');
  assert.equal(result.kind, 'test_report');
  assert.equal(result.status, 'ok');
  assert.equal(result.passed, true);
  assert.equal(result.verdict, 'pass');
  const report = await readFile(result.files.report, 'utf8');
  assert.equal(report.includes('<script'), false);
  assert.equal(report.includes('<img src=x'), false);
  assert.ok(report.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.match(report, />PASS</);
  for (const secret of [typed, 'reporturlsecret', 'namesecret', 'token=']) assert.equal(report.includes(secret), false, `report leaked ${secret}`);
  assert.equal(JSON.stringify(result).includes(typed), false);
  assert.equal((await readTreeText(dir)).includes(typed), false);

  const singleBridge = makeBridge({ page: makePage() });
  const single = await diagnostics('test_report', { tabId: 7, name: 'homepage smoke', settleMs: 0, expect: { titleContains: 'Form', noFailedRequests: true, noConsoleErrors: true } }, { call: singleBridge.call, dir, signal: SIGNAL });
  assert.equal(single.mode, 'single');
  assert.equal(single.status, 'ok');
  assert.equal(single.passed, true);
  assert.equal(single.verdict, 'pass');
  assert.deepEqual((await readdir(single.directory)).sort(), ['ax.json', 'current.png', 'dom.txt', 'report.html', 'state.json', 'summary.json']);
  assert.match(await readFile(single.files.report, 'utf8'), />PASS</);

  const noExpect = await diagnostics('test_report', { tabId: 7, settleMs: 0 }, { call: makeBridge({ page: makePage() }).call, dir, signal: SIGNAL });
  assert.equal(noExpect.status, 'ok');
  assert.equal(noExpect.passed, null);
  assert.equal(noExpect.verdict, 'not_evaluated');
  assert.match(await readFile(noExpect.files.report, 'utf8'), /NOT EVALUATED/);

  const failedSingle = await diagnostics('test_report', { tabId: 7, settleMs: 0, expect: { noConsoleErrors: true } }, { call: makeBridge({ page: makePage({ logs: [{ seq: 1, kind: 'exception', text: 'boom password=singlesecret' }] }) }).call, dir, signal: SIGNAL });
  assert.equal(failedSingle.status, 'failed');
  assert.equal(failedSingle.passed, false);
  assert.equal(failedSingle.expectations[0].passed, false);
  assert.match(await readFile(failedSingle.files.report, 'utf8'), />FAIL</);
  assert.equal((await readFile(failedSingle.files.report, 'utf8')).includes('singlesecret'), false);
});

test('checkpoint loading rejects traversal, missing/tampered artifacts and symlinks', async t => {
  const dir = await makeSession(t);
  const bridge = makeBridge({ page: makePage() });
  const base = await diagnostics('checkpoint', { tabId: 7, settleMs: 0 }, { call: bridge.call, dir, signal: SIGNAL });
  const offlineOptions = { call: async () => { throw new Error('MUST_NOT_CALL'); }, dir, signal: SIGNAL };
  await assert.rejects(diagnostics('compare', { baselineId: '../escape', candidateId: base.checkpointId }, offlineOptions), /DIAGNOSTICS_INVALID_CHECKPOINT_ID/);
  await assert.rejects(diagnostics('compare', { baselineId: base.checkpointId, candidateId: 'ck-000000000000' }, offlineOptions), /DIAGNOSTICS_CHECKPOINT_NOT_FOUND/);
  const other = await diagnostics('checkpoint', { tabId: 7, settleMs: 0 }, { call: bridge.call, dir, signal: SIGNAL });

  await writeFile(join(base.directory, 'screen.png'), makePng(4, 4, () => [10, 10, 10, 255]));
  await assert.rejects(diagnostics('compare', { baselineId: base.checkpointId, candidateId: other.checkpointId }, offlineOptions), /hash mismatch/);

  // Tamper dom.txt in the other checkpoint and replace ax.json with a symlink.
  await writeFile(join(other.directory, 'dom.txt'), 'tampered DOM');
  await assert.rejects(diagnostics('compare', { baselineId: other.checkpointId, candidateId: other.checkpointId }, offlineOptions), /dom\.txt hash mismatch|screen\.png hash mismatch/);
  const fresh = await diagnostics('checkpoint', { tabId: 7, settleMs: 0 }, { call: bridge.call, dir, signal: SIGNAL });
  await unlink(join(fresh.directory, 'ax.json'));
  await symlink(join(fresh.directory, 'state.json'), join(fresh.directory, 'ax.json'));
  await assert.rejects(diagnostics('compare', { baselineId: base.checkpointId, candidateId: fresh.checkpointId }, offlineOptions), /DIAGNOSTICS_CHECKPOINT_INVALID|hash mismatch/);

  const noSession = await makeSession(t, 'dsh-diag-missing-');
  await assert.rejects(diagnostics('compare', { baselineId: base.checkpointId, candidateId: other.checkpointId }, { ...offlineOptions, dir: noSession }), /DIAGNOSTICS_CHECKPOINT_NOT_FOUND/);
});

test('cancellation stops before bridge calls, validates signal during a write without retry, and leaves no run artifacts', async t => {
  const dir = await makeSession(t);
  const reason = new Error('operator canceled diagnostic');
  const pre = new AbortController();
  pre.abort(reason);
  const bridge = makeBridge({ page: makePage() });
  await assert.rejects(diagnostics('checkpoint', { tabId: 7, settleMs: 0 }, { call: bridge.call, dir, signal: pre.signal }), error => error === reason);
  assert.equal(bridge.calls.length, 0);
  await assert.rejects(stat(dir), { code: 'ENOENT' });

  const during = new AbortController();
  const typed = 'cancel-me-secret';
  const writeBridge = makeBridge({ page: makePage(), hooks: { fill: async () => { during.abort(reason); } } });
  await assert.rejects(diagnostics('action_diff', { tabId: 7, action: 'fill', ref: 'r1', text: typed, settleMs: 0 }, { call: writeBridge.call, dir, signal: during.signal }), error => error === reason);
  assert.equal(writeBridge.calls.filter(call => call.action === 'fill').length, 1);
  assert.equal(writeBridge.calls.filter(call => call.action === 'screenshot').length, 1); // Before the action only.
  assert.equal(writeBridge.calls.at(-1).action, 'fill');
  await assert.rejects(stat(join(dir, 'runs')), { code: 'ENOENT' });
  await assert.rejects(stat(join(dir, 'checkpoints')), { code: 'ENOENT' });
});

test('checkpoint id is required to be private-session absolute and rejects a symlinked store', async t => {
  const dir = await makeSession(t);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const outside = await mkdtemp(join(tmpdir(), 'dsh-diag-outside-'));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await symlink(outside, join(dir, 'checkpoints'));
  const result = diagnostics('checkpoint', { tabId: 7, settleMs: 0 }, { call: makeBridge({ page: makePage() }).call, dir, signal: SIGNAL });
  await assert.rejects(result, /DIAGNOSTICS_UNSAFE_PATH/);
  assert.deepEqual(await readdir(outside), []);
});

test('action diff and test report accept coordinates without an AX ref', async t => {
  const dir = await makeSession(t);
  for (const [name, action] of [['action_diff', { action: 'click', x: 0, y: 5 }], ['test_report', { action: { type: 'click', x: 0, y: 5 } }]]) {
    const bridge = makeBridge({ page: makePage() });
    await diagnostics(name, { tabId: 7, ...action, settleMs: 0 }, { call: bridge.call, dir, signal: SIGNAL });
    assert.deepEqual(bridge.calls.filter(c => c.action === 'click').map(c => c.args), [{ tabId: 7, x: 0, y: 5, count: 1 }]);
  }
});
