import test from 'node:test';
import assert from 'node:assert/strict';
import {
  redactUrl, redactText, sanitizeDom, sanitizeJson, diffAx, diffDom, diffLayout, diffNetwork,
  diffConsole, evaluateExpectations, renderReport, extractDomText,
} from '../src/diagnostics-report.js';

test('redactUrl strips credentials, query strings and fragments; non-http schemes are neutralized', () => {
  assert.equal(redactUrl('https://user:pass@example.com/a/b?token=secret&x=1#frag'), 'https://example.com/a/b');
  assert.equal(redactUrl('http://example.com'), 'http://example.com/');
  assert.equal(redactUrl('/relative/path?session=abc#hash'), '/relative/path');
  assert.equal(redactUrl('//user:pass@cdn.example.com/x?y=1'), '//cdn.example.com/x');
  assert.equal(redactUrl('javascript:alert(1)'), '[redacted-url]');
  assert.equal(redactUrl('data:text/html,<script>alert(1)</script>'), '[redacted-url]');
  assert.equal(redactUrl(''), '');
});

test('redactText removes common secret shapes and URLs without crashing on free text', () => {
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const jwt = [encode({ alg: 'HS256' }), encode({ sub: 'fixture' }), Buffer.from('not-a-signature').toString('base64url')].join('.');
  const raw = [
    'password=hunter2', 'token: tok_secret_123', 'Authorization: Bearer sekret123',
    '"apiKey":"abcd1234"', 'Cookie: sid=verysecret; theme=dark | more=hidden\n',
    'https://example.test/app?token=urlsecret#frag', 'user@example.com', jwt,
    '?access_token=querysecret&x=1', 'safe words stay',
  ].join(' | ');
  const clean = redactText(raw, 4000);
  for (const secret of ['hunter2', 'tok_secret_123', 'sekret123', 'abcd1234', 'verysecret', 'theme=dark', 'more=hidden', 'urlsecret', 'frag', 'user@example.com', jwt, 'querysecret']) {
    assert.equal(clean.includes(secret), false, `secret leaked: ${secret}`);
  }
  assert.match(clean, /\[redacted\]/);
  assert.match(clean, /\[email\]/);
  assert.match(clean, /\[redacted-jwt\]/);
  assert.match(clean, /safe words stay/);
  assert.equal(redactText('challenge-secret-token=abc'), '[redacted]');
  assert.equal(redactText('?token=one,two;three&x=1'), '?[redacted]&x=1');
  assert.equal(redactText('?token="two words"'), '?[redacted]');
  assert.equal(redactText('a\u0000b\nc', 10), 'a b c');
});

test('sanitizeDom removes active blocks/handlers and strips attribute URLs', () => {
  const raw = '<html><head><script>alert(1)</script><style>body{color:red}</style><link rel="x" href="https://e.test/a?token=1"></head>'
    + '<body onload="evil()"><div onclick="steal()" data-id="1">Hello &amp; welcome</div>'
    + '<a href="https://example.test/next?token=abc#frag">Next</a><img src="javascript:evil()" alt="pic">'
    + '<iframe src="https://evil.test/">bad</iframe><form action="/submit?session=xyz"><button>Go</button></form></body></html>';
  const clean = sanitizeDom(raw);
  for (const forbidden of ['<script', 'alert(1)', '<style', 'body{color', 'onload=', 'onclick=', 'javascript:', 'evil.test', 'token=abc', 'session=xyz', '<link', '<iframe']) {
    assert.equal(clean.includes(forbidden), false, `sanitized DOM contains ${forbidden}`);
  }
  assert.match(clean, /Hello &amp; welcome/);
  assert.match(clean, /href="https:\/\/example\.test\/next"/);
  assert.match(clean, /action="\/submit"/);
  assert.match(clean, /<button>Go<\/button>/);
  const unclosed = sanitizeDom('<div>ok<script>const secret = "leak"');
  assert.equal(unclosed.includes('leak'), false);
  assert.equal(unclosed.includes('<script'), false);
  assert.match(unclosed, /<div>ok/);
});

test('DOM redaction keeps preformatted changes but not form values or truncated secrets', () => {
  const before = sanitizeDom('<pre>one\ntwo\tthree</pre>');
  assert.equal(before, '<pre>one\ntwo\tthree</pre>');
  assert.equal(diffDom(before, sanitizeDom('<pre>one two three</pre>')).changed, true);
  assert.equal(sanitizeDom('Cookie: private\n<div>visible</div>'), '[redacted]\n<div>visible</div>');
  for (const field of ['<input type="password" value="synthetic-one">',
    '<INPUT title="a > b" VALUE=synthetic-two type="hidden">',
    "<input name='csrf_token' value='synthetic-three'>", '<input value="synthetic-four',
    '<input data-test=" value=sample" value="synthetic-five > six">',
    '<textarea>synthetic-six\nmore</textarea>', '<textarea>synthetic-seven']) {
    const clean = sanitizeDom(field);
    assert.doesNotMatch(clean, /synthetic/);
    assert.match(clean, /\[redacted\]/);
  }
  assert.match(sanitizeDom('<input id="x" value="old"><b>visible</b>'), /id="x".+<b>visible<\/b>/);
});

test('sanitizeJson redacts sensitive fields, limits depth/items, and skips prototype keys', () => {
  const value = JSON.parse('{"password":"pw1","nested":{"token":"tok1","text":"Bearer abcdef12345","keep":"ok"},"__proto__":{"polluted":true},"list":[1,2,3,4]}');
  const clean = sanitizeJson(value, { depth: 3, maxString: 100, maxItems: 2 });
  assert.equal(clean.password, '[redacted]');
  assert.equal(clean.nested.token, '[redacted]');
  assert.equal(clean.nested.text, 'Bearer [redacted]');
  assert.equal(clean.nested.keep, 'ok');
  assert.deepEqual(clean.list, [1, 2]);
  assert.equal(Object.prototype.hasOwnProperty.call(clean, '__proto__'), false);
  assert.equal({}.polluted, undefined);
  assert.deepEqual(sanitizeJson({ a: { b: { c: 1 } } }, { depth: 1 }), { a: '[truncated]' });
});

test('extractDomText returns normalized visible text for assertions', () => {
  const text = extractDomText('<div>Hello&nbsp;<b>world</b></div><p>A &amp; B</p>');
  assert.equal(text, 'Hello world A & B');
});

test('diffAx is a multiset diff and reports removed and added entries', () => {
  const before = [
    { role: 'button', name: 'Save', disabled: false },
    { role: 'button', name: 'Save', disabled: false },
    { role: 'link', name: 'Home' },
  ];
  const after = [
    { role: 'button', name: 'Save', disabled: false },
    { role: 'button', name: 'Save', disabled: true },
    { role: 'textbox', name: 'Email' },
  ];
  const diff = diffAx(before, after);
  assert.equal(diff.changed, true);
  assert.equal(diff.addedCount, 2);
  assert.equal(diff.removedCount, 2);
  assert.deepEqual(diff.added[0], { role: 'button', name: 'Save', flags: ['disabled'] });
  assert.deepEqual(diff.removed[0], { role: 'button', name: 'Save' });
  assert.equal(diff.truncated, false);
  assert.equal(diffAx(before, before).changed, false);
});

test('diffDom reports added and removed lines and is unchanged for identical DOM', () => {
  const same = '<div><span>a</span></div>';
  assert.equal(diffDom(same, same).changed, false);
  const diff = diffDom('<div><span>a</span></div>', '<div><span>b</span></div>');
  assert.equal(diff.changed, true);
  assert.deepEqual(diff.removed, ['<span>a</span>']);
  assert.deepEqual(diff.added, ['<span>b</span>']);
});

test('diffLayout detects rect movement of at least 2px and added/removed interactive items', () => {
  const base = {
    viewport: { width: 800, height: 600, dpr: 1 },
    document: { width: 800, height: 900 },
    scroll: { x: 0, y: 0 },
    overflowX: false,
    focus: null,
    interactive: [
      { key: 'button:Save', tag: 'button', role: 'button', name: 'Save', x: 10, y: 20, width: 80, height: 30 },
      { key: 'link:Help', tag: 'a', role: 'link', name: 'Help', x: 100, y: 20, width: 40, height: 20 },
    ],
  };
  const moved = diffLayout(base, { ...base, interactive: [
    { ...base.interactive[0], x: 12, y: 20 },
    { ...base.interactive[1], width: 45, height: 20 },
  ] });
  assert.equal(moved.changed, true);
  assert.equal(moved.interactive.movedCount, 2);
  assert.equal(moved.interactive.removedCount, 0);
  assert.equal(moved.interactive.addedCount, 0);
  assert.deepEqual(moved.interactive.moved[0].delta, { x: 2, y: 0, width: 0, height: 0 });
  const tiny = diffLayout(base, { ...base, interactive: [{ ...base.interactive[0], x: 11 }, base.interactive[1]] });
  assert.equal(tiny.changed, false);
  const structural = diffLayout(base, { ...base, overflowX: true, focus: 'button:Save', interactive: [
    { key: 'button:Cancel', tag: 'button', role: 'button', name: 'Cancel', x: 10, y: 60, width: 80, height: 30 },
  ] });
  assert.equal(structural.changed, true);
  assert.equal(structural.overflowChanged, true);
  assert.equal(structural.focusChanged, true);
  assert.equal(structural.interactive.addedCount, 1);
  assert.equal(structural.interactive.removedCount, 2);
});

test('diffNetwork and diffConsole flag new failures and errors', () => {
  const beforeNet = { requests: [{ method: 'GET', url: 'https://e.test/', status: 200, failed: false, type: 'Document' }] };
  const afterNet = { requests: [
    { method: 'GET', url: 'https://e.test/', status: 200, failed: false, type: 'Document' },
    { method: 'POST', url: 'https://e.test/api?token=x', status: 500, failed: false, type: 'XHR' },
  ] };
  const net = diffNetwork(beforeNet, afterNet);
  assert.equal(net.changed, true);
  assert.equal(net.addedCount, 1);
  assert.equal(net.failedCount, 1);
  assert.equal(net.newFailedCount, 1);
  assert.equal(net.added[0].url, 'https://e.test/api');
  const beforeLogs = { entries: [{ kind: 'console', level: 'log', text: 'ready' }] };
  const afterLogs = { entries: [
    { kind: 'console', level: 'log', text: 'ready' },
    { kind: 'console', level: 'error', text: 'boom password=secret' },
    { kind: 'exception', text: 'TypeError: x' },
    { kind: 'console', level: 'warning', text: 'careful' },
  ] };
  const logs = diffConsole(beforeLogs, afterLogs);
  assert.equal(logs.changed, true);
  assert.equal(logs.errors, 2);
  assert.equal(logs.newErrors, 2);
  assert.equal(logs.warnings, 1);
  assert.equal(logs.added.length, 3);
  const serialized = JSON.stringify(logs);
  assert.equal(serialized.includes('secret'), false);
  assert.match(serialized, /\[redacted\]/);
});

test('evaluateExpectations reports assertion failures, redacts expected text, and requires a baseline for diff metrics', () => {
  const state = {
    url: 'https://example.test/ok',
    title: 'Welcome',
    challenge: null,
    layout: { interactiveTotal: 3, interactive: [{}, {}, {}] },
    network: { requests: [{ method: 'GET', url: 'https://example.test/x', status: 200 }] },
    console: { entries: [{ kind: 'console', level: 'log', text: 'fine' }] },
  };
  const passing = evaluateExpectations({
    urlContains: '/ok', titleContains: 'Wel', textContains: 'Hello world',
    noConsoleErrors: true, noFailedRequests: true, noChallenge: true, minInteractive: 2,
  }, { state, domText: '<div>Hello <b>world</b></div>', axElements: [{ role: 'button', name: 'Hi' }] });
  assert.ok(passing.length >= 7);
  assert.equal(passing.every(item => item.passed), true);
  const failing = evaluateExpectations({
    urlContains: '/missing', noConsoleErrors: true, noFailedRequests: true, noChallenge: true,
    maxChangedElements: 0, maxPixelDiffRatio: 0.01, textContains: 'token=secret',
  }, { state: { ...state, console: { entries: [{ kind: 'exception', text: 'boom' }] }, network: { requests: [{ method: 'GET', url: 'https://x.test', status: 503 }] }, challenge: { type: 'captcha' } }, domText: '<p>nothing</p>', axElements: [] });
  const byName = Object.fromEntries(failing.map(item => [item.name, item]));
  assert.equal(byName.urlContains.passed, false);
  assert.equal(byName.noConsoleErrors.passed, false);
  assert.equal(byName.noFailedRequests.passed, false);
  assert.equal(byName.noChallenge.passed, false);
  assert.equal(byName.maxChangedElements.passed, false);
  assert.match(byName.maxChangedElements.detail, /requires a baseline/);
  assert.equal(byName.maxPixelDiffRatio.passed, false);
  assert.match(byName.maxPixelDiffRatio.detail, /requires a baseline/);
  assert.equal(byName.textContains.passed, false);
  assert.equal(JSON.stringify(failing).includes('token=secret'), false);
  const unavailable = evaluateExpectations({ noConsoleErrors: true, noFailedRequests: true }, { state: { ...state, console: { entries: [], unavailable: true }, network: { requests: [], unavailable: true } }, domText: '', axElements: [] });
  assert.equal(unavailable.every(item => item.passed === false), true);
  assert.match(unavailable[0].detail, /unavailable/);
});

test('renderReport escapes page-controlled content, has a no-script CSP, and labels un-evaluated runs', () => {
  const injection = '<script>alert(1)</script><img src=x onerror=alert(2)>';
  const model = {
    title: `Report ${injection}`, tool: 'chrome_test_report', kind: 'test_report', mode: 'single',
    passed: null, verdict: 'not_evaluated', status: 'ok', createdAt: '2026-01-01T00:00:00.000Z', elapsedMs: 5,
    url: 'https://example.test/a', current: { url: 'https://example.test/a', title: injection, label: injection },
    baseline: null, pixel: null,
    expectations: [{ name: 'urlContains', passed: false, expected: injection, actual: injection, detail: injection }],
    action: { attempted: true, outcome: 'completed', type: 'fill', target: { ref: injection, textLength: 3 } },
    errors: { action: { message: injection } }, warnings: [injection],
    diffs: { url: { before: injection, after: injection }, dom: { added: [injection] }, ax: { added: [] }, layout: { moved: [] }, network: { added: [] }, console: { added: [] } },
    differences: { any: true }, budget: { calls: 2, maxCalls: 64 },
    images: [{ file: 'current.png', label: injection }, { file: '../../etc/passwd', label: 'bad' }],
    evidence: [{ file: 'current.png', label: 'Current' }, { file: 'x" onclick="bad', label: 'bad' }],
  };
  const html = renderReport(model);
  assert.equal(html.includes('<script'), false);
  assert.equal(html.includes('<img src=x'), false);
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(html.includes("Content-Security-Policy\" content=\"default-src 'none'; img-src 'self' file:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"));
  assert.ok(html.includes('NOT EVALUATED'));
  assert.ok(html.includes('not a pass/fail verdict'));
  assert.equal(html.includes('>PASS<'), false);
  const imageSources = [...html.matchAll(/<img src="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(imageSources, ['current.png']);
  assert.equal(html.includes('../../etc/passwd'), false);
  assert.equal(html.includes('onclick="bad'), false);
  const passHtml = renderReport({ ...model, title: 'Clean', passed: true, verdict: 'pass', status: 'ok', expectations: [], images: [] });
  assert.ok(passHtml.includes('>PASS<'));
  const failHtml = renderReport({ ...model, title: 'Clean', passed: false, verdict: 'fail', status: 'failed', expectations: [], images: [] });
  assert.ok(failHtml.includes('>FAIL<'));
});
