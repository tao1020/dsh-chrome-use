import test from 'node:test';
import assert from 'node:assert/strict';
import { mentionSerializeText } from '../src/mention.js';
import { TAB_REFERENCE_MENU_ID, createTabReferenceMenu, tabReferenceMenuTitle, tabReferenceText } from '../extension/tab-reference.js';

test('the copied reference matches what the @ tab source serializes', () => {
  const cases = [
    { id: 7, title: '订单列表', url: 'https://shop.test/orders' },
    { id: 8, title: '  Inbox\n  unread  ', url: 'https://mail.test/inbox' },
    { id: 9, title: '', url: '' },
    { id: 10, title: 'x'.repeat(200), url: `https://a.test/${'y'.repeat(400)}` },
  ];
  for (const tab of cases) {
    assert.equal(tabReferenceText(tab), mentionSerializeText(tab.id, { tabId: tab.id, title: tab.title, url: tab.url }));
  }
  assert.equal(tabReferenceText({ id: 7, title: '订单列表', url: 'https://shop.test/orders' }), '[Chrome 标签页 #7] 《订单列表》 https://shop.test/orders\n\n---\n\n');
  assert.equal(tabReferenceText({ id: 7 }), '[Chrome 标签页 #7] 《未命名页面》\n\n---\n\n');
});

test('a reference without a usable tab id is rejected instead of copied', () => {
  for (const tab of [undefined, null, {}, { id: 0 }, { id: -1 }, { id: 1.5 }, { id: '7' }]) {
    assert.throws(() => tabReferenceText(tab), /TAB_ID_INVALID/);
  }
});

test('the menu entry names the extension and the copy action in the browser language', () => {
  assert.equal(TAB_REFERENCE_MENU_ID, 'dsh-chrome-use-copy-reference');
  globalThis.chrome = { i18n: { getMessage: key => key === 'tabReferenceMenuTitle' ? '复制 DSH Chrome Use 引用' : '' } };
  try {
    assert.equal(tabReferenceMenuTitle(), '复制 DSH Chrome Use 引用');
  } finally {
    delete globalThis.chrome;
  }
  globalThis.chrome = { i18n: { getMessage: key => key === 'tabReferenceMenuTitle' ? 'Copy DSH Chrome Use reference' : '' } };
  try {
    assert.equal(tabReferenceMenuTitle(), 'Copy DSH Chrome Use reference');
  } finally {
    delete globalThis.chrome;
  }
});

test('the menu is created with the tab context when the browser supports it', () => {
  const calls = [];
  globalThis.chrome = {
    runtime: { lastError: undefined },
    i18n: { getMessage: () => 'Copy DSH Chrome Use reference' },
    contextMenus: { create: (options) => { calls.push(options); } },
  };
  try {
    createTabReferenceMenu();
  } finally {
    delete globalThis.chrome;
  }
  assert.deepEqual(calls.map(options => options.contexts), [['tab']]);
  assert.equal(calls[0].id, TAB_REFERENCE_MENU_ID);
  assert.equal(calls[0].title, 'Copy DSH Chrome Use reference');
});

test('a browser without the tab context gets a page-level menu instead of a dead service worker', () => {
  const calls = [];
  globalThis.chrome = {
    runtime: { lastError: undefined },
    i18n: { getMessage: () => 'Copy DSH Chrome Use reference' },
    contextMenus: {
      create: (options) => {
        // Chrome 143 and older reject "tab" with a synchronous TypeError.
        if (options.contexts.includes('tab')) throw new TypeError("Error in invocation of contextMenus.create(...): Value must be one of action, all, page, selection, link, editable, image, video, audio, launcher, browser_action, page_action, frame.");
        calls.push(options);
      },
    },
  };
  try {
    createTabReferenceMenu();
  } finally {
    delete globalThis.chrome;
  }
  assert.deepEqual(calls.map(options => options.contexts), [['page']]);
});
