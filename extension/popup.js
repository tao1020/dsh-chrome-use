import { popupState } from './popup-state.js';
import { DEFAULT_HOST, normalizeServerHost } from './host.js';
import { IDLE_CLOSE_SECONDS, MAX_IDLE_CLOSE_SECONDS, IDLE_TIMEOUT_SETTING } from './idle-tabs.js';
import { t, translateDocument } from './i18n.js';

translateDocument(document);
const $ = id => document.getElementById(id);
// Idle tracking is otherwise invisible: show how many tabs are waiting and when
// the oldest one is due, so "nothing is being cleaned up" is diagnosable.
function idleTrackingText(idle) {
  if (!idle) return '';
  if (!idle.enabled) return t('idleDisabled');
  if (!idle.tracked) return t('idleNoTabs');
  const due = idle.nextDueAt ? new Date(idle.nextDueAt) : null;
  const clock = due ? `${String(due.getHours()).padStart(2, '0')}:${String(due.getMinutes()).padStart(2, '0')}` : '';
  return clock
    ? t('idleTrackingDue', [String(idle.tracked), clock])
    : t('idleTracking', [String(idle.tracked)]);
}
function connectionItem(row) {
  const li = document.createElement('li');
  li.className = `conn ${row.state}`;
  const info = document.createElement('div');
  info.className = 'conn-info';
  const title = document.createElement('span');
  title.className = 'conn-title';
  title.textContent = row.title;
  const meta = document.createElement('span');
  meta.className = 'conn-meta';
  meta.textContent = row.meta;
  info.append(title);
  let detail;
  if (row.error) {
    // The full reason lives behind the icon: a long browser error in the row
    // wraps and makes every card unreadable.
    const icon = document.createElement('button');
    icon.type = 'button';
    icon.className = 'conn-warn';
    icon.textContent = '!';
    icon.title = row.error;
    icon.setAttribute('aria-label', t('connectionIssue', row.error));
    detail = document.createElement('p');
    detail.className = 'conn-error';
    detail.textContent = `${row.error} ${row.hint}`;
    detail.hidden = true;
    icon.addEventListener('click', () => { detail.hidden = !detail.hidden; });
    meta.append(icon);
    info.append(meta);
  } else {
    info.append(meta);
  }
  const actions = document.createElement('span');
  actions.className = 'conn-actions';
  if (row.canConnect) {
    const connect = document.createElement('button');
    connect.type = 'button';
    connect.className = 'link';
    connect.textContent = t('connect');
    connect.addEventListener('click', () => act('connect', { port: row.port, ...(row.host ? { host: row.host } : {}) }));
    actions.append(connect);
  }
  if (row.canForget) {
    const forget = document.createElement('button');
    forget.type = 'button';
    forget.className = 'link';
    forget.textContent = t('forget');
    forget.addEventListener('click', () => act('forget', { port: row.port }));
    actions.append(forget);
  }
  li.append(info, actions);
  if (detail) li.append(detail);
  return li;
}
// When the service worker fails to start (an unsupported API throws at its
// top level), sendMessage resolves with nothing or rejects, and the popup used
// to show a generic "no response". Probe the worker first so the user gets the
// version and the actual fix instead of a dead end.
const WORKER_DOWN_MESSAGE = t('workerDown', chrome.runtime.getManifest().version);
// Any answer, including {ok:false, error}, proves the worker is running; only a
// missing channel does not. Reading result.ok here used to call a live worker
// with a failing status handler "not started" and hid the real error.
async function workerAvailable() {
  try {
    const result = await chrome.runtime.sendMessage({ action: 'status' });
    return result !== undefined;
  } catch {
    return false;
  }
}
async function act(action, extra = {}) {
  $('error').textContent = '';
  try {
    // A dead worker usually rejects ("Receiving end does not exist") instead of
    // resolving undefined, so both paths have to run the probe.
    const result = await chrome.runtime.sendMessage({ action, ...extra }).catch(() => undefined);
    // The dead worker's real message ("extension is not running yet", an English
    // lastError string) must not win over the version-specific hint.
    if (result === undefined && !(await workerAvailable())) throw new Error(WORKER_DOWN_MESSAGE);
    if (!result?.ok) throw new Error(result?.error ?? t('noResponse'));
    const show = popupState(result, t);
    $('status').textContent = show.statusText;
    $('status').classList.toggle('connected', show.connected);
    $('connections').replaceChildren(...show.connections.map(connectionItem));
    $('tabs').replaceChildren();
    for (const tab of result.tabs.length ? result.tabs : [{ title: t('tabsEmpty') }]) {
      const li = document.createElement('li');
      li.textContent = `${tab.attached ? t('debuggingPrefix') : ''}${tab.title || t('tabLabel', String(tab.id))}`;
      $('tabs').append(li);
    }
    $('idle-tracking').textContent = idleTrackingText(result.idle);
    if (result.error && !result.connected) $('error').textContent = result.error;
    return result;
  } catch (error) {
    $('error').textContent = error.message;
    return undefined;
  }
}
const foreground = $('foreground');
chrome.storage.local.get('foregroundMode').then(
  ({ foregroundMode }) => { foreground.checked = foregroundMode !== false; },
  () => {}, // Keep the default when settings cannot be read.
);
foreground.addEventListener('change', () => { chrome.storage.local.set({ foregroundMode: foreground.checked }); });
const forceClose = $('force-close');
chrome.storage.local.get('forceCloseBeforeUnload').then(
  ({ forceCloseBeforeUnload }) => { forceClose.checked = forceCloseBeforeUnload !== false; },
  () => {}, // Keep the default (forced close on) when settings cannot be read.
);
forceClose.addEventListener('change', () => { chrome.storage.local.set({ forceCloseBeforeUnload: forceClose.checked }); });
const idleClose = $('idle-close');
const idleMinutes = $('idle-minutes');
const idleSeconds = $('idle-seconds');
const idleError = $('idle-error');
function showIdleTimeout(seconds) {
  const total = Number.isInteger(seconds) && seconds >= 1 && seconds <= MAX_IDLE_CLOSE_SECONDS ? seconds : IDLE_CLOSE_SECONDS;
  idleMinutes.value = String(Math.floor(total / 60));
  idleSeconds.value = String(total % 60);
}
function readIdleTimeout() {
  const minutes = Number(idleMinutes.value);
  const seconds = Number(idleSeconds.value);
  if (!Number.isInteger(minutes) || !Number.isInteger(seconds) || minutes < 0 || minutes > 600 || seconds < 0 || seconds > 59) return null;
  const total = minutes * 60 + seconds;
  return total >= 1 && total <= MAX_IDLE_CLOSE_SECONDS ? total : null;
}
function saveIdleTimeout() {
  const total = readIdleTimeout();
  if (total === null) {
    idleError.textContent = t('idleError');
    return;
  }
  idleError.textContent = '';
  chrome.storage.local.set({ [IDLE_TIMEOUT_SETTING]: total });
}
chrome.storage.local.get(IDLE_TIMEOUT_SETTING).then(
  ({ [IDLE_TIMEOUT_SETTING]: stored }) => { showIdleTimeout(Number(stored)); },
  () => { showIdleTimeout(IDLE_CLOSE_SECONDS); },
);
for (const input of [idleMinutes, idleSeconds]) input.addEventListener('change', saveIdleTimeout);
chrome.storage.local.get('autoCloseIdleTabs').then(
  // On unless the user cleared it: a fresh install cleans up after tasks.
  ({ autoCloseIdleTabs }) => { idleClose.checked = autoCloseIdleTabs !== false; },
  () => { idleClose.checked = true; }, // Match the default when settings cannot be read.
);
idleClose.addEventListener('change', () => { chrome.storage.local.set({ autoCloseIdleTabs: idleClose.checked }); });
// Each setting keeps its long explanation behind the "?" button: hovering peeks
// at it, clicking pins it so the text can be read (and selected) at leisure.
// One open at a time, Escape closes, and a click elsewhere dismisses it.
const helpButtons = [...document.querySelectorAll('.q')];
function setTip(button, open) {
  button.setAttribute('aria-expanded', String(open));
  const tip = document.getElementById(button.getAttribute('aria-controls'));
  if (tip) tip.toggleAttribute('data-open', open);
}
for (const button of helpButtons) {
  button.addEventListener('click', event => {
    event.stopPropagation();
    const open = button.getAttribute('aria-expanded') !== 'true';
    for (const other of helpButtons) if (other !== button) setTip(other, false);
    setTip(button, open);
  });
}
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') for (const button of helpButtons) setTip(button, false);
});
document.addEventListener('click', event => {
  if (event.target.closest('.q')) return;
  for (const button of helpButtons) setTip(button, false);
});

// Show the saved address so the popup always says which machine it dials.
const version = chrome.runtime.getManifest().version;
$('version').textContent = `v${version}`;
chrome.storage.local.get('serverHost').then(
  ({ serverHost }) => { $('server-host').value = serverHost ?? ''; },
  () => {}, // Keep the loopback placeholder when storage cannot be read.
);
$('pair-form').addEventListener('submit', async event => {
  event.preventDefault();
  let host;
  try {
    host = normalizeServerHost($('server-host').value);
  } catch (error) {
    $('error').textContent = error.message;
    return;
  }
  $('error').textContent = '';
  $('server-host').value = host === DEFAULT_HOST ? '' : host;
  const result = await act('connect', { code: $('code').value, host });
  if (result) $('code').value = '';
});
$('disconnect').addEventListener('click', () => act('disconnect'));
act('status');
