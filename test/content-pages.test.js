import test from 'node:test';
import assert from 'node:assert/strict';
import { readContent, clearContent } from '../extension/content-pages.js';
import { validateArgs } from '../extension/protocol.js';

function fixture(t) {
  const attached = new Map();
  t.after(() => { for (const state of attached.values()) clearContent(state); });
  function read(body, args = {}, secret, tab = async () => ({})) {
    const raw = { tabId: 1, contentId: 'new', format: 'text', maxChars: 100, ...args };
    if (raw.contentId === undefined) delete raw.contentId;
    const input = validateArgs('chrome_content', raw);
    if (!attached.has(input.tabId)) attached.set(input.tabId, {});
    const cdp = async (_, { expression }) => ({ result: { value: new Function('document', `return ${expression}`)({ body }) } });
    if (secret) attached.get(input.tabId).secrets = [{ value: secret, expires: Date.now() + 60000 }];
    return readContent(attached, input, cdp, tab);
  }
  const next = row => readContent(attached, { tabId: 1, contentId: row.contentId, offset: row.nextOffset });
  return { attached, read, next };
}

test('content IDs expire, replacement retires the old ID and oversize text never returns a false end', async t => {
  const { read, next, attached } = fixture(t);
  const first = await read({ innerText: 'A'.repeat(101) });
  const second = await read({ innerText: 'B'.repeat(101) });
  await assert.rejects(next(first), /CONTENT_EXPIRED/);
  assert.equal((await next(second)).content, 'B');
  attached.get(1).contentPage.expires = Date.now();
  await assert.rejects(next(second), /CONTENT_EXPIRED/);
  await assert.rejects(read({ innerText: 'A'.repeat(1000001) }), /CONTENT_LIMIT/);
  assert.equal(attached.get(1).contentPage, undefined);
});

test('controller content capacity protects existing readers; navigation during metadata lookup never stores data', async t => {
  const { read, attached, next } = fixture(t);
  const body = { innerText: 'A'.repeat(1000000) };
  const first = await read(body);
  for (let tabId = 2; tabId <= 4; tabId++) await read(body, { tabId });
  await assert.rejects(read(body, { tabId: 5 }), /CONTENT_BUSY/);
  assert.equal((await next(first)).content.length, 100000);
  clearContent(attached.get(1));
  await assert.rejects(read(body, {}, null, async () => { attached.get(1).urlRevision = 1; return {}; }), /PAGE_CHANGED/);
  assert.equal(attached.get(1).contentPage, undefined);
  assert.ok((await read(body, { tabId: 5 })).contentId);
});

test('mask JSON before splitting even when a secret contains quotes or backslashes', async t => {
  const { read, next } = fixture(t);
  const secret = 'p"a\\ss';
  const body = { querySelectorAll: q => q.startsWith('p,') ? [{ tagName: 'P', innerText: 'X'.repeat(78) + secret + 'tail' }] : [] };
  const first = await read(body, { format: 'json' }, secret);
  assert.deepEqual(JSON.parse(first.content + (await next(first)).content), [{ tag: 'p', text: 'X'.repeat(78) + '••••tail' }]);
});

test('short HTML reads mask encoded secrets at the boundary without requiring the whole document', async t => {
  const { read } = fixture(t);
  const body = { outerHTML: 'A'.repeat(96) + 'test&amp;me' + 'B'.repeat(1000001) };
  const row = await read(body, { contentId: undefined, format: 'html' }, 'test&me');
  assert.equal(row.content, 'A'.repeat(96) + '••••');
  assert.equal(row.truncated, true);
});

test('short reads never pull a partial secret forward from the lookahead window', async t => {
  const { read } = fixture(t);
  const secret = 'private-value';
  const body = { innerText: secret.repeat(7) + 'x'.repeat(11) + secret + 'tail' };
  const row = await read(body, { contentId: undefined }, secret);
  assert.equal(row.content, '••••'.repeat(7) + 'x'.repeat(9));
  assert.equal(row.truncated, true);
});

test('complete JSON includes a matching root and masks normalized whitespace', async t => {
  const { read } = fixture(t);
  const body = { tagName: 'P', innerText: 'pass   word', querySelectorAll: () => [], matches: q => q.startsWith('p,') };
  const row = await read(body, { format: 'json' }, 'pass   word');
  assert.deepEqual(JSON.parse(row.content), [{ tag: 'p', text: '••••' }]);
});

test('Markdown PRE cap is explicit and complete mode retains the full code block', async t => {
  const { read } = fixture(t);
  const body = { nodeType: 1, tagName: 'PRE', innerText: 'x'.repeat(5000) + 'END' };
  const args = { format: 'markdown', maxChars: 10000 };
  const ordinary = await read(body, { ...args, contentId: undefined });
  assert.ok(ordinary.truncated && ordinary.charsExact === false);
  const all = await read(body, args);
  assert.equal(all.truncated, false);
  assert.ok(all.content.includes('END'));
});
