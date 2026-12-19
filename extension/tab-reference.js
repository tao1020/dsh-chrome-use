// The tab reference copied from Chrome's tab context menu. The @ source in
// src/mention.js serializes the same line, so a pasted reference and a picked
// chip reach the model in the same shape; test/tab-reference.test.js keeps the
// two formatters in sync.
import { t } from './i18n.js';

export const TAB_REFERENCE_MENU_ID = 'dsh-chrome-use-copy-reference';
export function tabReferenceMenuTitle() {
  return t('tabReferenceMenuTitle', undefined, 'Copy DSH Chrome Use reference');
}

// The offscreen document is the only MV3 context that can write to the system
// clipboard without a page or a user gesture of its own.
export const CLIPBOARD_MESSAGE = 'dsh-chrome-use:clipboard-write';
// Same document, read direction: chrome_paste asks it for the clipboard text
// instead of relying on the page's own clipboard permission.
export const CLIPBOARD_READ_MESSAGE = 'dsh-chrome-use:clipboard-read';
const OFFSCREEN_PAGE = 'offscreen.html';

function shorten(value, limit) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

function clipUrl(value) {
  const url = String(value ?? '');
  if (url === '') return '';
  return ` ${url.length > 300 ? `${url.slice(0, 299)}…` : url}`;
}

// Keep in sync with mentionSerializeText() in src/mention.js: tab id, title and
// URL on one line, then a Markdown rule that separates the reference from the
// user's own words.
export function tabReferenceText(tab) {
  const tabId = tab?.id;
  if (!Number.isSafeInteger(tabId) || tabId < 1) throw new Error('TAB_ID_INVALID: cannot copy a reference without a tab id');
  const title = shorten(tab.title, 120) || '未命名页面';
  return `[Chrome 标签页 #${tabId}] 《${title}》${clipUrl(tab.url)}\n\n---\n\n`;
}

let creatingOffscreen;

async function ensureOffscreenDocument() {
  const url = chrome.runtime.getURL(OFFSCREEN_PAGE);
  const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [url] });
  if (contexts.length) return;
  if (!creatingOffscreen) {
    creatingOffscreen = chrome.offscreen.createDocument({
      url: OFFSCREEN_PAGE,
      reasons: ['CLIPBOARD'],
      justification: 'Read and write the system clipboard for chrome_paste and the tab reference.',
    }).finally(() => { creatingOffscreen = undefined; });
  }
  await creatingOffscreen;
}

// The offscreen page answers through the same retry loop as the write path:
// createDocument() can resolve a tick before its listener is registered.
async function askOffscreen(message, failure) {
  await ensureOffscreenDocument();
  let lastError;
  for (let attempt = 0; attempt < 8; attempt++) {
    let response;
    try {
      response = await chrome.runtime.sendMessage(message);
    } catch (error) {
      lastError = error;
      await new Promise(resolve => setTimeout(resolve, 50));
      continue;
    }
    if (!response) {
      lastError = new Error(`${failure}: no response from the offscreen page`);
      await new Promise(resolve => setTimeout(resolve, 50));
      continue;
    }
    if (response.ok !== true) throw new Error(response.error || failure);
    return response;
  }
  throw lastError;
}

// Read the clipboard without ever exposing its text to the caller's output.
export function boundedClipboard(text) {
  if (typeof text !== 'string') throw new Error('CLIPBOARD_READ_FAILED: expected plain text');
  if (text.length > 65536) throw new Error('CLIPBOARD_TOO_LARGE: maximum 65536 UTF-16 units; no input sent');
  return text;
}

export async function readClipboardText() {
  try {
    const response = await askOffscreen({ type: CLIPBOARD_READ_MESSAGE }, 'CLIPBOARD_READ_FAILED');
    return boundedClipboard(response.text);
  } catch (error) {
    if (String(error?.message).startsWith('CLIPBOARD_TOO_LARGE:')) throw new Error('CLIPBOARD_TOO_LARGE: maximum 65536 UTF-16 units; no input sent');
    throw new Error('CLIPBOARD_READ_FAILED: unable to read clipboard text');
  }
}

export async function copyTabReference(tab) {
  const text = tabReferenceText(tab);
  await ensureOffscreenDocument();
  // createDocument() resolves when the document exists, which can be a tick
  // before offscreen.js has registered its listener. Retry the transport error
  // instead of failing a copy the user already asked for.
  let lastError;
  for (let attempt = 0; attempt < 8; attempt++) {
    let response;
    try {
      response = await chrome.runtime.sendMessage({ type: CLIPBOARD_MESSAGE, text });
    } catch (error) {
      lastError = error;
      await new Promise(resolve => setTimeout(resolve, 50));
      continue;
    }
    if (!response) {
      lastError = new Error('CLIPBOARD_WRITE_FAILED: no response from the offscreen page');
      await new Promise(resolve => setTimeout(resolve, 50));
      continue;
    }
    if (response.ok !== true) throw new Error(response.error || 'CLIPBOARD_WRITE_FAILED');
    return text;
  }
  throw lastError;
}

export function createTabReferenceMenu() {
  const create = (contexts) => chrome.contextMenus.create({
    id: TAB_REFERENCE_MENU_ID,
    title: tabReferenceMenuTitle(),
    contexts,
  }, () => {
    // The item survives service-worker restarts, so creating it again is
    // expected; reading lastError keeps that out of the extension console.
    void chrome.runtime.lastError;
  });
  try {
    // "tab" (right-click on the tab strip) only exists from Chrome 148.
    create(['tab']);
  } catch {
    // Older browsers throw on the unknown enum value, which used to abort the
    // service worker at startup. A page-level item keeps the copy action usable.
    create(['page']);
  }
}
