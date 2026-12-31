window.__ModuleLoader__.load({ id: 'dsh-chrome-use', factory: (require) => { const module = { exports: {} };
function parseStatus(value) {
  if (!value || typeof value.connected !== 'boolean' || !Number.isSafeInteger(value.tabCount) || value.tabCount < 0 || !(value.extensionVersion === null || typeof value.extensionVersion === 'string')) throw new Error('Invalid Chrome connection status');
  const status = { connected: value.connected, tabCount: value.tabCount, extensionVersion: value.extensionVersion };
  for (const field of ['port']) {
    if (value[field] === undefined) continue;
    if (!Number.isSafeInteger(value[field]) || value[field] < 1024 || value[field] > 65535) throw new Error(`Invalid Chrome connection ${field}`);
    status[field] = value[field];
  }
  return status;
}
// The @ menu lists tabs, so the payload is bounded: a page can set an arbitrary
// title, and a busy profile can hold hundreds of tabs.
const TAB_LIST_LIMIT = 200;
function parseTabs(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid Chrome tab list');
  if (typeof value.connected !== 'boolean' || !Array.isArray(value.tabs)) throw new Error('Invalid Chrome tab list');
  if (value.reason !== undefined && value.reason !== null && (typeof value.reason !== 'string' || value.reason.length > 300)) throw new Error('Invalid Chrome tab list reason');
  if (value.tabs.length > TAB_LIST_LIMIT) throw new Error('Chrome returned too many tabs');
  const tabs = value.tabs.map((tab) => {
    if (!tab || typeof tab !== 'object' || Array.isArray(tab)) throw new Error('Invalid Chrome tab');
    if (!Number.isSafeInteger(tab.tabId) || tab.tabId < 1) throw new Error('Invalid Chrome tab id');
    if (typeof tab.title !== 'string' || tab.title.length > 300) throw new Error('Invalid Chrome tab title');
    if (typeof tab.url !== 'string' || !/^https?:\/\//.test(tab.url) || tab.url.length > 4096) throw new Error('Invalid Chrome tab url');
    if (typeof tab.attached !== 'boolean') throw new Error('Invalid Chrome tab state');
    return { tabId: tab.tabId, title: tab.title, url: tab.url, attached: tab.attached };
  });
  return { connected: value.connected, tabs, reason: typeof value.reason === 'string' ? value.reason : null };
}
const PAIRING_CODE_RE = /^[0-9A-HJKMNP-TV-Z]{8}$/;
function parsePairing(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid pairing response');
  if (typeof value.code !== 'string' || !/^[0-9]{8}$/.test(value.code)) throw new Error('Invalid pairing code');
  if (value.pairingCode !== undefined) {
    if (typeof value.pairingCode !== 'string' || !PAIRING_CODE_RE.test(value.pairingCode) || !/[A-Z]/.test(value.pairingCode)) throw new Error('Invalid pairing code');
  }
  if (!Number.isSafeInteger(value.port) || value.port < 1 || value.port > 65535) throw new Error('Invalid pairing port');
  if (!Number.isSafeInteger(value.expiresInSeconds) || value.expiresInSeconds < 1 || value.expiresInSeconds > 3600) throw new Error('Invalid pairing lifetime');
  if (typeof value.instructions !== 'string' || value.instructions.length > 2000) throw new Error('Invalid pairing instructions');
  return { code: value.code, ...(value.pairingCode === undefined ? {} : { pairingCode: value.pairingCode }), port: value.port, expiresInSeconds: value.expiresInSeconds, instructions: value.instructions };
}
const statusCodec = { mode: 'strict', typeSymbol: 'dsh-chrome-use#ConnectionStatus', schema: { parse: parseStatus }, create: () => ({ parse: parseStatus }) };
const pairingCodec = { mode: 'strict', typeSymbol: 'dsh-chrome-use#PairingCode', schema: { parse: parsePairing }, create: () => ({ parse: parsePairing }) };
const tabListCodec = { mode: 'strict', typeSymbol: 'dsh-chrome-use#TabList', schema: { parse: parseTabs }, create: () => ({ parse: parseTabs }) };
const remote = {
  package: 'dsh-chrome-use',
  descriptors: [
    { id: 'dsh-chrome-use#chromeUseStatus/read', service: 'chromeUseStatus', namespace: 'chromeUseStatus', method: 'read', invocation: { kind: 'direct' }, parameters: [], result: statusCodec },
    { id: 'dsh-chrome-use#chromeUseStatus/pair', service: 'chromeUseStatus', namespace: 'chromeUseStatus', method: 'pair', invocation: { kind: 'direct' }, parameters: [], result: pairingCodec },
    { id: 'dsh-chrome-use#chromeUseStatus/list', service: 'chromeUseStatus', namespace: 'chromeUseStatus', method: 'list', invocation: { kind: 'direct' }, parameters: [], result: tabListCodec },
  ],
};

const repositoryUrl = 'https://github.com/tao1020/dsh-chrome-use';
const storeUrl = 'https://chromewebstore.google.com/detail/anobmlnjdeahldefeikjdmmnckphpdhc';
const releasesUrl = `${repositoryUrl}/releases`;

// Section order for the settings page. A user who is not connected needs the
// install and pairing steps before any status text; a connected user needs the
// status first. Keeping the order in one place makes the two cases testable.
function settingsSectionOrder(connected) {
  return connected ? ['status', 'install', 'update'] : ['install', 'pair', 'status', 'update'];
}

// Pure helpers for the @ tab source. scripts/build-client.mjs concatenates this
// file into the browser bundle, so it must not import anything.

// The menu calls candidates() on every keystroke and the bridge is single-flight,
// so one listing serves a short burst of keys instead of competing with tools.
const MENTION_TTL_MS = 2000;
const MENTION_LIMIT = 50;
const MENTION_PREFIX = 'dsh-chrome-use:';

// The input-trigger routes the chip's serializer by the source *name*, not by a
// separate id: `serializeReference` looks the owner up with `name === source`,
// so the value we insert MUST be this same string. Renaming it invalidates chips
// sitting in a saved draft.
const MENTION_SOURCE = 'Chrome 标签页';

function shorten(value, limit) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

function mentionRef(tabId) {
  return `${MENTION_PREFIX}${tabId}`;
}

function parseMentionRef(ref) {
  const match = /^dsh-chrome-use:([1-9][0-9]{0,15})$/.exec(String(ref ?? ''));
  return match ? Number(match[1]) : undefined;
}

function mentionLabel(tab, t = key => key) {
  return shorten(tab.title || tab.url || t('mentionTabLabel', { id: tab.tabId }), 80);
}

// One row per tab, plus a single explanatory row when there is nothing to pick.
// `value` is opaque to the menu; onPick parses it back. A hint row carries the
// text to insert, because picking it must not leave a dangling @ token.
function hintRow(name, description, hint, text, section) {
  return { name: shorten(name, 80), description, icon: 'session', section, value: JSON.stringify({ hint, text }) };
}

function mentionCandidates(value, query, t = key => key) {
  if (!value) return [];
  const section = t('mentionSection');
  if (!value.connected) {
    return [hintRow(t('mentionDisconnectedTitle'), t('mentionDisconnectedDesc'), 'disconnected', mentionHintText('disconnected', t), section)];
  }
  const needle = String(query ?? '').trim().toLowerCase();
  const matched = value.tabs.filter(tab => !needle || tab.title.toLowerCase().includes(needle) || tab.url.toLowerCase().includes(needle));
  if (!matched.length) {
    if (!value.tabs.length) {
      if (value.reason) return [hintRow(value.reason, t('mentionBusyDesc'), 'busy', t('mentionBusyText', { reason: value.reason }), section)];
      return [hintRow(t('mentionEmptyTitle'), t('mentionEmptyDesc'), 'empty', mentionHintText('empty', t), section)];
    }
    return [hintRow(t('mentionNoMatchTitle'), t('mentionNoMatchDesc'), 'nomatch', mentionHintText('nomatch', t), section)];
  }
  const rows = matched.slice(0, MENTION_LIMIT).map(tab => ({
    name: mentionLabel(tab, t),
    description: tab.attached ? t('mentionDebugging', { url: tab.url }) : tab.url,
    icon: 'session',
    section,
    value: JSON.stringify({ tabId: tab.tabId, title: tab.title, url: tab.url }),
  }));
  if (matched.length > MENTION_LIMIT) rows.push(hintRow(t('mentionMoreTitle', { count: matched.length - MENTION_LIMIT }), t('mentionMoreDesc'), 'more', undefined, section));
  return rows;
}

// Fallback text for a hint row that carries none.
function mentionHintText(hint, t = key => key) {
  if (hint === 'disconnected') return t('mentionDisconnectedHint');
  if (hint === 'nomatch') return t('mentionNoMatchHint');
  if (hint === 'busy') return t('mentionBusyHint');
  return t('mentionEmptyHint');
}

// This text replaces the chip in the sent message. It stays terse — the tab id
// the tools need, plus the title and URL for orientation — and ends with a
// Markdown rule so the user's own words sit in their own paragraph instead of
// running into a generated sentence. The blank line before `---` matters: a
// paragraph directly above a rule line becomes a setext heading. The rules this
// used to spell out live in the skill and the tool descriptions.
function mentionSerializeText(tabId, tab) {
  const line = tab
    ? `[Chrome 标签页 #${tabId}] 《${shorten(tab.title, 120) || '未命名页面'}》${clipUrl(tab.url)}`
    : `[Chrome 标签页 #${tabId}]`;
  return `${line}\n\n---\n\n`;
}

function clipUrl(value) {
  const url = String(value ?? '');
  if (url === '') return '';
  return ` ${url.length > 300 ? `${url.slice(0, 299)}…` : url}`;
}

const RELEASE_TEXT_ZH = {
  updateBadVersion: '无法识别版本号',
  updateNoRelease: '暂时没有正式发布的版本。',
  updateHttpFailed: '检查失败（HTTP {status}），请稍后重试或查看发布页面。',
  updateTooLarge: '版本信息过大，请查看发布页面。',
  updateNoStable: '未找到稳定版本',
  updateFound: '发现新版本 {version}',
  updateLatest: '当前已是最新版本（{current}）',
  updateTimeout: '检查更新超时，请重试。',
};
function releaseText(key, params = {}) {
  const template = RELEASE_TEXT_ZH[key] ?? key;
  return template.replace(/\{(\w+)\}/g, (match, name) => name in params ? String(params[name]) : match);
}
function newerVersion(latest, current, t = releaseText) {
  const parse = value => /^\d+\.\d+\.\d+$/.test(value) ? value.split('.').map(Number) : null;
  const a = parse(latest), b = parse(current);
  if (!a || !b) throw new Error(t('updateBadVersion'));
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}
async function checkRelease(current, fetcher = fetch, t = releaseText) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetcher('https://api.github.com/repos/tao1020/dsh-chrome-use/releases/latest', { signal: controller.signal, credentials: 'omit', redirect: 'error', headers: { Accept: 'application/vnd.github+json' } });
    if (response.status === 404) return { message: t('updateNoRelease') };
    if (!response.ok) throw new Error(t('updateHttpFailed', { status: response.status }));
    const text = await response.text();
    if (text.length > 262144) throw new Error(t('updateTooLarge'));
    let release;
    try { release = JSON.parse(text); }
    catch (cause) { throw new Error(t('updateBadVersion'), { cause }); }
    if (typeof release?.tag_name !== 'string') throw new Error(t('updateBadVersion'));
    const version = release.tag_name.replace(/^release-v/, '');
    if (release.draft || release.prerelease) throw new Error(t('updateNoStable'));
    return { message: newerVersion(version, current, t) ? t('updateFound', { version }) : t('updateLatest', { current }), version };
  } catch (error) {
    if (controller.signal.aborted) throw new Error(t('updateTimeout'));
    throw error;
  } finally { clearTimeout(timer); }
}

const packageVersion = "0.35.0";
// Wrapped by scripts/build-client.mjs for the Harness browser module loader.
const React = require('react');
const { createElement: h, useState, useEffect, useRef } = React;

// Visible UI copy follows the Harness client locale. English is the fallback
// language in the Harness locale service, so any locale other than Chinese
// reads the English dictionary.
const SETTINGS_LOCALE_NS = 'dsh-chrome-use';
const TEXTS_ZH = {
  queryTimeout: '查询超时，请确认 Harness 服务正常后重试。',
  statusReadFailed: '无法读取连接状态：[{code}] {message}',
  harnessRejectedQuery: 'Harness 拒绝了查询',
  pairingNoResult: 'Harness 没有返回配对结果',
  errorWithCode: '[{code}] {message}',
  harnessRejectedPairing: 'Harness 拒绝了配对请求',
  pairAlreadyConnected: 'Chrome 已连接，无需新的配对码。如需重新配对，请先在扩展弹窗中点击“断开全部连接”。',
  pairBridgeStopped: 'Harness 插件已停止，请重启 Harness 后再试。',
  pairFailed: '生成配对码失败：{message}',
  copyFailed: '复制失败，请手动抄写配对码。',
  statusChecking: '正在查询 Chrome 连接…',
  statusUnavailable: '无法读取连接状态',
  statusConnected: '已连接 Chrome',
  statusDisconnected: '未连接 Chrome',
  hintWaitingHarness: '正在等待 Harness 返回扩展状态。',
  hintConnected: '扩展已连上本机端口 {port}，可以直接读取标签页。',
  hintWaitingExtension: '正在等待扩展连接，配对成功后本页会自动更新。',
  hintGetStarted: '完成下面的两步即可连接，或点右侧按钮重新查询。',
  sectionStatus: '连接状态',
  refreshing: '刷新中…',
  refresh: '刷新状态',
  extensionVersion: '扩展版本',
  unknown: '未知',
  debuggedTabs: '调试中的标签页',
  localPort: '本机端口',
  rePairNote: '需要重新配对时，先在扩展弹窗点“断开全部连接”，再回到这里生成新配对码。',
  sectionInstall: '安装 Chrome 扩展',
  installBody: '从 Chrome 应用商店安装。之后的版本由 Chrome 自动更新，不用下载文件，也不用开启开发者模式。',
  openStore: '打开 Chrome 应用商店',
  sectionPair: '配对 Chrome 扩展',
  pairBody: '生成 8 位配对码，在 Chrome 工具栏打开扩展粘贴即可。配对码自带端口，10 分钟内有效；重新生成会让旧码立即失效。',
  generating: '正在生成…',
  generateCode: '生成配对码',
  pairCode: '配对码',
  copied: '已复制',
  copy: '复制',
  expired: '已过期',
  remaining: '剩余 {countdown}',
  regenerate: '重新生成',
  another: '换一个',
  pairExpiredNote: '配对码已过期，点“重新生成”拿一个新的。',
  legacySummary: '旧版扩展（仅 18791 可用）',
  legacyNote: '旧版扩展只认纯数字兼容码，并且固定走 18791：{code}',
  pairHelpNote: '按钮不可用时，也可以在对话里让 Harness 调用 chrome_pair，拿到的是同一种临时码。',
  sectionUpdate: '版本更新',
  pluginVersionLabel: '当前 Harness 插件版本',
  checkingUpdates: '正在检查…',
  checkUpdates: '检查更新',
  updateHint: '检查时向 GitHub 查询最新正式 Release，只发送一次版本查询。',
  updateFootnote: 'Chrome 扩展跟商店自动更新，也可以在 chrome://extensions 手动检查；Harness 插件从插件管理入口更新。',
  releaseNotes: '发布记录',
  lede: '让 Harness 直接读写你正在浏览的 Chrome 标签页',
  starProject: 'Star 项目 ⭐',
  tabsNoResult: 'Harness 没有返回标签页列表',
  harnessRejectedTabs: 'Harness 拒绝了标签页查询',
  mentionSection: 'Chrome 标签页',
  mentionDisconnectedTitle: 'Chrome 扩展没有连接',
  mentionDisconnectedDesc: '在 dsh-chrome-use 设置页生成配对码，再在扩展弹窗里连接',
  mentionDisconnectedHint: 'Chrome 扩展没有连接：请先在 dsh-chrome-use 设置页生成配对码，再在 Chrome 工具栏打开扩展粘贴并连接。',
  mentionBusyDesc: '稍等一下再打开 @ 菜单',
  mentionBusyText: '{reason}。稍等一下再试。',
  mentionBusyHint: '浏览器正忙，稍等一下再打开 @ 菜单。',
  mentionEmptyTitle: 'Chrome 里没有可操作的标签页',
  mentionEmptyDesc: '先在 Chrome 里打开要操作的网页',
  mentionEmptyHint: '没有可以 @ 的 Chrome 标签页：先在 Chrome 里打开要操作的网页，或换个关键词再试。',
  mentionNoMatchTitle: '没有匹配的标签页',
  mentionNoMatchDesc: '换个关键词再试',
  mentionNoMatchHint: '没有匹配这个关键词的 Chrome 标签页：换个关键词再试，或者先在 Chrome 里切到要操作的页面。',
  mentionDebugging: '{url} · 正在调试',
  mentionMoreTitle: '还有 {count} 个标签页没显示',
  mentionMoreDesc: '继续输入可以缩小范围',
  mentionTabLabel: '标签页 #{id}',
  mentionReadFailed: '无法读取 Chrome 标签页',
  updateBadVersion: '无法识别版本号',
  updateNoRelease: '暂时没有正式发布的版本。',
  updateHttpFailed: '检查失败（HTTP {status}），请稍后重试或查看发布页面。',
  updateTooLarge: '版本信息过大，请查看发布页面。',
  updateNoStable: '未找到稳定版本',
  updateFound: '发现新版本 {version}',
  updateLatest: '当前已是最新版本（{current}）',
  updateTimeout: '检查更新超时，请重试。',
};
const TEXTS_EN = {
  queryTimeout: 'The query timed out. Check that the Harness service is running and try again.',
  statusReadFailed: "Couldn't read connection status: [{code}] {message}",
  harnessRejectedQuery: 'Harness rejected the query',
  pairingNoResult: 'Harness returned no pairing result',
  errorWithCode: '[{code}] {message}',
  harnessRejectedPairing: 'Harness rejected the pairing request',
  pairAlreadyConnected: 'Chrome is already connected, so no new pairing code is needed. To pair again, click “Disconnect all” in the extension popup first.',
  pairBridgeStopped: 'The Harness plugin has stopped. Restart Harness and try again.',
  pairFailed: 'Failed to generate a pairing code: {message}',
  copyFailed: 'Copy failed. Copy the pairing code manually.',
  statusChecking: 'Checking the Chrome connection…',
  statusUnavailable: "Couldn't read connection status",
  statusConnected: 'Chrome connected',
  statusDisconnected: 'Chrome not connected',
  hintWaitingHarness: 'Waiting for Harness to return the extension status.',
  hintConnected: 'The extension is connected to local port {port}; tabs can be read directly.',
  hintWaitingExtension: 'Waiting for the extension to connect. This page updates automatically after pairing succeeds.',
  hintGetStarted: 'Complete the two steps below to connect, or click the button on the right to check again.',
  sectionStatus: 'Connection status',
  refreshing: 'Refreshing…',
  refresh: 'Refresh status',
  extensionVersion: 'Extension version',
  unknown: 'Unknown',
  debuggedTabs: 'Tabs being debugged',
  localPort: 'Local port',
  rePairNote: 'To pair again, click “Disconnect all” in the extension popup first, then come back here to generate a new pairing code.',
  sectionInstall: 'Install the Chrome extension',
  installBody: 'Install from the Chrome Web Store. Chrome updates future versions automatically—no file downloads or developer mode needed.',
  openStore: 'Open Chrome Web Store',
  sectionPair: 'Pair the Chrome extension',
  pairBody: 'Generate an 8-character pairing code and paste it into the extension from the Chrome toolbar. The code carries its own port and is valid for 10 minutes; generating a new one invalidates the old code immediately.',
  generating: 'Generating…',
  generateCode: 'Generate pairing code',
  pairCode: 'Pairing code',
  copied: 'Copied',
  copy: 'Copy',
  expired: 'Expired',
  remaining: 'Remaining {countdown}',
  regenerate: 'Regenerate',
  another: 'New code',
  pairExpiredNote: 'The pairing code expired. Click “Regenerate” to get a new one.',
  legacySummary: 'Legacy extension (works only on 18791)',
  legacyNote: 'The legacy extension accepts only the numeric compatibility code and always uses port 18791: {code}',
  pairHelpNote: 'If the button is unavailable, you can also ask Harness in a conversation to call chrome_pair to get the same kind of temporary code.',
  sectionUpdate: 'Updates',
  pluginVersionLabel: 'Current Harness plugin version',
  checkingUpdates: 'Checking…',
  checkUpdates: 'Check for updates',
  updateHint: 'When checked, asks GitHub for the latest stable Release once.',
  updateFootnote: 'The Chrome extension updates automatically through the store, or you can check manually at chrome://extensions; update the Harness plugin from the plugin manager.',
  releaseNotes: 'Release notes',
  lede: "Let Harness read and control the Chrome tabs you're browsing",
  starProject: 'Star on GitHub ⭐',
  tabsNoResult: 'Harness returned no tab list',
  harnessRejectedTabs: 'Harness rejected the tab list query',
  mentionSection: 'Chrome tabs',
  mentionDisconnectedTitle: 'Chrome extension is not connected',
  mentionDisconnectedDesc: 'Generate a pairing code on the dsh-chrome-use settings page, then connect in the extension popup',
  mentionDisconnectedHint: 'Chrome extension is not connected: generate a pairing code on the dsh-chrome-use settings page, then open the extension from the Chrome toolbar, paste it, and connect.',
  mentionBusyDesc: 'Wait a moment before opening the @ menu again',
  mentionBusyText: '{reason}. Wait a moment and try again.',
  mentionBusyHint: 'The browser is busy. Wait a moment and open the @ menu again.',
  mentionEmptyTitle: 'No operable tabs in Chrome',
  mentionEmptyDesc: 'Open the page you want to work with in Chrome first',
  mentionEmptyHint: 'No Chrome tabs available to @: open the page you want in Chrome first, or try a different keyword.',
  mentionNoMatchTitle: 'No matching tabs',
  mentionNoMatchDesc: 'Try a different keyword',
  mentionNoMatchHint: 'No Chrome tab matches this keyword: try another keyword, or switch to the page you want in Chrome first.',
  mentionDebugging: '{url} · Debugging',
  mentionMoreTitle: '{count} more tabs not shown',
  mentionMoreDesc: 'Keep typing to narrow the results',
  mentionTabLabel: 'Tab #{id}',
  mentionReadFailed: "Couldn't read Chrome tabs",
  updateBadVersion: 'Unrecognized version number',
  updateNoRelease: 'No stable release has been published yet.',
  updateHttpFailed: 'Update check failed (HTTP {status}). Try again later or check the release page.',
  updateTooLarge: 'The release information is too large. Check the release page.',
  updateNoStable: 'No stable version found',
  updateFound: 'New version available: {version}',
  updateLatest: "You're on the latest version ({current})",
  updateTimeout: 'The update check timed out. Try again.',
};
function formatText(dict, key, params) {
  const template = Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : key;
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, name) => name in params ? String(params[name]) : match);
}
const zhText = (key, params) => formatText(TEXTS_ZH, key, params);

/*
 * The settings page borrows the Harness design tokens (--dsw-*) instead of
 * hard-coded colours: they already flip with body[data-ds-dark-theme], so one
 * sheet covers both themes. Hover, focus and state rules live here rather than
 * in inline objects, which is what made the first version look like raw HTML.
 */
const SETTINGS_CSS_ID = 'dsh-chrome-use-settings-css';
const SETTINGS_CSS = `
.dcu-root {
  display: flex;
  flex-direction: column;
  gap: 24px;
  width: 100%;
  min-width: 0;
  padding: 8px 0 4px;
  color: var(--dsw-alias-label-primary, #0f1115);
  font-family: var(--dsw-font-family, inherit);
}

.dcu-root.dcu-embedded {
  padding-top: 0;
}

.dcu-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: -4px;
}

.dcu-titles {
  min-width: 0;
}

.dcu-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.dcu-title {
  margin: 0;
  font-size: 18px;
  line-height: 28px;
  font-weight: 500;
}

.dcu-version {
  flex: none;
  padding: 1px 6px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #0f1115) 5%, transparent);
  color: var(--dsw-alias-label-tertiary, rgba(15, 17, 21, 0.5));
  font-family: var(--ds-font-family-code, ui-monospace, monospace);
  font-size: 11px;
  line-height: 16px;
  letter-spacing: 0.02em;
}

.dcu-lede {
  margin: 2px 0 0;
  font-size: 13px;
  line-height: 20px;
  color: var(--dsw-alias-label-tertiary, rgba(15, 17, 21, 0.5));
}

.dcu-star {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 10px;
  border-radius: var(--dsw-radius-sm, 8px);
  box-shadow: inset 0 0 0 0.5px var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.1));
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary, rgba(15, 17, 21, 0.65));
  text-decoration: none;
  white-space: nowrap;
  transition: background-color 0.1s ease, color 0.1s ease;
}

.dcu-star:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(38, 49, 72, 0.06));
  color: var(--dsw-alias-label-primary, #0f1115);
}

.dcu-star:focus-visible {
  outline: 2px solid var(--dsw-alias-link, #4176e6);
  outline-offset: 2px;
}

.dcu-group {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}

.dcu-group-head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.dcu-step {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  box-sizing: border-box;
  border-radius: 50%;
  border: 0.5px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.12));
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #0f1115) 4%, transparent);
  font-size: 11px;
  line-height: 1;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-secondary, rgba(15, 17, 21, 0.65));
}

.dcu-group-title {
  margin: 0;
  font-size: 13px;
  line-height: 22px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary, #0f1115);
}

.dcu-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
  padding: 14px 16px;
  box-sizing: border-box;
  border: 0.5px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l4, rgba(0, 0, 0, 0.16)));
  border-radius: var(--dsw-radius-lg, 16px);
  background: var(--dsw-alias-settings-card-fill, var(--dsw-alias-bg-layer-2, #fff));
}

.dcu-body {
  margin: 0;
  font-size: 13px;
  line-height: 20px;
  color: var(--dsw-alias-label-secondary, rgba(15, 17, 21, 0.7));
}

.dcu-note {
  margin: 0;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary, rgba(15, 17, 21, 0.5));
}

.dcu-mono {
  font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-variant-numeric: tabular-nums;
}

.dcu-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.dcu-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 36px;
  padding: 0 14px;
  box-sizing: border-box;
  border: none;
  border-radius: var(--dsw-radius-md, 12px);
  background: transparent;
  color: var(--dsw-alias-label-primary, #0f1115);
  font-family: inherit;
  font-size: 14px;
  line-height: 22px;
  text-decoration: none;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 0.1s ease;
}

.dcu-btn:disabled {
  cursor: not-allowed;
  opacity: 0.4;
}

.dcu-btn:focus-visible,
.dcu-root a:focus-visible {
  outline: 2px solid var(--dsw-alias-link, #4176e6);
  outline-offset: 2px;
}

.dcu-btn-sm {
  height: 28px;
  padding: 0 10px;
  border-radius: var(--dsw-radius-sm, 8px);
  font-size: 12px;
  line-height: 18px;
}

.dcu-btn-primary {
  background: var(--dsw-alias-button-primary-fill, #0f1115);
  color: var(--dsw-alias-label-primary-foreground, #fff);
}

.dcu-btn-primary:hover:not(:disabled) {
  background: var(--dsw-alias-button-primary-hover, #35363a);
}

.dcu-btn-outline {
  box-shadow: inset 0 0 0 0.5px var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.12));
}

.dcu-btn-outline:hover:not(:disabled),
.dcu-btn-ghost:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover, rgba(38, 49, 72, 0.06));
}

.dcu-btn-ghost:active:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-active, rgba(38, 49, 72, 0.1));
}

.dcu-status {
  --dcu-dot: var(--dsw-alias-label-tertiary, rgba(15, 17, 21, 0.45));
  --dcu-dot-ring: transparent;
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.dcu-status[data-state='on'] {
  --dcu-dot: var(--dsw-alias-state-success-primary, #22c55e);
  --dcu-dot-ring: var(--dsw-alias-state-success-tertiary, rgba(34, 197, 94, 0.16));
}

.dcu-status[data-state='wait'] {
  --dcu-dot: var(--dsw-alias-state-warn-primary, #f59e0b);
  --dcu-dot-ring: var(--dsw-alias-state-warn-tertiary, rgba(245, 158, 11, 0.16));
}

.dcu-status[data-state='fail'] {
  --dcu-dot: var(--dsw-alias-state-error-primary, #ec1313);
  --dcu-dot-ring: transparent;
}

.dcu-dot {
  flex: none;
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--dcu-dot);
  box-shadow: 0 0 0 4px var(--dcu-dot-ring);
}

.dcu-status[data-state='wait'] .dcu-dot {
  animation: dcu-pulse 1.8s ease-in-out infinite;
}

@keyframes dcu-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.45; }
}

.dcu-status-text {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.dcu-status-value {
  margin: 0;
  font-size: 14px;
  line-height: 22px;
  font-weight: 500;
}

.dcu-status-hint {
  margin: 0;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary, rgba(15, 17, 21, 0.5));
}

.dcu-status .dcu-btn {
  margin-left: auto;
}

.dcu-meta {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  margin: 0;
  padding-top: 12px;
  border-top: 0.5px solid var(--dsw-alias-border-l2, rgba(0, 0, 0, 0.1));
}

.dcu-meta-cell {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.dcu-meta-term {
  font-size: 11px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary, rgba(15, 17, 21, 0.5));
}

.dcu-meta-value {
  margin: 0;
  font-size: 12px;
  line-height: 18px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dcu-code {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px;
  box-sizing: border-box;
  border-radius: var(--dsw-radius-md, 12px);
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #0f1115) 4%, transparent);
  animation: dcu-in 0.16s ease-out;
}

@keyframes dcu-in {
  from { opacity: 0; transform: translateY(-2px); }
  to { opacity: 1; transform: none; }
}

.dcu-code-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.dcu-code-label {
  font-size: 11px;
  line-height: 16px;
  letter-spacing: 0.04em;
  color: var(--dsw-alias-label-tertiary, rgba(15, 17, 21, 0.5));
}

.dcu-code-value {
  font-family: var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 26px;
  line-height: 34px;
  font-weight: 600;
  letter-spacing: 0.12em;
  font-variant-numeric: tabular-nums;
  user-select: all;
}

.dcu-code-foot {
  display: flex;
  align-items: center;
  gap: 10px;
}

.dcu-progress {
  flex: 1;
  min-width: 40px;
  height: 3px;
  border-radius: 2px;
  overflow: hidden;
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #0f1115) 10%, transparent);
}

.dcu-progress > span {
  display: block;
  height: 100%;
  border-radius: 2px;
  background: var(--dsw-alias-label-secondary, rgba(15, 17, 21, 0.55));
  transition: width 0.9s linear;
}

.dcu-countdown {
  font-size: 12px;
  line-height: 18px;
  font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-tertiary, rgba(15, 17, 21, 0.5));
}

.dcu-code[data-expired='true'] .dcu-code-value {
  color: var(--dsw-alias-label-tertiary, rgba(15, 17, 21, 0.5));
  text-decoration: line-through;
}

.dcu-alert {
  margin: 0;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-state-error-primary, #ec1313);
}

.dcu-update-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.dcu-update-text {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.dcu-footnote {
  margin: 0;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary, rgba(15, 17, 21, 0.5));
}

.dcu-footnote a {
  color: var(--dsw-alias-link, #4176e6);
  text-decoration: none;
  text-underline-offset: 2px;
}

.dcu-footnote a:hover {
  text-decoration: underline;
}

.dcu-details {
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary, rgba(15, 17, 21, 0.5));
}

.dcu-details summary {
  width: fit-content;
  cursor: pointer;
  border-radius: 4px;
}

.dcu-details summary:focus-visible {
  outline: 2px solid var(--dsw-alias-link, #4176e6);
  outline-offset: 2px;
}

.dcu-details p {
  margin: 6px 0 0;
}

@media (max-width: 560px) {
  .dcu-head {
    flex-direction: column;
    gap: 8px;
  }

  .dcu-meta {
    grid-template-columns: minmax(0, 1fr);
    gap: 6px;
  }

  .dcu-update-row {
    flex-direction: column;
  }
}

@media (prefers-reduced-motion: reduce) {
  .dcu-code,
  .dcu-status[data-state='wait'] .dcu-dot {
    animation: none;
  }

  .dcu-progress > span {
    transition: none;
  }
}
`;

/** Install the sheet once, and refresh its text when a reload ships new CSS. */
function ensureSettingsStyles() {
  if (typeof document === 'undefined' || !document.head) return;
  let sheet = document.getElementById(SETTINGS_CSS_ID);
  if (!sheet) {
    sheet = document.createElement('style');
    sheet.id = SETTINGS_CSS_ID;
    document.head.appendChild(sheet);
  }
  if (sheet.textContent !== SETTINGS_CSS) sheet.textContent = SETTINGS_CSS;
}

const classNames = (...names) => names.filter(Boolean).join(' ');

/** One titled block; `step` draws the onboarding number beside the heading. */
function SettingsGroup({ section, step, title, children }) {
  return h('section', { className: 'dcu-group', 'data-section': section },
    h('div', { className: 'dcu-group-head' },
      step ? h('span', { className: 'dcu-step', 'aria-hidden': 'true' }, String(step)) : null,
      h('h3', { className: 'dcu-group-title' }, title)),
    children);
}

/** An action row: `kind` picks the visible weight, `tag` picks a button or a link. */
function actionRow(kind, size, items) {
  return h('div', { className: 'dcu-actions' }, items.map(({ tag, ...props }) => h(tag === 'a' ? 'a' : 'button', {
    ...props,
    className: classNames('dcu-btn', kind && `dcu-btn-${kind}`, size && `dcu-btn-${size}`),
  })));
}

function StatusPage({ read, pair, t = zhText, embedded = false }) {
  const [state, setState] = useState({ loading: true });
  const [pairing, setPairing] = useState({});
  const [update, setUpdate] = useState({});
  const [now, setNow] = useState(() => Date.now());
  const alive = useRef(true);
  const generation = useRef(0);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  ensureSettingsStyles();
  async function checkUpdates() {
    setUpdate({ loading: true });
    try { const result = await checkRelease(packageVersion, fetch, t); if (alive.current) setUpdate(result); }
    catch (error) { if (alive.current) setUpdate({ message: error.message }); }
  }
  const link = (url, text) => h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, text);
  async function refresh() {
    const id = ++generation.current;
    setState(previous => ({ ...previous, loading: true }));
    let timer;
    try {
      const result = await Promise.race([read(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(t('queryTimeout'))), 5000); })]);
      if (!result.ok) {
        const failure = result.error ?? {};
        throw new Error(t('statusReadFailed', { code: failure.code ?? 'unknown', message: failure.message ?? t('harnessRejectedQuery') }));
      }
      const value = parseStatus(result.value);
      if (id === generation.current) setState({ value });
      if (value.connected && alive.current) setPairing({});
    } catch (error) {
      if (id === generation.current) setState(previous => ({ ...previous, loading: false, error: error.message }));
    } finally { clearTimeout(timer); }
  }
  useEffect(() => { refresh(); return () => { generation.current++; }; }, [read]);
  async function requestPairing() {
    setPairing({ loading: true });
    try {
      const result = await pair();
      if (!result) throw new Error(t('pairingNoResult'));
      if (!result.ok) {
        const failure = result.error ?? {};
        throw new Error(t('errorWithCode', { code: failure.code ?? 'unknown', message: failure.message ?? t('harnessRejectedPairing') }));
      }
      const value = parsePairing(result.value);
      const stamp = Date.now();
      if (!alive.current) return;
      setNow(stamp);
      const lifetime = Math.max(1, value.expiresInSeconds) * 1000;
      setPairing({ code: value.pairingCode ?? value.code, pairingCode: value.pairingCode, legacyCode: value.code, port: value.port, expiresAt: stamp + lifetime, lifetime });
    } catch (error) {
      if (!alive.current) return;
      const message = String(error && error.message ? error.message : error);
      setPairing({ error: message.includes('ALREADY_CONNECTED') ? t('pairAlreadyConnected') : message.includes('BRIDGE_STOPPED') ? t('pairBridgeStopped') : t('pairFailed', { message }) });
    }
  }
  async function copyCode() {
    try { await navigator.clipboard.writeText(pairing.code); setPairing(previous => ({ ...previous, copied: true })); }
    catch (error) { setPairing(previous => ({ ...previous, error: t('copyFailed') })); }
  }
  useEffect(() => {
    if (!pairing.expiresAt) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [pairing.expiresAt]);
  // Poll the connection while a code is live so the page flips to "connected" without a manual refresh.
  useEffect(() => {
    if (!pairing.expiresAt || state.value && state.value.connected) return;
    const timer = setInterval(() => { if (Date.now() < pairing.expiresAt) refresh(); }, 2500);
    return () => clearInterval(timer);
  }, [pairing.expiresAt, state.value && state.value.connected]);
  const value = state.value;
  const connected = Boolean(value && value.connected);
  const remaining = pairing.expiresAt ? Math.max(0, Math.ceil((pairing.expiresAt - now) / 1000)) : 0;
  const expired = Boolean(pairing.expiresAt) && remaining === 0;
  const countdown = `${String(Math.floor(remaining / 60)).padStart(2, '0')}:${String(remaining % 60).padStart(2, '0')}`;
  const waiting = Boolean(pairing.expiresAt) && !expired && !connected;

  // State line: one sentence for what the page just learned, one for what to do.
  // A live code means the page is polling for the extension: that is waiting,
  // not offline, so the dot turns amber instead of grey.
  const stateName = state.loading && !value ? 'wait' : state.error && !value ? 'fail' : connected ? 'on' : waiting ? 'wait' : 'off';
  const statusValue = state.loading && !value ? t('statusChecking')
    : state.error && !value ? t('statusUnavailable')
      : connected ? t('statusConnected')
        : t('statusDisconnected');
  const statusHint = state.error && !value ? state.error
    : state.loading && !value ? t('hintWaitingHarness')
      : connected ? t('hintConnected', { port: value?.port ?? '—' })
        : waiting ? t('hintWaitingExtension')
          : t('hintGetStarted');

  const statusBlock = h(SettingsGroup, { key: 'status', section: 'status', title: t('sectionStatus') },
    h('div', { className: 'dcu-card' },
      h('div', { className: 'dcu-status', 'data-state': stateName },
        h('span', { className: 'dcu-dot', 'aria-hidden': 'true' }),
        h('div', { className: 'dcu-status-text' },
          h('p', { className: 'dcu-status-value', role: 'status' }, statusValue),
          h('p', { className: 'dcu-status-hint' }, statusHint)),
        h('button', { className: 'dcu-btn dcu-btn-sm dcu-btn-outline', onClick: refresh, disabled: state.loading },
          state.loading ? t('refreshing') : t('refresh'))),
      value && h('dl', { className: 'dcu-meta' },
        h('div', { className: 'dcu-meta-cell' },
          h('dt', { className: 'dcu-meta-term' }, t('extensionVersion')),
          h('dd', { className: 'dcu-meta-value dcu-mono' }, value.extensionVersion || t('unknown'))),
        h('div', { className: 'dcu-meta-cell' },
          h('dt', { className: 'dcu-meta-term' }, t('debuggedTabs')),
          h('dd', { className: 'dcu-meta-value dcu-mono' }, String(value.tabCount))),
        h('div', { className: 'dcu-meta-cell' },
          h('dt', { className: 'dcu-meta-term' }, t('localPort')),
          h('dd', { className: 'dcu-meta-value dcu-mono' }, value.port ? String(value.port) : '—')))),
    connected && h('p', { className: 'dcu-note' }, t('rePairNote')));

  // The number is onboarding only: once Chrome is connected there is no second
  // step on this page, so a "1" beside the heading would promise one.
  const installBlock = h(SettingsGroup, { key: 'install', section: 'install', step: connected ? 0 : 1, title: t('sectionInstall') },
    h('div', { className: 'dcu-card' },
      h('p', { className: 'dcu-body' }, t('installBody')),
      actionRow('outline', null, [
        { tag: 'a', href: storeUrl, target: '_blank', rel: 'noopener noreferrer', children: t('openStore') },
      ])));

  const prettyCode = pairing.code && /^[A-Za-z0-9]{8}$/.test(pairing.code)
    ? `${pairing.code.slice(0, 4)} ${pairing.code.slice(4)}`
    : pairing.code;
  const progress = pairing.expiresAt && pairing.lifetime
    ? Math.max(0, Math.min(100, (remaining * 1000 / pairing.lifetime) * 100))
    : 0;

  const pairBlock = h(SettingsGroup, { key: 'pair', section: 'pair', step: 2, title: t('sectionPair') },
    h('div', { className: 'dcu-card' },
      h('p', { className: 'dcu-body' }, t('pairBody')),
      !pairing.code && actionRow('primary', null, [
        { onClick: requestPairing, disabled: pairing.loading, children: pairing.loading ? t('generating') : t('generateCode') },
      ]),
      pairing.error && h('p', { className: 'dcu-alert', role: 'alert' }, pairing.error),
      pairing.code && h('div', { className: 'dcu-code', 'data-expired': String(expired) },
        h('div', { className: 'dcu-code-head' },
          h('span', { className: 'dcu-code-label' }, t('pairCode')),
          h('button', { className: 'dcu-btn dcu-btn-sm dcu-btn-ghost', onClick: copyCode, disabled: expired },
            pairing.copied ? t('copied') : t('copy'))),
        h('code', { className: 'dcu-code-value', 'aria-label': t('pairCode') }, prettyCode),
        h('div', { className: 'dcu-code-foot' },
          h('span', { className: 'dcu-progress', role: 'presentation' }, h('span', { style: { width: `${progress}%` } })),
          h('span', { className: 'dcu-countdown' }, expired ? t('expired') : t('remaining', { countdown })),
          h('button', { className: 'dcu-btn dcu-btn-sm dcu-btn-ghost', onClick: requestPairing, disabled: pairing.loading },
            expired ? t('regenerate') : t('another')))),
      expired && h('p', { className: 'dcu-note', role: 'status' }, t('pairExpiredNote')),
      pairing.pairingCode && pairing.port === 18791 && h('details', { className: 'dcu-details' },
        h('summary', null, t('legacySummary')),
        h('p', null, t('legacyNote', { code: pairing.legacyCode }))),
      h('p', { className: 'dcu-note' }, t('pairHelpNote'))));

  const updateBlock = h(SettingsGroup, { key: 'update', section: 'update', title: t('sectionUpdate') },
    h('div', { className: 'dcu-card' },
      h('div', { className: 'dcu-update-row' },
        h('div', { className: 'dcu-update-text' },
          h('p', { className: 'dcu-body' }, t('pluginVersionLabel'), ' ', h('span', { className: 'dcu-mono' }, packageVersion)),
          h('p', { className: 'dcu-note', role: 'status' }, update.message || t('updateHint'))),
        h('button', { className: 'dcu-btn dcu-btn-sm dcu-btn-outline', onClick: checkUpdates, disabled: update.loading },
          update.loading ? t('checkingUpdates') : t('checkUpdates'))),
      h('p', { className: 'dcu-footnote' },
        t('updateFootnote'),
        ' ',
        link(releasesUrl, t('releaseNotes')))));

  const blocks = { status: statusBlock, pair: pairBlock, install: installBlock, update: updateBlock };
  return h('section', { className: classNames('dcu-root', embedded && 'dcu-embedded'), 'aria-label': 'dsh-chrome-use' },
    embedded ? null : h('header', { className: 'dcu-head' },
      h('div', { className: 'dcu-titles' },
        h('div', { className: 'dcu-title-row' },
          h('h2', { className: 'dcu-title' }, 'dsh-chrome-use'),
          h('span', { className: 'dcu-version', title: t('pluginVersionLabel') }, `v${packageVersion}`)),
        h('p', { className: 'dcu-lede' }, t('lede'))),
      h('a', { className: 'dcu-star', href: repositoryUrl, target: '_blank', rel: 'noopener noreferrer' }, t('starProject'))),
    settingsSectionOrder(connected).map(key => blocks[key]));
}

// The Plugins page renders this entry under a bundle's 设置 tab. `summary` has
// no compact form of our interactive connection/pairing panel.
function BundleConfigView({ view, read, pair, t = zhText }) {
  if (view !== 'page' || typeof read !== 'function' || typeof pair !== 'function') return null;
  return h(StatusPage, { read, pair, t, embedded: true });
}
// The @ source remembers what the menu showed so serialize() still has the
// title and URL after the pick, and can recover them after a draft reload.
const knownTabs = new Map();
let mentionCache = { at: 0, value: undefined };
let mentionInflight;

function withTimeout(promise, ms, t = zhText) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(t('queryTimeout'))), ms); }),
  ]).finally(() => clearTimeout(timer));
}

async function listTabs(scope, t = zhText) {
  if (mentionCache.value && Date.now() - mentionCache.at < MENTION_TTL_MS) return mentionCache.value;
  if (mentionInflight) return mentionInflight;
  mentionInflight = (async () => {
    try {
      const result = await scope.remote.chromeUseStatus.list();
      if (!result) throw new Error(t('tabsNoResult'));
      if (!result.ok) {
        const failure = result.error ?? {};
        throw new Error(t('errorWithCode', { code: failure.code ?? 'unknown', message: failure.message ?? t('harnessRejectedTabs') }));
      }
      const value = parseTabs(result.value);
      mentionCache = { at: Date.now(), value };
      for (const tab of value.tabs) knownTabs.set(tab.tabId, { tabId: tab.tabId, title: tab.title, url: tab.url });
      return value;
    } finally { mentionInflight = undefined; }
  })();
  return mentionInflight;
}

function createMentionSource(scope, t = zhText) {
  return {
    trigger: '@',
    name: MENTION_SOURCE,
    order: 50,
    async candidates(_session, req) {
      try {
        return mentionCandidates(await withTimeout(listTabs(scope, t), 6000, t), req?.query ?? '', t);
      } catch (error) {
        // The menu is not the place for a thrown error: one readable row instead.
        return [{ name: t('mentionReadFailed'), description: String(error?.message ?? error), icon: 'session', section: t('mentionSection'), value: JSON.stringify({ hint: 'disconnected' }) }];
      }
    },
    onPick(pick) {
      let payload = {};
      try { payload = JSON.parse(String(pick?.candidate?.value ?? '{}')) ?? {}; } catch {}
      if (payload && typeof payload.hint === 'string') {
        if (payload.hint === 'more') return 'handled';
        return { text: typeof payload.text === 'string' && payload.text ? payload.text : mentionHintText(payload.hint, t) };
      }
      const tabId = Number(payload?.tabId);
      if (!Number.isSafeInteger(tabId) || tabId < 1) return undefined;
      const tab = { tabId, title: String(payload.title ?? ''), url: String(payload.url ?? '') };
      knownTabs.set(tabId, tab);
      return { insert: { source: MENTION_SOURCE, ref: mentionRef(tabId), label: mentionLabel(tab, t), appearance: 'session', clipboardText: tab.url || mentionRef(tabId) } };
    },
    codec: {
      clipboardText(ref) {
        const tabId = parseMentionRef(ref);
        return (tabId === undefined ? undefined : knownTabs.get(tabId)?.url) || String(ref);
      },
      // The contract blocks the send when this rejects, so it always resolves.
      async serialize(ref) {
        const tabId = parseMentionRef(ref);
        if (tabId === undefined) return `[Chrome 标签页] ${String(ref)}`;
        try {
          let tab = knownTabs.get(tabId);
          if (!tab) {
            const value = await withTimeout(listTabs(scope, t), 4000, t);
            const found = value.tabs.find(candidate => candidate.tabId === tabId);
            if (found) {
              tab = { tabId: found.tabId, title: found.title, url: found.url };
              knownTabs.set(tabId, tab);
            }
          }
          return mentionSerializeText(tabId, tab);
        } catch {
          return mentionSerializeText(tabId, knownTabs.get(tabId));
        }
      },
    },
  };
}

module.exports.inject = ['slots', 'remote', 'locale'];
module.exports.apply = function(ctx) {
  ctx.effect(() => ctx.locale.register(SETTINGS_LOCALE_NS, { zh: TEXTS_ZH, en: TEXTS_EN }), 'dsh-chrome-use: dictionaries');
  const t = ctx.locale.bind(SETTINGS_LOCALE_NS);
  ctx.effect(async () => await ctx.remote.$mount(remote));
  ctx.inject(['remote.chromeUseStatus'], (scope) => {
    const read = () => scope.remote.chromeUseStatus.read();
    const pair = () => scope.remote.chromeUseStatus.pair();
    scope.slots.inject('settings.section', () => scope.slots.register({ name: 'settings.section', id: 'dsh-chrome-use', order: 30, locale: SETTINGS_LOCALE_NS, label: () => 'dsh-chrome-use', inject: () => ({ read, pair }) }, StatusPage));
    // The official plugin page claims this key for the bundle and suppresses
    // the duplicate settings.section projection. Both surfaces share one state.
    scope.slots.inject('plugins.bundle.config', () => scope.slots.register({ name: 'plugins.bundle.config', key: 'dsh-chrome-use', locale: SETTINGS_LOCALE_NS, inject: () => ({ read, pair }) }, BundleConfigView));
  });
  // The @ source is optional on purpose: a Harness without the input-trigger
  // service must still get the settings page, so this is a dynamic inject
  // rather than a module-level dependency.
  ctx.inject(['remote.chromeUseStatus', 'inputTriggers'], (scope) => {
    // Cordis exposes services as properties, and some client builds only answer
    // through ctx.get(); accept either so the menu is not silently empty.
    const triggers = scope.inputTriggers ?? (typeof scope.get === 'function' ? scope.get('inputTriggers') : undefined);
    if (!triggers || typeof triggers.registerSource !== 'function') return;
    scope.effect(() => {
      try {
        return triggers.registerSource(createMentionSource(scope, t));
      } catch (error) {
        // A duplicate group name (another plugin already claims it) must not
        // take the settings page down with it.
        console.warn('dsh-chrome-use: @ tab source was not registered', error);
        return undefined;
      }
    }, 'dsh-chrome-use: @ tabs');
  });
};

return module.exports; } });
