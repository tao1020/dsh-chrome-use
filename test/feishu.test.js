import test from 'node:test';
import assert from 'node:assert/strict';
import {
  feishuPageEntry, parseFeishuPageUrl, pageFeishuRead,
  createFeishuSnapshot, clearFeishu, feishuFingerprint,
} from '../extension/feishu.js';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

function splitSelector(selector) {
  const parts = [];
  let current = '';
  let quote = '';
  let bracket = 0;
  for (const ch of selector.trim()) {
    if (quote) { current += ch; if (ch === quote) quote = ''; continue; }
    if (ch === '"' || ch === "'") { quote = ch; current += ch; continue; }
    if (ch === '[') bracket++;
    if (ch === ']') bracket--;
    if (/\s/.test(ch) && !bracket) {
      if (current) parts.push(current);
      current = '';
    } else current += ch;
  }
  if (current) parts.push(current);
  return parts;
}

function parseSimple(selector) {
  let rest = selector;
  const tag = /^[A-Za-z][\w-]*/.exec(rest)?.[0] ?? '';
  if (tag) rest = rest.slice(tag.length);
  const tests = [];
  while (rest) {
    let match;
    if ((match = /^\.([\w-]+)/.exec(rest))) {
      tests.push(node => String(node.getAttribute('class') || '').split(/\s+/).includes(match[1]));
      rest = rest.slice(match[0].length);
    } else if ((match = /^#([\w-]+)/.exec(rest))) {
      tests.push(node => node.getAttribute('id') === match[1]);
      rest = rest.slice(match[0].length);
    } else if ((match = /^\[([\w-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]+)))?\]/.exec(rest))) {
      const value = match[2] ?? match[3] ?? match[4];
      tests.push(node => node.hasAttribute(match[1]) && (value === undefined || node.getAttribute(match[1]) === value));
      rest = rest.slice(match[0].length);
    } else throw new Error(`fixture selector unsupported: ${selector} (${rest})`);
  }
  return { tag: tag.toUpperCase(), tests };
}

function matchesSimple(node, simple) {
  if (!node || node.nodeType !== 1) return false;
  if (simple.tag && node.tagName !== simple.tag) return false;
  return simple.tests.every(test => test(node));
}

function matchesSelector(node, selector) {
  return selector.split(',').some(option => {
    const parts = splitSelector(option);
    if (!parts.length || !matchesSimple(node, parseSimple(parts[parts.length - 1]))) return false;
    let ancestor = node.parentElement;
    for (let i = parts.length - 2; i >= 0; i--) {
      while (ancestor && !matchesSimple(ancestor, parseSimple(parts[i]))) ancestor = ancestor.parentElement;
      if (!ancestor) return false;
      ancestor = ancestor.parentElement;
    }
    return true;
  });
}

class NodeFixture {
  constructor(document, type, value, attrs = {}) {
    this.ownerDocument = document;
    this.nodeType = type;
    this.parentElement = null;
    this.isConnected = true;
    if (type === 3) {
      this.nodeValue = value;
      this.childNodes = [];
      return;
    }
    this.tagName = String(value).toUpperCase();
    this._attrs = new Map(Object.entries(attrs).map(([key, val]) => [key, String(val)]));
    this.childNodes = [];
    this.hidden = this._attrs.has('hidden');
    this._style = {};
  }
  get className() { return this._attrs.get('class') ?? ''; }
  get currentSrc() { return this._attrs.get('src') ?? ''; }
  get src() { return this._attrs.get('src') ?? ''; }
  get children() { return this.childNodes.filter(node => node.nodeType === 1); }
  get parentNode() { return this.parentElement; }
  get textContent() {
    if (this.nodeType === 3) return this.nodeValue;
    return this.childNodes.map(child => child.textContent).join('');
  }
  get innerText() {
    if (this.nodeType === 3) return this.nodeValue;
    if (this.hidden || this._style.display === 'none') return '';
    const tag = this.tagName;
    let out = '';
    for (const child of this.childNodes) {
      if (child.nodeType === 1 && child.tagName === 'BR') { out += '\n'; continue; }
      out += child.innerText;
    }
    if (['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'TR', 'PRE', 'BLOCKQUOTE'].includes(tag)) return out ? `${out}\n` : '';
    if (tag === 'TD' || tag === 'TH') return `${out} `;
    return out;
  }
  getAttribute(name) { return this._attrs.has(name) ? this._attrs.get(name) : null; }
  hasAttribute(name) { return this._attrs.has(name); }
  setAttribute(name, value) { this._attrs.set(name, String(value)); }
  append(...children) {
    for (const child of children) {
      child.parentElement = this;
      this.childNodes.push(child);
    }
    return this;
  }
  replaceChildren(...children) {
    for (const child of this.childNodes) child.parentElement = null;
    this.childNodes = [];
    this.append(...children);
  }
  descendants() {
    const out = [];
    const walk = node => {
      for (const child of node.childNodes) {
        if (child.nodeType !== 1) continue;
        out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  matches(selector) { return matchesSelector(this, selector); }
  querySelectorAll(selector) { return this.descendants().filter(node => matchesSelector(node, selector)); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
}

function element(document, tag, attrs = {}, ...children) {
  const node = new NodeFixture(document, 1, tag, attrs);
  for (const child of children) node.append(typeof child === 'string' ? new NodeFixture(document, 3, child) : child);
  return node;
}

function documentFixture(url, blocks, { title = '合成文档', text = '', virtual = null } = {}) {
  const document = { title };
  document.defaultView = { getComputedStyle: node => ({ display: 'block', visibility: 'visible', opacity: '1', ...(node._style ?? {}) }) };
  document.body = element(document, 'body');
  const editor = element(document, 'div', { class: 'docx-editor' });
  const render = element(document, 'div', { class: 'render-unit-wrapper' });
  editor.append(render);
  document.body.append(editor);
  if (text) document.body.append(element(document, 'div', { class: 'notice' }, text));
  document.documentElement = document.body;
  document.scrollingElement = document.body;
  document.querySelectorAll = selector => document.body.querySelectorAll(selector);
  document.querySelector = selector => document.body.querySelector(selector);
  document.location = new URL(url);
  if (virtual) {
    const scroller = element(document, 'div', { class: 'docx-scroll' });
    scroller._style.overflowY = 'auto';
    document.body.replaceChildren(scroller);
    scroller.append(editor);
    let top = virtual.initialScroll ?? 0;
    let rendered = [];
    const draw = value => {
      const total = virtual.blocks.length;
      const view = virtual.viewportRows ?? 6;
      const start = Math.max(0, Math.min(total - view, Math.floor(value / virtual.rowHeight)));
      rendered = virtual.blocks.slice(start, start + view);
      render.replaceChildren(...rendered);
    };
    Object.defineProperties(scroller, {
      clientHeight: { value: virtual.viewportRows * virtual.rowHeight },
      scrollHeight: { get: () => virtual.blocks.length * virtual.rowHeight },
      scrollTop: { get: () => top, set: value => { top = Math.max(0, Math.min(totalHeight(), Number(value))); draw(top); } },
    });
    function totalHeight() { return virtual.blocks.length * virtual.rowHeight; }
    draw(top);
  } else {
    render.append(...blocks);
  }
  return { document, editor, render, location: document.location, get renderedBlocks() { return render.children; } };
}

async function runPage(fixture, options, fetchImpl = async () => { throw new Error('unexpected fetch'); }) {
  const run = new Function('document', 'location', 'fetch', `return (${feishuPageEntry})(${JSON.stringify(options)})`);
  return await run(fixture.document, fixture.location, fetchImpl);
}

function richBlocks(document) {
  const heading = element(document, 'h2', { 'data-block-id': 'h-1', 'data-block-type': 'heading2' }, '风险评估');
  const paragraph = element(document, 'p', { 'data-block-id': 'p-1' },
    '保留 ', element(document, 'strong', {}, '旧配置'), '。详见 ',
    element(document, 'a', { href: '/docx/RefToken1234' }, '规范'), '。');
  const list = element(document, 'ul', { 'data-block-id': 'l-1' },
    element(document, 'li', {}, '第一项'), element(document, 'li', {}, '第二项'));
  const code = element(document, 'pre', { 'data-block-id': 'c-1', 'data-block-type': 'code', class: 'language-js' },
    'const x = `code`;\n  if (x) {}');
  const quote = element(document, 'blockquote', { 'data-block-id': 'q-1' }, '引用说明');
  const table = element(document, 'table', { 'data-block-id': 't-1' },
    element(document, 'tr', {}, element(document, 'th', {}, '名称'), element(document, 'th', {}, '值')),
    element(document, 'tr', {}, element(document, 'td', {}, 'A|B'), element(document, 'td', {}, '42')));
  const image = element(document, 'div', { 'data-block-id': 'i-1', 'data-block-type': 'image' },
    element(document, 'img', { src: `data:image/png;base64,${PNG}`, alt: '架构图' }));
  const duplicate1 = element(document, 'p', { 'data-block-id': 'd-1' }, '重复段落');
  const duplicate2 = element(document, 'p', { 'data-block-id': 'd-2' }, '重复段落');
  return [heading, paragraph, list, code, quote, table, image, duplicate1, duplicate2];
}

test('Feishu URL parser accepts only HTTPS China tenant document identities', () => {
  assert.deepEqual(parseFeishuPageUrl('https://pingcap-cn.feishu.cn/docx/DocToken1234?from=search#x'), {
    ok: true, kind: 'document', host: 'pingcap-cn.feishu.cn', tenant: 'pingcap-cn.feishu.cn',
    token: 'DocToken1234', pageType: 'docx', canonicalUrl: 'https://pingcap-cn.feishu.cn/docx/DocToken1234', objectType: 'docx',
  });
  assert.equal(parseFeishuPageUrl('https://pingcap-cn.feishu.cn/wiki/WikiToken1234').pageType, 'wiki');
  assert.equal(parseFeishuPageUrl('https://pingcap-cn.feishu.cn/wiki/WikiToken1234').objectType, 'unknown');
  for (const bad of [
    'http://pingcap-cn.feishu.cn/docx/DocToken1234',
    'https://pingcap-cn.feishu.cn.evil.test/docx/DocToken1234',
    'https://evilfeishu.cn/docx/DocToken1234',
    'https://user@pingcap-cn.feishu.cn/docx/DocToken1234',
    'https://pingcap-cn.feishu.cn:444/docx/DocToken1234',
    'https://pingcap-cn.feishu.cn/docx/abc',
    'https://pingcap-cn.feishu.cn/docx/DocToken1234/extra',
  ]) assert.equal(parseFeishuPageUrl(bad).ok, false, bad);
  assert.equal(parseFeishuPageUrl('https://pingcap-cn.feishu.cn/drive/home/').kind, 'not_document');
  const sheet = parseFeishuPageUrl('https://pingcap-cn.feishu.cn/sheets/SheetToken1234');
  assert.equal(sheet.kind, 'unsupported_object');
  assert.equal(sheet.reason, 'FEISHU_OBJECT_TYPE_UNSUPPORTED');
});

test('inspect and snapshot read structured blocks and preserve duplicates', async () => {
  const url = 'https://pingcap-cn.feishu.cn/docx/DocToken1234?token=not-returned';
  const fixture = documentFixture(url, []);
  fixture.render.replaceChildren(...richBlocks(fixture.document));
  const inspect = await runPage(fixture, { op: 'inspect' });
  assert.equal(inspect.status, 'ok');
  assert.equal(inspect.objectType, 'docx');
  assert.equal(inspect.structure, 'verified');
  assert.equal(inspect.blockCount, 9);
  assert.equal(inspect.href, 'https://pingcap-cn.feishu.cn/docx/DocToken1234');
  assert.ok(!JSON.stringify(inspect).includes('not-returned'));

  const snapshot = await runPage(fixture, { op: 'snapshot', includeImages: false });
  assert.equal(snapshot.status, 'ok');
  assert.deepEqual(snapshot.blocks.map(block => block.type), [
    'heading', 'paragraph', 'list_item', 'code', 'quote', 'table', 'image', 'paragraph', 'paragraph',
  ]);
  const byType = type => snapshot.blocks.find(block => block.type === type);
  assert.equal(byType('heading').level, 2);
  assert.equal(byType('heading').markdown, '## 风险评估');
  assert.match(byType('paragraph').markdown, /保留 \*\*旧配置\*\*。详见 \[规范\]\(https:\/\/pingcap-cn\.feishu\.cn\/docx\/RefToken1234\)。/);
  assert.equal(byType('list_item').markdown, '- 第一项\n- 第二项');
  assert.equal(byType('code').text, 'const x = `code`;\n  if (x) {}');
  assert.match(byType('code').markdown, /^```js\nconst x = `code`;\n  if \(x\) \{\}\n```$/);
  assert.equal(byType('quote').markdown, '> 引用说明');
  assert.match(byType('table').markdown, /\| 名称 \| 值 \|\n\| --- \| --- \|\n\| A\\\|B \| 42 \|/);
  assert.equal(byType('image').text, '架构图');
  assert.equal(byType('image').markdown, '[Image: 架构图]');
  const duplicates = snapshot.blocks.filter(block => block.text === '重复段落');
  assert.equal(duplicates.length, 2);
  assert.notEqual(duplicates[0].id, duplicates[1].id);
  assert.ok(snapshot.blocks.every(block => block.stable === true));
});

test('export extraction resolves safe inline images and marks unsafe or failed images partial', async () => {
  const fixture = documentFixture('https://pingcap-cn.feishu.cn/docx/DocToken1234', []);
  fixture.render.replaceChildren(...richBlocks(fixture.document));
  const good = await runPage(fixture, { op: 'snapshot', includeImages: true });
  assert.equal(good.status, 'ok');
  const image = good.resources[0];
  assert.equal(image.status, 'ok');
  assert.equal(image.path, 'images/img-0001.png');
  assert.equal(image.mimeType, 'image/png');
  assert.equal(image.data, PNG);
  assert.equal(good.blocks.find(block => block.type === 'image').markdown, '![架构图](images/img-0001.png)');

  const missingFixture = documentFixture('https://pingcap-cn.feishu.cn/docx/DocToken1234', []);
  const blocks = richBlocks(missingFixture.document);
  const missingImage = blocks.find(block => block.getAttribute('data-block-id') === 'i-1');
  missingImage.replaceChildren(element(missingFixture.document, 'img', { src: 'https://example.com/private.png', alt: '外链图' }));
  missingFixture.render.replaceChildren(...blocks);
  const missing = await runPage(missingFixture, { op: 'snapshot', includeImages: true });
  assert.equal(missing.status, 'partial');
  assert.equal(missing.resources[0].status, 'missing');
  assert.equal(missing.resources[0].reason, 'image_host_not_allowed');
  assert.equal(missing.blocks.find(block => block.type === 'image').markdown, '[Image: 外链图]');
  assert.ok(missing.missing.some(item => item.kind === 'image' && item.reason === 'image_host_not_allowed'));
});

test('unsupported, hidden and truncated blocks are explicit partial results', async () => {
  const unsupportedFixture = documentFixture('https://pingcap-cn.feishu.cn/docx/DocToken1234', []);
  unsupportedFixture.render.append(
    element(unsupportedFixture.document, 'p', { 'data-block-id': 'p-ok' }, '可读段落'),
    element(unsupportedFixture.document, 'div', { 'data-block-id': 'u-1', 'data-block-type': 'mystery-widget' }, '未知控件文字'),
  );
  const unsupported = await runPage(unsupportedFixture, { op: 'snapshot', includeImages: false });
  assert.equal(unsupported.status, 'partial');
  assert.equal(unsupported.blocks[1].type, 'unsupported');
  assert.equal(unsupported.blocks[1].sourceType, 'mystery-widget');
  assert.equal(unsupported.blocks[1].text, '未知控件文字');
  assert.ok(unsupported.missing.some(item => item.reason === 'unsupported_block_type'));

  const hiddenFixture = documentFixture('https://pingcap-cn.feishu.cn/docx/DocToken1234', []);
  const hidden = element(hiddenFixture.document, 'p', { 'data-block-id': 'p-hidden' }, '折叠内容');
  hidden._style.display = 'none';
  hiddenFixture.render.append(element(hiddenFixture.document, 'p', { 'data-block-id': 'p-visible' }, '可见'), hidden);
  const hiddenResult = await runPage(hiddenFixture, { op: 'snapshot', includeImages: false });
  assert.equal(hiddenResult.status, 'partial');
  assert.equal(hiddenResult.blocks.length, 1);
  assert.equal(hiddenResult.hiddenBlocks, 1);
  assert.ok(hiddenResult.missing.some(item => item.reason === 'hidden_or_collapsed_blocks'));
});

test('virtual scrolling collects in document order, deduplicates ids and restores position', async () => {
  const fixture = documentFixture('https://pingcap-cn.feishu.cn/docx/DocToken1234', [], { virtual: null });
  const blocks = Array.from({ length: 12 }, (_, index) =>
    element(fixture.document, 'p', { 'data-block-id': `v-${index}` }, `段落 ${index}`));
  const virtual = documentFixture('https://pingcap-cn.feishu.cn/docx/DocToken1234', [], {
    virtual: { blocks, rowHeight: 40, viewportRows: 5, initialScroll: 80 },
  });
  const scroller = virtual.bodyScroller ?? virtual.document.querySelector('.docx-scroll');
  const result = await runPage(virtual, { op: 'snapshot', includeImages: false, budgetMs: 2500 });
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.blocks.map(block => block.text), Array.from({ length: 12 }, (_, index) => `段落 ${index}`));
  assert.deepEqual(result.blocks.map(block => block.id), blocks.map(block => block.getAttribute('data-block-id')));
  assert.equal(result.coverage.scrollAttempted, true);
  assert.equal(result.coverage.bottomReached, true);
  assert.ok(result.coverage.scrollSteps >= 2);
  assert.equal(scroller.scrollTop, 80, 'reading restores the original scroll position');

  const noScroll = await runPage(virtual, { op: 'snapshot', includeImages: false, scroll: false });
  assert.equal(noScroll.status, 'partial');
  assert.equal(noScroll.coverage.scrollAttempted, false);
  assert.ok(noScroll.missing.some(item => item.reason === 'scroll_not_enabled'));
});

// Drive the serialized page entry with a local clock, never browser/network state.
async function timedSnapshot(fixture, tick, options = {}) {
  let now = 0;
  const run = new Function('document', 'location', 'Date', 'setTimeout', 'options', 'fetch',
    `return (${feishuPageEntry})(options)`);
  return run(fixture.document, fixture.location, { now: () => now }, (resolve, delay) => {
    now += delay;
    tick(now);
    resolve();
  }, { op: 'snapshot', scroll: true, ...options }, undefined);
}

test('initial mount waits stay bounded on a frozen clock, even if the editor keeps changing', async () => {
  const fixture = documentFixture('https://fixture.feishu.cn/docx/Synthetic', []);
  const line = element(fixture.document, 'p', { 'data-block-id': 'first' }, 'start');
  fixture.render.append(line);
  const run = new Function('document', 'location', 'Date', 'setTimeout',
    `return (${feishuPageEntry})({ op: 'snapshot', budgetMs: 500 })`);
  let polls = 0;
  const result = await run(fixture.document, fixture.location, { now: () => 0 }, resolve => {
    assert.ok(++polls <= 9, 'poll count exceeded the 500 ms budget');
    line.append(element(fixture.document, 'span', {}, 'more'));
    resolve();
  });
  assert.equal(result.status, 'partial');
  assert.equal(result.coverage.bottomReached, false);
  assert.ok(result.missing.some(m => m.reason === 'scroll_budget_exhausted'));
});

test('a late mounting virtual editor is not complete at the first ten blocks', async () => {
  const url = 'https://fixture.feishu.cn/docx/Synthetic';
  const doc = documentFixture(url, []).document;
  const blocks = Array.from({ length: 61 }, (_, i) => {
    const attrs = { 'data-block-id': `item-${i}` };
    if (i >= 10 && i % 5 === 0 && i < 55 || i === 9) {
      return element(doc, 'table', attrs, element(doc, 'tr', {}, element(doc, 'td', {}, `row ${i}`)));
    }
    if ([12, 22, 32].includes(i)) return element(doc, 'img', { ...attrs, alt: `diagram ${i}` });
    return element(doc, i % 6 === 0 && i < 60 ? 'h2' : 'p', attrs, `text ${i}`);
  });
  const mounted = blocks.slice(0, 10);
  const fixture = documentFixture(url, [], { virtual: { blocks: mounted, viewportRows: 10, rowHeight: 40 } });
  const result = await timedSnapshot(fixture, now => {
    if (now >= 240 && mounted.length === 10) mounted.push(...blocks.slice(10));
  });
  assert.equal(result.blockCount, 61, JSON.stringify(result.coverage));
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.blocks.map(b => b.id), blocks.map(b => b.getAttribute('data-block-id')));
  assert.equal(result.blocks.filter(b => b.type === 'table').length, 10);
  assert.equal(result.blocks.filter(b => b.type === 'image').length, 3);
  assert.equal(result.coverage.bottomReached, true);
  assert.equal(fixture.document.querySelector('.docx-scroll').scrollTop, 0);
});

test('the previous bottom can grow and empty table rows can hydrate after initial scroll', async () => {
  const url = 'https://fixture.feishu.cn/wiki/Synthetic';
  const doc = documentFixture(url, []).document;
  const empty = element(doc, 'td', {});
  const paragraph = i => element(doc, 'p', { 'data-block-id': `p${i}` }, `line ${i}`);
  const blocks = [paragraph(1), paragraph(2), paragraph(3), paragraph(4),
    element(doc, 'table', { 'data-block-id': 'table' }, element(doc, 'tr', {}, element(doc, 'td', {}, 'header')), element(doc, 'tr', {}, empty))];
  const fixture = documentFixture(url, [], { virtual: { blocks, viewportRows: 4, rowHeight: 80, initialScroll: 32 } });
  const initial = await timedSnapshot(fixture, () => {});
  assert.equal(initial.status, 'partial');
  assert.ok(initial.missing.some(m => m.reason === 'table_empty_row_unverified'));
  const result = await timedSnapshot(fixture, now => {
    if (now >= 300 && blocks.length === 5) {
      empty.append(element(doc, 'span', {}, 'late value'));
      blocks.push(paragraph(6));
    }
  });
  assert.equal(result.status, 'ok');
  assert.match(result.markdown, /late value[\s\S]+line 6/);
  assert.equal(fixture.document.querySelector('.docx-scroll').scrollTop, 32);
  const exhausted = await timedSnapshot(fixture, () => {}, { maxSteps: 2 });
  assert.equal(exhausted.status, 'partial');
  assert.equal(exhausted.coverage.bottomReached, false);
  assert.equal(fixture.document.querySelector('.docx-scroll').scrollTop, 32);
});

test('login, permission and unknown pages do not pretend to be readable documents', async () => {
  const loginFixture = documentFixture('https://pingcap-cn.feishu.cn/docx/DocToken1234', []);
  loginFixture.document.body.replaceChildren(element(loginFixture.document, 'input', { type: 'password' }));
  const login = await runPage(loginFixture, { op: 'inspect' });
  assert.equal(login.status, 'blocked');
  assert.equal(login.reason, 'FEISHU_LOGIN_REQUIRED');

  const permissionFixture = documentFixture('https://pingcap-cn.feishu.cn/docx/DocToken1234', [], { text: '你当前没有访问权限，请申请访问权限' });
  permissionFixture.document.body.childNodes = [permissionFixture.document.body.childNodes.at(-1)];
  const permission = await runPage(permissionFixture, { op: 'inspect' });
  assert.equal(permission.status, 'blocked');
  assert.equal(permission.reason, 'FEISHU_PERMISSION_REQUIRED');

  const unknownFixture = documentFixture('https://pingcap-cn.feishu.cn/wiki/WikiToken1234', []);
  unknownFixture.document.body.childNodes = [];
  const unknown = await runPage(unknownFixture, { op: 'snapshot' });
  assert.equal(unknown.status, 'unknown');
  assert.equal(unknown.ok, false);
});

function searchFixture() {
  const fixture = documentFixture('https://pingcap-cn.feishu.cn/docx/DocToken1234', []);
  fixture.render.replaceChildren(
    element(fixture.document, 'h2', { 'data-block-id': 'h-1', 'data-block-type': 'heading2' }, '风险评估'),
    element(fixture.document, 'p', { 'data-block-id': 'p-1' }, '保留旧配置'),
    element(fixture.document, 'h2', { 'data-block-id': 'h-2', 'data-block-type': 'heading2' }, '其他事项'),
    element(fixture.document, 'p', { 'data-block-id': 'p-2' }, '保留旧配置'),
    element(fixture.document, 'h2', { 'data-block-id': 'h-3', 'data-block-type': 'heading2' }, '风险评估'),
    element(fixture.document, 'p', { 'data-block-id': 'p-3' }, '保留旧配置'),
  );
  return fixture;
}

test('block cursors page exactly, bind query filters and expire on content change', async () => {
  const fixture = searchFixture();
  const page = await runPage(fixture, { op: 'snapshot', includeImages: false });
  const state = {};
  const args = { op: 'blocks', pageKey: 'doc-a', maxBlocks: 2, maxChars: 50000 };
  const first = pageFeishuRead(state, args, page, 1000);
  assert.equal(first.returned, 2);
  assert.equal(first.matched, 6);
  assert.deepEqual(first.blocks.map(block => block.text), ['风险评估', '保留旧配置']);
  assert.ok(first.nextCursor);

  const second = pageFeishuRead(state, { ...args, cursor: first.nextCursor }, page, 1001);
  assert.deepEqual(second.blocks.map(block => block.text), ['其他事项', '保留旧配置']);
  assert.ok(second.nextCursor);
  const replay = pageFeishuRead(state, { ...args, cursor: first.nextCursor }, page, 1001);
  assert.deepEqual(replay, second, 'replaying the same cursor returns the same page and next token');
  assert.throws(() => pageFeishuRead(state, { ...args, cursor: first.nextCursor, op: 'find', text: '风险评估' }, page, 1002), /FEISHU_CURSOR_MISMATCH/);

  const changed = structuredClone(page);
  changed.blocks[0].text = '已修改';
  assert.throws(() => pageFeishuRead(state, { ...args, cursor: first.nextCursor }, changed, 1003), /FEISHU_DOC_CHANGED/);
  assert.equal(state.feishu, undefined, 'changed content clears the old snapshot and its cursors');
  pageFeishuRead(state, args, page, 5000);
  assert.throws(() => pageFeishuRead(state, { ...args, cursor: 'missing' }, page, 5001), /FEISHU_CURSOR_INVALID/);
  const fresh = pageFeishuRead(state, args, page, 5002);
  assert.notEqual(fresh.nextCursor, first.nextCursor, 'a fresh read never reuses an earlier snapshot cursor');
  assert.ok(state.feishu);
  assert.throws(() => pageFeishuRead(state, { ...args, cursor: fresh.nextCursor }, page, 5002 + 60_001), /FEISHU_CURSOR_EXPIRED/);
  assert.equal(state.feishu, undefined);
  clearFeishu(state);
  assert.equal(state.feishu, undefined);
});

test('find returns every candidate and heading plus text scopes to matching sections', async () => {
  const fixture = searchFixture();
  const page = await runPage(fixture, { op: 'snapshot', includeImages: false });
  const state = {};
  const headings = pageFeishuRead(state, { op: 'find', pageKey: 'doc-a', heading: '风险' }, page);
  assert.equal(headings.matched, 2);
  assert.deepEqual(headings.matches.map(item => item.blockRef.split(':').pop()), ['0', '4']);

  const textOnly = pageFeishuRead(state, { op: 'find', pageKey: 'doc-a', text: '保留旧配置' }, page);
  assert.equal(textOnly.matched, 3);
  assert.deepEqual(textOnly.matches.map(item => item.text), ['保留旧配置', '保留旧配置', '保留旧配置']);

  const scoped = pageFeishuRead(state, { op: 'find', pageKey: 'doc-a', heading: '风险评估', text: '保留旧配置' }, page);
  assert.equal(scoped.matched, 2);
  assert.deepEqual(scoped.matches.map(item => item.headingRef.split(':').pop()), ['0', '4']);
  assert.notEqual(scoped.matches[0].blockRef, scoped.matches[1].blockRef);

  const none = pageFeishuRead(state, { op: 'find', pageKey: 'doc-a', heading: '不存在', text: '保留旧配置' }, page);
  assert.equal(none.matched, 0);
  const paged = pageFeishuRead(state, { op: 'find', pageKey: 'doc-a', text: '旧配置', maxBlocks: 1 }, page);
  assert.equal(paged.returned, 1);
  assert.equal(paged.matched, 3);
  assert.ok(paged.nextCursor);
  const next = pageFeishuRead(state, { op: 'find', pageKey: 'doc-a', text: '旧配置', maxBlocks: 1, cursor: paged.nextCursor }, page);
  assert.equal(next.returned, 1);
  assert.notEqual(next.matches[0].blockRef, paged.matches[0].blockRef);
});

test('block pagination refuses to silently truncate a block that exceeds maxChars', async () => {
  const fixture = documentFixture('https://pingcap-cn.feishu.cn/docx/DocToken1234', []);
  fixture.render.append(element(fixture.document, 'p', { 'data-block-id': 'long' }, 'A'.repeat(2500)));
  const page = await runPage(fixture, { op: 'snapshot', includeImages: false });
  assert.throws(() => pageFeishuRead({}, { op: 'blocks', pageKey: 'doc-a', maxChars: 1000 }, page), /FEISHU_PAGE_TOO_SMALL/);
  const ok = pageFeishuRead({}, { op: 'blocks', pageKey: 'doc-a', maxChars: 6000 }, page);
  assert.equal(ok.blocks[0].text.length, 2500);
});

test('allowed HTTPS images are fetched without cross-origin credentials and failures stay partial', async () => {
  const bytes = Buffer.from(PNG, 'base64');
  const fixture = documentFixture('https://pingcap-cn.feishu.cn/docx/DocToken1234', []);
  fixture.render.append(element(fixture.document, 'div', { 'data-block-id': 'img-1', 'data-block-type': 'image' },
    element(fixture.document, 'img', { src: 'https://files.feishucdn.com/assets/a.png', alt: '远程图' })));
  const calls = [];
  const fetched = await runPage(fixture, { op: 'snapshot', includeImages: true }, async (url, options) => {
    calls.push({ url, options });
    return new Response(bytes, { headers: { 'Content-Type': 'image/png' } });
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://files.feishucdn.com/assets/a.png');
  assert.equal(calls[0].options.credentials, 'omit');
  assert.equal(calls[0].options.redirect, 'error');
  assert.equal(fetched.status, 'ok');
  assert.equal(fetched.resources[0].status, 'ok');
  assert.equal(fetched.resources[0].data, PNG);
  assert.equal(fetched.blocks[0].markdown, '![远程图](images/img-0001.png)');

  const denied = await runPage(fixture, { op: 'snapshot', includeImages: true }, async () => ({ ok: false, status: 403 }));
  assert.equal(denied.status, 'partial');
  assert.equal(denied.resources[0].status, 'missing');
  assert.equal(denied.resources[0].reason, 'image_http_403');
  assert.equal(denied.blocks[0].markdown, '[Image: 远程图]');

  const broken = await runPage(fixture, { op: 'snapshot', includeImages: true }, async () => { throw new Error('network failed'); });
  assert.equal(broken.status, 'partial');
  assert.equal(broken.resources[0].reason, 'image_fetch_failed');
});

test('list images are registered once, without phantom missing resources', async () => {
  const fixture = documentFixture('https://pingcap-cn.feishu.cn/docx/DocToken1234', []);
  const { document } = fixture;
  fixture.render.append(element(document, 'ol', { 'data-block-id': 'list' },
    element(document, 'li', {}, '示例', element(document, 'img', { src: `data:image/png;base64,${PNG}`, alt: '图' })),
    element(document, 'li', {}, '下一项')));
  const result = await runPage(fixture, { op: 'snapshot', includeImages: true });
  assert.equal(result.resources.length, 1);
  assert.equal(result.status, 'ok');
  assert.equal(result.markdown, '1. 示例![图](images/img-0001.png)\n2. 下一项\n');
});

test('image downloads reject oversized headers, unsupported MIME and oversized streams without draining', async () => {
  const fixture = documentFixture('https://pingcap-cn.feishu.cn/docx/DocToken1234', []);
  fixture.render.append(element(fixture.document, 'div', { 'data-block-id': 'img-1', 'data-block-type': 'image' },
    element(fixture.document, 'img', { src: '/image.png', alt: '图片' })));
  for (const [type, length, reason, expectedReads] of [
    ['image/png', '2000001', 'image_too_large', 0],
    ['text/plain', '1', 'image_type_unsupported', 0],
    ['image/png', null, 'image_too_large', 2],
    ['image/png', '12', 'image_too_large', 2],
  ]) {
    let reads = 0, canceled = 0;
    const result = await runPage(fixture, { op: 'snapshot', includeImages: true }, async () => {
      const stream = new ReadableStream({
        pull(controller) {
          if (++reads > 2) controller.close();
          else controller.enqueue(new Uint8Array(1000001));
        },
        cancel() { canceled++; },
      }, { highWaterMark: 0 });
      return new Response(stream, { headers: { 'Content-Type': type, ...(length && { 'Content-Length': length }) } });
    });
    assert.equal(result.status, 'partial');
    assert.equal(result.resources[0].reason, reason);
    assert.equal(reads, expectedReads);
    assert.equal(canceled, 1);
    assert.equal(result.resources[0].data, undefined);
  }
});

test('image stream budget accepts the exact limits, skips overflow and keeps valid later images', async () => {
  const fixture = documentFixture('https://pingcap-cn.feishu.cn/docx/DocToken1234', []);
  const sizes = [2000000, 1500001, 1500000, 100];
  for (const [index] of sizes.entries()) fixture.render.append(element(fixture.document, 'div', {
    'data-block-id': `img-${index}`, 'data-block-type': 'image',
  }, element(fixture.document, 'img', { src: `/image-${index}.png`, alt: '图片' })));
  let calls = 0;
  const result = await runPage(fixture, { op: 'snapshot', includeImages: true }, async (_, options) => {
    assert.equal(options.credentials, 'same-origin');
    const size = sizes[calls++];
    const stream = new ReadableStream({ start(controller) {
      const png = Buffer.from(PNG, 'base64');
      controller.enqueue(png.subarray(0, 3));
      controller.enqueue(png.subarray(3));
      controller.enqueue(new Uint8Array(size - png.length));
      controller.close();
    } });
    return new Response(stream, { headers: { 'Content-Type': 'image/png' } });
  });
  assert.equal(result.status, 'partial');
  assert.deepEqual(result.resources.map(item => item.bytes ?? item.reason),
    [2000000, 'image_budget_exceeded', 1500000, 'image_budget_exceeded']);
  assert.equal(calls, 3);
});

test('already queued image chunks cannot keep a download running past its deadline', async t => {
  const fixture = documentFixture('https://pingcap-cn.feishu.cn/docx/DocToken1234', []);
  fixture.render.append(element(fixture.document, 'img', { 'data-block-id': 'img', src: '/slow.png' }));
  let now = 1000, reads = 0, canceled = false;
  t.mock.method(Date, 'now', () => now);
  const result = await runPage(fixture, { op: 'snapshot', includeImages: true, budgetMs: 500 }, async () => {
    const stream = new ReadableStream({
      pull(controller) {
        now += 501;
        if (++reads === 1) controller.enqueue(Buffer.from(PNG, 'base64'));
        else controller.close();
      },
      cancel() { canceled = true; },
    }, { highWaterMark: 0 });
    return new Response(stream, { headers: { 'Content-Type': 'image/png' } });
  });
  assert.equal(result.status, 'partial');
  assert.equal(result.resources[0].reason, 'image_timeout');
  assert.equal(reads, 1);
  assert.equal(canceled, true);
});

test('a timed out image stream stays partial without reporting the URL', async () => {
  const fixture = documentFixture('https://pingcap-cn.feishu.cn/docx/DocToken1234', []);
  fixture.render.append(element(fixture.document, 'div', { 'data-block-id': 'slow', 'data-block-type': 'image' },
    element(fixture.document, 'img', { src: '/slow.png?private=example', alt: '图片' })));
  const result = await runPage(fixture, { op: 'snapshot', includeImages: true }, async () => {
    throw new DOMException('timeout', 'TimeoutError');
  });
  assert.equal(result.status, 'partial');
  assert.equal(result.resources[0].reason, 'image_timeout');
  assert.doesNotMatch(JSON.stringify(result), /private=example/);
});

test('character and block budgets stop collection explicitly instead of skipping past the limit', async () => {
  const fixture = documentFixture('https://pingcap-cn.feishu.cn/docx/DocToken1234', []);
  fixture.render.append(
    element(fixture.document, 'p', { 'data-block-id': 'big' }, 'A'.repeat(800)),
    element(fixture.document, 'p', { 'data-block-id': 'after' }, 'B'.repeat(20)),
  );
  const result = await runPage(fixture, { op: 'snapshot', includeImages: false, maxChars: 1000 });
  assert.equal(result.status, 'partial');
  assert.equal(result.ok, false);
  assert.equal(result.blocks.length, 0);
  assert.ok(result.missing.some(item => item.reason === 'block_budget_exceeded'));
});

test('real Feishu page structure filters page metadata and reads line-based code blocks without toolbar text', async () => {
  const fixture = documentFixture('https://pingcap-cn.feishu.cn/wiki/WikiToken1234', []);
  const d = fixture.document;
  const codeBlock = element(d, 'div', {
    class: 'block docx-code-block', 'data-block-id': 'code-real-1', 'data-block-type': 'code', 'data-record-id': 'record-1',
  },
  element(d, 'div', { class: 'docx-code-block-container' },
    element(d, 'div', { class: 'zone-container editor-kit-container caption-editor code-block-caption-editor', contenteditable: 'true' }, '代码块'),
    element(d, 'div', { class: 'zone-container text-editor non-empty code-block-zone-container', contenteditable: 'true' },
      element(d, 'div', { class: 'ace-line' }, element(d, 'span', { class: 'author-1' }, '  const a = 1;\u200B')),
      element(d, 'div', { class: 'ace-line' }, element(d, 'span', { class: 'author-1' }, '\u200B')),
      element(d, 'div', { class: 'ace-line' }, element(d, 'span', { class: 'author-1' }, '    return a;\u200B'))),
    element(d, 'div', { class: 'code-block-footer' }, 'Plain Text', '复制')));
  const pageBlock = element(d, 'div', {
    class: 'block docx-page-block', 'data-block-id': 'page-1', 'data-block-type': 'page',
  }, element(d, 'div', { class: 'docx-page-header' }, '添加图标', '添加封面'));
  const emptyText = element(d, 'div', {
    class: 'block docx-text-block', 'data-block-id': 'text-empty', 'data-block-type': 'text',
  }, element(d, 'div', { class: 'docx-block-zero-space' }, '\u200B'));
  const backRefs = element(d, 'div', {
    class: 'block docx-back_ref_list-block', 'data-block-id': 'back-ref-1', 'data-block-type': 'back_ref_list',
  }, '本文暂未被其它文档引用');
  const wrapper = element(d, 'div', { class: 'render-unit-wrapper' }, pageBlock, codeBlock, emptyText, backRefs);
  const pageMain = element(d, 'div', { class: 'page-main docx-width-mode-standard page-main-in-wiki' },
    element(d, 'div', { class: 'page-main-item editor' }, element(d, 'div', { class: 'editor-container' }, wrapper)));
  d.body.replaceChildren(pageMain);

  const inspect = await runPage(fixture, { op: 'inspect' });
  assert.equal(inspect.status, 'ok');
  assert.equal(inspect.objectType, 'docx');
  assert.equal(inspect.blockCount, 2, 'page shell and back-reference metadata are not document blocks');
  assert.equal(inspect.editorSelector, '.page-main-item.editor .editor-container');

  const page = await runPage(fixture, { op: 'snapshot', includeImages: false });
  assert.equal(page.status, 'ok');
  assert.deepEqual(page.blocks.map(block => block.type), ['code', 'paragraph']);
  assert.equal(page.blocks[0].text, '  const a = 1;\n\n    return a;');
  assert.equal(page.blocks[0].markdown, '```\n  const a = 1;\n\n    return a;\n```');
  assert.equal(page.blocks[1].text, '');
  assert.equal(page.markdown, '```\n  const a = 1;\n\n    return a;\n```\n');
  assert.ok(!page.markdown.includes('代码块'));
  assert.ok(!page.markdown.includes('复制'));
  assert.ok(!page.markdown.includes('Plain Text'));

  const found = pageFeishuRead({}, { op: 'find', pageKey: 'doc-real', text: 'return a' }, page);
  assert.equal(found.matched, 1);
  assert.equal(found.matches[0].type, 'code');
  assert.equal(found.matches[0].text, '  const a = 1;\n\n    return a;');
  const toolbar = pageFeishuRead({}, { op: 'find', pageKey: 'doc-real', text: '复制' }, page);
  assert.equal(toolbar.matched, 0);
});
