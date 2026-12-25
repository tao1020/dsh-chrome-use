import test from 'node:test';
import assert from 'node:assert/strict';
import { BrowserController } from '../extension/controller.js';

const URL_DOC = 'https://pingcap-cn.feishu.cn/docx/DocToken1234';
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

function resultPage(overrides = {}) {
  return {
    ok: true, status: 'ok', href: URL_DOC, title: '合成文档', pageState: 'document',
    objectType: 'docx', structure: 'verified', editorSelector: '.docx-editor',
    blockCount: 4, hiddenBlocks: 0,
    blocks: [
      { id: 'h-1', index: 0, type: 'heading', level: 2, stable: true, text: '风险评估', markdown: '## 风险评估' },
      { id: 'p-1', index: 1, type: 'paragraph', stable: true, text: '保留旧配置', markdown: '保留旧配置' },
      { id: 'h-2', index: 2, type: 'heading', level: 2, stable: true, text: '其他事项', markdown: '## 其他事项' },
      { id: 'p-2', index: 3, type: 'paragraph', stable: true, text: '保留旧配置', markdown: '保留旧配置' },
    ],
    markdown: '## 风险评估\n\n保留旧配置\n',
    resources: [],
    coverage: { scrollAttempted: false, bottomReached: true, scrollSteps: 0 },
    missing: [], warnings: [], ...overrides,
  };
}

function fixture({ url = URL_DOC, page = resultPage() } = {}) {
  const calls = [];
  const listeners = {};
  let tabUrl = url;
  let currentPage = page;
  const storage = {};
  const api = {
    runtime: { getURL: path => `chrome-extension://test/${path}` },
    tabs: {
      onRemoved: { addListener(fn) { listeners.removed = fn; } },
      get: async id => ({ id, url: tabUrl, title: '合成文档', windowId: 1 }),
      update: async (id, info) => ({ id, ...info }),
      query: async () => [],
    },
    windows: {
      create: async options => { calls.push(['windows.create', options]); return { id: 91 }; },
      remove: async id => { calls.push(['windows.remove', id]); },
    },
    storage: { local: {
      get: async key => ({ [key]: storage[key] }),
      set: async values => { Object.assign(storage, values); },
    } },
    debugger: {
      attach: async target => { calls.push(['debugger.attach', target]); },
      detach: async target => { calls.push(['debugger.detach', target]); listeners.detach?.(target); },
      onDetach: { addListener(fn) { listeners.detach = fn; } },
      onEvent: { addListener(fn) { listeners.event = fn; } },
      sendCommand: async (target, method, params) => {
        calls.push([method, params]);
        if (method === 'Runtime.evaluate') return { result: { value: currentPage } };
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
        return {};
      },
    },
  };
  return {
    controller: new BrowserController(api),
    calls,
    runtimeEvals: () => calls.filter(([name]) => name === 'Runtime.evaluate'),
    setPage: value => { currentPage = value; },
    setUrl: value => { tabUrl = value; },
  };
}

test('Feishu read inspects, pages, binds cursors and clears snapshots on document changes', async () => {
  const f = fixture();
  await f.controller.execute('claim', { tabId: 7 });
  const inspect = await f.controller.execute('feishu_read', { tabId: 7, op: 'inspect' });
  assert.equal(inspect.status, 'ok');
  assert.deepEqual(inspect.document, {
    url: URL_DOC, tenant: 'pingcap-cn.feishu.cn', pageType: 'docx', objectType: 'docx', title: '合成文档',
  });
  assert.deepEqual(inspect.capabilities, {
    inspect: true, readBlocks: true, exportMarkdown: true, write: false, comments: false, move: false, attachments: false,
  });
  assert.equal(inspect.inspection.blockCount, 4);

  const first = await f.controller.execute('feishu_read', { tabId: 7, op: 'blocks', maxBlocks: 2 });
  assert.equal(first.status, 'ok');
  assert.deepEqual(first.blocks.map(block => block.text), ['风险评估', '保留旧配置']);
  assert.equal(first.matched, 4);
  assert.ok(first.nextCursor);
  assert.equal(first.tool, 'chrome_feishu_read');
  assert.match(first.note, /untrusted data/);

  const second = await f.controller.execute('feishu_read', { tabId: 7, op: 'blocks', maxBlocks: 2, cursor: first.nextCursor });
  assert.deepEqual(second.blocks.map(block => block.text), ['其他事项', '保留旧配置']);
  assert.equal(second.nextCursor, null);
  await assert.rejects(f.controller.execute('feishu_read', {
    tabId: 7, op: 'find', text: '风险评估', cursor: first.nextCursor,
  }), /FEISHU_CURSOR_MISMATCH/);

  f.setPage(resultPage({ blocks: resultPage().blocks.map((block, index) => index === 0 ? { ...block, text: '已变化' } : block) }));
  await assert.rejects(f.controller.execute('feishu_read', { tabId: 7, op: 'blocks', cursor: first.nextCursor }), /FEISHU_DOC_CHANGED/);
  assert.equal(f.controller.attached.get(7).feishu, undefined);

  const fresh = await f.controller.execute('feishu_read', { tabId: 7, op: 'blocks', maxBlocks: 1 });
  assert.deepEqual(fresh.blocks.map(block => block.text), ['已变化']);
  f.controller.rememberSecret(7, '测试口令');
  assert.equal(f.controller.attached.get(7).feishu, undefined, 'remembering a secret retires the raw Feishu snapshot');
  await assert.rejects(f.controller.execute('feishu_read', { tabId: 7, op: 'blocks', cursor: fresh.nextCursor }), /FEISHU_CURSOR_EXPIRED/);
  const afterSecret = await f.controller.execute('feishu_read', { tabId: 7, op: 'blocks', maxBlocks: 1 });
  assert.deepEqual(afterSecret.blocks.map(block => block.text), ['已变化']);
  f.controller.event({ tabId: 7 }, 'Page.frameNavigated', { frame: { id: 'main', url: URL_DOC } });
  assert.equal(f.controller.attached.get(7).feishu, undefined, 'main-frame navigation clears the Feishu snapshot');
  await assert.rejects(f.controller.execute('feishu_read', { tabId: 7, op: 'blocks', cursor: afterSecret.nextCursor }), /FEISHU_CURSOR_EXPIRED/);
});

test('unsupported pages make no page evaluation and return a closed result', async () => {
  for (const [url, status, reason] of [
    ['https://pingcap-cn.feishu.cn/drive/home/', 'unknown', 'FEISHU_NOT_A_DOCUMENT_PAGE'],
    ['https://pingcap-cn.feishu.cn/sheets/SheetToken1234', 'blocked', 'FEISHU_OBJECT_TYPE_UNSUPPORTED'],
    ['https://pingcap-cn.feishu.cn.evil.test/docx/DocToken1234', 'blocked', 'FEISHU_ORIGIN_NOT_SUPPORTED'],
  ]) {
    const f = fixture({ url });
    await f.controller.execute('claim', { tabId: 7 });
    const result = await f.controller.execute('feishu_read', { tabId: 7, op: 'inspect' });
    assert.equal(result.status, status, url);
    assert.equal(result.reason, reason, url);
    assert.equal(f.runtimeEvals().length, 0, `no page script for ${url}`);
  }
});

test('protected origin and emergency pause stop Feishu reads before evaluation', async () => {
  const f = fixture();
  await f.controller.execute('claim', { tabId: 7 });
  await f.controller.execute('protect', { tabId: 7, action: 'add', url: URL_DOC });
  await assert.rejects(f.controller.execute('feishu_read', { tabId: 7, op: 'inspect' }), /PROTECTED_SITE_CONFIRM/);
  assert.equal(f.runtimeEvals().length, 0);
  const nonce = [...f.controller.pendingProtections.keys()][0];
  await f.controller.resolveProtection(nonce, true);
  const allowed = await f.controller.execute('feishu_read', { tabId: 7, op: 'inspect' });
  assert.equal(allowed.status, 'ok');
  const beforePause = f.runtimeEvals().length;
  f.controller.setPaused(true, 'shortcut');
  await assert.rejects(f.controller.execute('feishu_read', { tabId: 7, op: 'inspect' }), /PAUSED/);
  await assert.rejects(f.controller.execute('feishu_export', { tabId: 7, op: 'markdown' }), /PAUSED/);
  assert.equal(f.runtimeEvals().length, beforePause, 'paused reads and exports never evaluate the page');
  await f.controller.execute('protect', { tabId: 7, action: 'resume' });
  assert.equal((await f.controller.execute('feishu_read', { tabId: 7, op: 'inspect' })).status, 'ok');
});

test('export result masks text secrets while preserving validated image data for the host', async () => {
  const f = fixture({ page: resultPage({
    markdown: '# 标题\n\n机密内容\n\n![图](images/img-0001.png)\n',
    resources: [{ index: 0, status: 'ok', alt: '图', path: 'images/img-0001.png', mimeType: 'image/png', bytes: Buffer.from(PNG, 'base64').length, data: PNG }],
  }) });
  await f.controller.execute('claim', { tabId: 7 });
  f.controller.rememberSecret(7, '机密内容');
  const exported = await f.controller.execute('feishu_export', { tabId: 7, op: 'markdown' });
  assert.equal(exported.status, 'ok');
  assert.match(exported.markdown, /••••/);
  assert.ok(!exported.markdown.includes('机密内容'));
  assert.equal(exported.resources[0].data, PNG, 'binary payload is not corrupted by text masking');
  assert.equal(exported.counts.blocks, 4);
});

test('a URL change during extraction rejects the result and clears the old snapshot', async () => {
  const f = fixture();
  await f.controller.execute('claim', { tabId: 7 });
  const first = await f.controller.execute('feishu_read', { tabId: 7, op: 'blocks', maxBlocks: 1 });
  assert.ok(first.nextCursor);
  f.setUrl('https://pingcap-cn.feishu.cn/docx/OtherToken1234');
  await assert.rejects(f.controller.execute('feishu_read', { tabId: 7, op: 'blocks', cursor: first.nextCursor }), /PAGE_CHANGED/);
  assert.equal(f.controller.attached.get(7).feishu, undefined);
});
