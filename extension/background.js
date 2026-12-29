import { BrowserController, bounded } from './controller.js';
import { initRust } from './rust-core.js';
import { responsePrefix } from './private-echo.js';
import { createIdleTabs, IDLE_ALARM, IDLE_CHECK_MINUTES, IDLE_CLOSE_SECONDS, MAX_IDLE_CLOSE_SECONDS, IDLE_SETTING, IDLE_TIMEOUT_SETTING } from './idle-tabs.js';
import { TabLeases } from './leases.js';
import { Reconnects } from './reconnect.js';
import { PORT, MAX_MESSAGE, CAPABILITIES, MESSAGE_UNREAD_MAX, READY_ACK, validateArgs } from './protocol.js';
import { classifyPairingCode } from './pairing-code.js';
import { DEFAULT_HOST, bridgeUrl, normalizeServerHost } from './host.js';
import { classifyFailure, needsInputLock } from './failures.js';
import { TAB_REFERENCE_MENU_ID, copyTabReference, createTabReferenceMenu } from './tab-reference.js';

// One Chrome extension can drive several harnesses at once. Each connection
// keeps its own socket, pairing token, command map and cleanup generation. The
// only shared authority is the lease table below: it decides which connection
// may touch a tab. Bridge-local chat claims stay unchanged.
const MAX_CONNECTIONS = 10;
// Cross-Harness messages are stored here so a reconnect, or an MV3 worker
// restart, does not lose them. They are data from other agents, never user
// instructions; the bridge only surfaces a count until a tool reads the text.
const MESSAGE_TTL_MS = 600000;
const MESSAGE_LIMIT = 100;
const MESSAGE_RATE_PER_MINUTE = 20;
const MESSAGE_TARGET_ERROR = 'MESSAGE_TARGET: to must be a port between 1024 and 65535';
const MESSAGE_STORAGE_KEYS = ['agentMessages', 'agentSeq', 'agentCursors'];
const clients = new Map();
const reconnects = new Reconnects();
const portErrors = new Map();
const leases = new TabLeases();
const busyTabs = new Map();
// New pairings reserve a slot before the token is persisted. This counts both
// stored connections and handshakes still in flight.
const pairingInFlight = new Set();
let lastError = '';
let epochSeq = 0;
let lifecycleEpoch = 0;
let intentSeq = 0;
const portIntents = new Map();
const forgottenPorts = new Set();
let restoring;

// Trusted input shares Chrome's active tab. Hold this lock only around that
// phase so DOM actions and reads can proceed on other leased tabs.
const inputQueue = [];
let inputBusy = false;
function acquireInput(signal) {
  if (signal.aborted) throw new Error('COMMAND_CANCELED');
  return new Promise((resolve, reject) => {
    const start = () => {
      signal.removeEventListener('abort', abort);
      inputBusy = true;
      resolve(() => {
        const next = inputQueue.shift();
        if (next) next(); else inputBusy = false;
      });
    };
    const abort = () => {
      const index = inputQueue.indexOf(start);
      if (index >= 0) inputQueue.splice(index, 1);
      reject(new Error('COMMAND_CANCELED'));
    };
    if (inputBusy) {
      inputQueue.push(start);
      signal.addEventListener('abort', abort, { once: true });
    } else start();
  });
}

// Only an explicit opt-out leaves the foreground: the default stays the 0.24.0
// behaviour, so upgrading cannot silently change what a click does to the
// user's window.
async function applyMode() {
  const { foregroundMode } = await chrome.storage.local.get('foregroundMode');
  controller.foregroundMode = foregroundMode !== false;
}

// Closing a tab discards its debugger state without an onDetach callback, so
// remember which path closed it. A later failure on the same tab can then say
// whether this extension closed it and where the close came from.
const recentCloses = new Map();
const CLOSE_NOTE_MS = 60000;
function noteClose(tabId, source) {
  recentCloses.delete(tabId);
  recentCloses.set(tabId, { source, at: Date.now() });
  if (recentCloses.size > 100) recentCloses.delete(recentCloses.keys().next().value);
}
function closeSourceFor(tabId) {
  const note = recentCloses.get(tabId);
  if (!note) return null;
  if (Date.now() - note.at > CLOSE_NOTE_MS) { recentCloses.delete(tabId); return null; }
  return note.source;
}

// The emergency shortcut stops page-changing actions even when the popup is
// closed; resuming is explicit through chrome_protect action=resume.
try {
  chrome.commands.onCommand.addListener(command => {
    if (command === 'emergency-stop') controller.setPaused(true, 'shortcut');
  });
} catch {}
const controller = new BrowserController(chrome, (tabId, reason, details = {}) => {
  const owner = leases.get(tabId)?.client;
  if (!owner) return;
  // A removed tab can never be reused. Every other detach may only mean Chrome
  // dropped the target of a tab that is still open (discard, window move), so
  // keep the lease and let the same session re-claim instead of handing a live
  // tab to another session mid-task.
  if (details.tabExists === false || reason === 'released') leases.release(tabId, owner);
  const closeSource = closeSourceFor(tabId);
  if (owner?.connected && owner.socket?.readyState === WebSocket.OPEN) {
    owner.socket.send(JSON.stringify({
      type: 'detached', tabId,
      ...(reason ? { reason: String(reason).slice(0, 40) } : {}),
      ...(details.tabExists === undefined ? {} : { tabExists: details.tabExists }),
      ...(closeSource ? { closeSource } : {}),
    }));
  }
});
const idleTabs = createIdleTabs(chrome.storage.session);
const closingTabs = new Set();
const badge = text => { chrome.action.setBadgeText({ text }); chrome.action.setBadgeBackgroundColor({ color: '#185adb' }); };
const updateBadge = () => badge([...clients.values()].some(client => client.connected) ? 'ON' : '');
const isToken = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const isPort = value => Number.isSafeInteger(value) && value >= 1024 && value <= 65535;
const popupPort = value => {
  const port = typeof value === 'string' && /^\d{2,5}$/.test(value.trim()) ? Number(value.trim()) : value;
  if (!isPort(port)) throw new Error('Enter a port between 1024 and 65535.');
  return port;
};

// Storage writes are serialized. A pairing handshake and a disconnect can
// otherwise read the same old list and let the later write resurrect state.
let storageQueue = Promise.resolve();
function mutateStorage(operation) {
  const run = storageQueue.then(operation, operation);
  storageQueue = run.then(() => {}, () => {});
  return run;
}
function cleanName(value) {
  if (typeof value !== 'string') return undefined;
  const name = value.replace(/[\u0000-\u001F\u007F]/g, ' ').trim().slice(0, 40);
  return name || undefined;
}
function validConnections(value) {
  const list = Array.isArray(value) ? value : [];
  const seen = new Set();
  const connections = [];
  for (const item of list) {
    if (!item || !isPort(item.port) || !isToken(item.token) || seen.has(item.port)) continue;
    seen.add(item.port);
    const name = cleanName(item.name);
    // A stored host that no longer validates is dropped rather than relabelled
    // loopback: dialling a token to some other address is exactly what this
    // record exists to prevent, so the entry must be paired again.
    let host = DEFAULT_HOST;
    if (item.host !== undefined) {
      try { host = normalizeServerHost(item.host); } catch { continue; }
    }
    connections.push({ port: item.port, token: item.token, host, ...(name ? { name } : {}) });
  }
  return connections.sort((a, b) => a.port - b.port);
}
async function readStored() {
  return chrome.storage.local.get(['connections', 'token', 'enabled']);
}

const isPortString = value => typeof value === 'string' && /^\d{4,5}$/.test(value) && isPort(Number(value));

// Storage is shared with older extension versions and hand-edited profiles, so
// every read is normalized before the queue or rate math touches it.
function validMessages(value) {
  const list = Array.isArray(value) ? value : [];
  const messages = [];
  for (const item of list) {
    if (!item || !Number.isSafeInteger(item.id) || item.id < 1) continue;
    if (!Number.isFinite(item.at)) continue;
    if (!isPortString(item.from)) continue;
    if (item.to !== 'all' && !isPortString(item.to)) continue;
    if (typeof item.text !== 'string' || !item.text.length || item.text.length > 800) continue;
    messages.push({ id: item.id, at: item.at, from: item.from, to: item.to, text: item.text });
  }
  return messages.sort((a, b) => a.id - b.id);
}
function validMessageCursors(value) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const cursors = {};
  for (const [key, id] of Object.entries(source)) {
    if (!isPortString(key) || !Number.isSafeInteger(id) || id < 0) continue;
    cursors[key] = id;
  }
  return cursors;
}
function messageSeq(stored, messages) {
  const last = messages.length ? messages[messages.length - 1].id : 0;
  const saved = Number.isSafeInteger(stored.agentSeq) && stored.agentSeq > 0 ? stored.agentSeq : 0;
  return Math.max(saved, last);
}
// Expired entries are dropped on every read and write, and the newest
// MESSAGE_LIMIT entries win so a burst cannot grow storage without bound.
function pruneMessages(messages, now) {
  const fresh = messages.filter(message => now - message.at <= MESSAGE_TTL_MS);
  return fresh.length > MESSAGE_LIMIT ? fresh.slice(-MESSAGE_LIMIT) : fresh;
}
function visibleMessages(port, messages, after) {
  return messages.filter(message => message.id > after && message.from !== port && (message.to === 'all' || message.to === port));
}
function messageTarget(value) {
  if (value === undefined) return 'all';
  const text = typeof value === 'string' ? value.trim() : '';
  if (!/^\d{4,5}$/.test(text) || !isPort(Number(text))) throw new Error(MESSAGE_TARGET_ERROR);
  return String(Number(text));
}
function takeMessageSlot(client) {
  const now = Date.now();
  const times = (client.messageTimes ?? []).filter(time => now - time < 60000);
  if (times.length >= MESSAGE_RATE_PER_MINUTE) throw new Error(`MESSAGE_RATE_LIMITED: at most ${MESSAGE_RATE_PER_MINUTE} messages per minute per Harness`);
  times.push(now);
  client.messageTimes = times;
}

// Before multi-port support the extension kept one `token` for port 18791.
// Migrate it exactly once and remove the legacy key so forget cannot revive it.
let migration;
async function migrateLegacy() {
  await mutateStorage(async () => {
    const stored = await readStored();
    const connections = validConnections(stored.connections);
    if (!connections.length && isToken(stored.token)) connections.push({ port: PORT, token: stored.token, host: DEFAULT_HOST });
    if (connections.length && JSON.stringify(connections) !== JSON.stringify(stored.connections)) await chrome.storage.local.set({ connections });
    if (stored.token !== undefined) await chrome.storage.local.remove('token');
  });
}
migration = migrateLegacy().catch(error => { lastError = String(error.message); });

async function savedConnections() {
  await migration;
  const stored = await readStored();
  return { connections: validConnections(stored.connections), enabled: stored.enabled === true };
}

function isCurrent(client, socket = client.socket) {
  return !client.revoked && clients.get(client.port) === client && client.socket === socket;
}
function createClient(port) {
  return {
    port,
    epoch: ++epochSeq,
    socket: undefined,
    connected: false,
    ready: undefined,
    version: null,
    name: null,
    lastError: '',
    tasks: new Map(),
    opened: new Set(),
    drain: undefined,
    revoked: false,
    abortStart: undefined,
    pairingReserved: false,
    persist: { wrote: false, wasSaved: false, committed: false },
    messageTimes: [],
  };
}

async function saveToken(client, port, token, name, host = DEFAULT_HOST) {
  return mutateStorage(async () => {
    if (!isCurrent(client)) return false;
    const stored = await readStored();
    const connections = validConnections(stored.connections);
    const existing = connections.find(item => item.port === port);
    if (!existing && connections.length >= MAX_CONNECTIONS) throw new Error(`TOO_MANY_CONNECTIONS: forget a saved Harness before pairing another (maximum ${MAX_CONNECTIONS})`);
    // A token belongs to one machine: pairing with a different host is a fresh
    // pairing, so the message cursor starts over instead of reusing the old one.
    client.persist.wasSaved = Boolean(existing) && existing.host === host;
    if (!isCurrent(client)) return false;
    const keptName = cleanName(name) ?? existing?.name;
    // Re-authentication is the common path after a worker restart. Check the
    // latest state inside the storage queue instead of rewriting every port.
    if (client.persist.wasSaved && stored.enabled === true && stored.token === undefined
      && existing.token === token && existing.name === keptName) return true;
    const next = connections.filter(item => item.port !== port)
      .concat({ port, token, host, ...(keptName ? { name: keptName } : {}) })
      .sort((a, b) => a.port - b.port);
    const patch = { connections: next, enabled: true };
    if (!client.persist.wasSaved) {
      // Publish the pairing and its initial cursor in one write. Otherwise
      // a restart between writes would expose history to a new connection.
      const inbox = await chrome.storage.local.get(MESSAGE_STORAGE_KEYS);
      if (!isCurrent(client) || client.socket.readyState !== WebSocket.OPEN) return false;
      patch.agentCursors = validMessageCursors(inbox.agentCursors);
      patch.agentCursors[String(port)] = messageSeq(inbox, pruneMessages(validMessages(inbox.agentMessages), Date.now()));
    }
    await chrome.storage.local.set(patch);
    client.persist.wrote = true;
    if (stored.token !== undefined) await chrome.storage.local.remove('token');
    return true;
  });
}

// Default on: an agent-initiated close should not leave the user stuck behind
// a native beforeunload prompt. The popup can turn this off for the whole
// extension; a per-call force=false still overrides the setting.
async function forceCloseBeforeUnload() {
  try {
    const stored = await chrome.storage.local.get('forceCloseBeforeUnload');
    return stored.forceCloseBeforeUnload !== false;
  } catch {
    return true;
  }
}

// On unless the user turned it off. A task that ends without a disconnect used
// to leave its tabs behind forever because the switch defaulted to off. A
// stored false still wins, and an unreadable setting falls back to off so a
// destructive sweep never runs on a guess.
async function idleCloseEnabled() {
  try {
    const stored = await chrome.storage.local.get(IDLE_SETTING);
    return stored[IDLE_SETTING] !== false;
  } catch {
    return false;
  }
}

// Returns null when settings cannot be read, so a destructive sweep never
// falls back to a guessed timeout.
async function idleCloseTimeoutMs() {
  try {
    const stored = await chrome.storage.local.get(IDLE_TIMEOUT_SETTING);
    const seconds = Number(stored[IDLE_TIMEOUT_SETTING]);
    const valid = Number.isInteger(seconds) && seconds >= 1 && seconds <= MAX_IDLE_CLOSE_SECONDS;
    return (valid ? seconds : IDLE_CLOSE_SECONDS) * 1000;
  } catch {
    return null;
  }
}

// Reported by chrome_status so a user can see that cleanup is running and when
// the oldest tracked tab becomes due, instead of guessing.
async function idleSummary() {
  const enabled = await idleCloseEnabled();
  const timeoutMs = await idleCloseTimeoutMs();
  const summary = await idleTabs.summary();
  return {
    enabled,
    tracked: summary.tracked,
    timeoutSeconds: timeoutMs === null ? null : Math.round(timeoutMs / 1000),
    nextDueAt: summary.oldestActivityAt === null || timeoutMs === null ? null : new Date(summary.oldestActivityAt + timeoutMs).toISOString(),
  };
}

async function syncIdleAlarm() {
  try {
    if (!(await idleCloseEnabled()) || (await idleTabs.count()) === 0) {
      await chrome.alarms.clear(IDLE_ALARM);
      return;
    }
    await chrome.alarms.create(IDLE_ALARM, { periodInMinutes: IDLE_CHECK_MINUTES });
  } catch (error) {
    lastError = String(error?.message ?? error).slice(0, 2000);
  }
}

function trackIdleTab(port, tabId) {
  idleTabs.note(port, tabId).then(syncIdleAlarm).catch(error => {
    lastError = String(error?.message ?? error).slice(0, 2000);
  });
}

function touchIdleTab(tabId) {
  idleTabs.touch(tabId).catch(error => {
    lastError = String(error?.message ?? error).slice(0, 2000);
  });
}

function forgetIdleTab(tabId) {
  idleTabs.forget(tabId).then(syncIdleAlarm).catch(error => {
    lastError = String(error?.message ?? error).slice(0, 2000);
  });
}

// All four close paths share one exclusion gate. Consume the persisted idle
// record before dispatch, so even a restarted worker cannot replay the close.
async function closeOnce(client, tabId, source, dispatch, { idle, manual = false, signal } = {}) {
  const lease = leases.get(tabId);
  if (lease && lease.client !== client) throw new Error('TAB_OWNED_BY_ANOTHER_HARNESS: ownership changed before close');
  if (lease?.state === 'quarantined') throw new Error('TAB_LEASE_QUARANTINED: inspect the tab before retrying');
  if (closingTabs.has(tabId) || (!manual && busyTabs.has(tabId))) throw new Error('TAB_BUSY: tab is in use');
  if (!manual && !idle && !client.opened.has(tabId)) throw new Error('TAB_NOT_LEASED: tab is no longer tracked');
  if (manual && !lease) throw new Error('TAB_NOT_LEASED: lease lost before close');
  closingTabs.add(tabId);
  try {
    signal?.throwIfAborted();
    const removed = await bounded(idleTabs.forget(tabId, idle), signal, 'idle record removal', 2000);
    if (idle && !removed) return; // Updated or consumed after the alarm took its snapshot.
    if (!lease && !removed) throw new Error('TAB_NOT_LEASED: released tab no longer has its opening record');
    if (lease !== leases.get(tabId)) throw new Error('TAB_NOT_LEASED: lease changed during close');
    client?.opened.delete(tabId);
    if (removed) syncIdleAlarm().catch(error => { lastError = error.message; });
    let sent = false;
    const beforeClose = () => { sent = true; noteClose(tabId, source); };
    try {
      const result = await dispatch(beforeClose);
      if (!manual && client) leases.release(tabId, client);
      return result;
    } catch (error) {
      if (/^(No tab with id|Invalid tab ID)/i.test(error.message)) {
        if (client) leases.release(tabId, client);
      } else if (sent || controller.pendingCleanup.has(tabId)) {
        // An idle tab may outlive its connection. Reserve even an unowned
        // tab until Chrome reports removal or the worker is restarted.
        const owner = client ?? { connected: false };
        leases.reserve(tabId, owner);
        leases.quarantine(tabId, owner);
      }
      throw error;
    }
  } finally { closingTabs.delete(tabId); }
}

// Only tabs this extension opened are tracked. A released tab has no lease and
// no debugger session; once its last agent action is older than the configured
// idle timeout it can be removed without touching user tabs or another
// Harness's work.
async function sweepIdleTabs() {
  if (!(await idleCloseEnabled())) {
    await chrome.alarms.clear(IDLE_ALARM);
    return;
  }
  const timeoutMs = await idleCloseTimeoutMs();
  if (timeoutMs === null) return;
  const due = await idleTabs.due(timeoutMs);
  // controller.attached is empty after a service-worker restart; ask Chrome so
  // a tab that is still under the debugger is never treated as released.
  let attachedTargets = new Set();
  try {
    const targets = await chrome.debugger.getTargets();
    attachedTargets = new Set((targets ?? []).filter(target => target.attached && Number.isSafeInteger(target.tabId)).map(target => target.tabId));
  } catch (error) {
    // Without this check a stale recorded tab could be closed while a debugger
    // is still attached; fail closed and retry on the next alarm.
    lastError = String(error?.message ?? error).slice(0, 2000);
    return;
  }
  for (const record of due) {
    const tabId = record.tabId;
    if (closingTabs.has(tabId) || busyTabs.has(tabId) || controller.attached.has(tabId) || attachedTargets.has(tabId) || leases.get(tabId)) continue;
    try {
      const tab = await chrome.tabs.get(tabId);
      if (!tab || !/^https?:\/\//.test(tab.url ?? '')) {
        await idleTabs.forget(tabId);
        continue;
      }
      // Pinning is a deliberate keep. Forget the record instead of retrying
      // every minute, and never close a tab the user pinned.
      if (tab.pinned) {
        await idleTabs.forget(tabId);
        continue;
      }
    } catch {
      await idleTabs.forget(tabId);
      continue;
    }
    // A command may have claimed the tab while tabs.get was pending.
    if (closingTabs.has(tabId) || busyTabs.has(tabId) || controller.attached.has(tabId) || attachedTargets.has(tabId) || leases.get(tabId)) continue;
    try {
      // This close is opt-in through the popup switch, so it does not ask the
      // page's beforeunload guard. Manual chrome_close still follows its own setting.
      await closeOnce(clients.get(record.port), tabId, 'idle',
        beforeClose => controller.closeTab(tabId, undefined, { force: true, attachIfNeeded: true, beforeClose }), { idle: record });
    } catch (error) {
      const message = String(error?.message ?? error).slice(0, 500);
      if (/No tab with id|Invalid tab ID/i.test(message)) {
        clients.get(record.port)?.opened.delete(tabId);
        await idleTabs.forget(tabId);
      } else {
        lastError = message;
        portErrors.set(record.port, message);
      }
    }
  }
  await syncIdleAlarm();
}

async function drainClient(client, { closeOpened = false } = {}) {
  if (client.drain) return client.drain;
  client.drain = (async () => {
    // Block commands as soon as cleanup starts, before the first await.
    for (const tabId of leases.ownedBy(client)) leases.beginClose(tabId, client);
    const tasks = [...client.tasks.values()];
    for (const task of tasks) task.cancellation.abort();
    const forceClose = closeOpened ? await forceCloseBeforeUnload() : false;
    await Promise.allSettled(tasks.map(task => task.done));
    // Tasks may have released a lease, or a canceled open may have reserved a
    // new one. Re-enumerate; never trust the pre-abort snapshot.
    for (let pass = 0; pass < 2; pass++) {
      const tabs = leases.ownedBy(client);
      if (!tabs.length) break;
      for (const tabId of tabs) leases.beginClose(tabId, client);
      for (const tabId of tabs) {
        if (leases.owner(tabId) !== client) continue;
        if (leases.get(tabId)?.state === 'quarantined') continue;
        const wasOpened = closeOpened && client.opened.has(tabId);
        if (wasOpened) {
          // Close before detaching so the beforeunload event is still visible.
          try { await closeOnce(client, tabId, `disconnect ${client.port}`, beforeClose => controller.closeTab(tabId, undefined, { force: forceClose, attachIfNeeded: true, beforeClose })); }
          catch (error) {
            const message = String(error?.message ?? error).slice(0, 2000);
            if (!/No tab with id|Invalid tab ID/i.test(message)) {
              client.lastError = message;
              lastError = message;
              portErrors.set(client.port, message);
            }
          }
          if (leases.owner(tabId) === client) leases.quarantine(tabId, client);
          continue;
        }
        try {
          await controller.detachTab(tabId);
        } catch (error) {
          if (leases.owner(tabId) === client) {
            leases.quarantine(tabId, client);
            client.lastError = String(error.message).slice(0, 2000);
            lastError = client.lastError;
            portErrors.set(client.port, client.lastError);
          }
          continue;
        }
        // A task or a late callback may have released/reassigned the lease while
        // native detach was running; do not clean up someone else's tab.
        if (leases.owner(tabId) !== client) continue;
        if (controller.attached.has(tabId) || controller.pendingCleanup.has(tabId)) leases.quarantine(tabId, client);
        else leases.release(tabId, client);
      }
    }
    // A released tab still belongs to the task that opened it. Close those too
    // on disconnect, but never a tab another Harness has claimed meanwhile.
    if (closeOpened) {
      for (const tabId of [...client.opened]) {
        if (leases.get(tabId)?.state === 'quarantined') continue;
        const owner = leases.owner(tabId);
        if (owner && owner !== client) { client.opened.delete(tabId); continue; }
        // A detached tab has no dialog listener, so closeTab briefly reattaches
        // for the forced close; a failure still falls back to plain removal.
        try { await closeOnce(client, tabId, `disconnect ${client.port}`, beforeClose => controller.closeTab(tabId, undefined, { force: forceClose, attachIfNeeded: true, beforeClose })); }
        catch (error) {
          const message = String(error?.message ?? error).slice(0, 2000);
          if (!/No tab with id|Invalid tab ID/i.test(message)) {
            lastError = message;
            portErrors.set(client.port, message);
          }
        }
      }
    }
  })();
  return client.drain;
}

function retireClient(client) {
  client.revoked = true;
  if (clients.get(client.port) === client) clients.delete(client.port);
  client.abortStart?.();
  try { client.socket?.close(); } catch {}
  return drainClient(client);
}

async function storedHost() {
  try {
    return normalizeServerHost((await chrome.storage.local.get('serverHost')).serverHost);
  } catch {
    return DEFAULT_HOST;
  }
}

async function startClient(client, { code, restoreEpoch, host: requestedHost, attempt = 0 } = {}) {
  const port = client.port;
  if (reconnects.draining(port)) await reconnects.wait(client);
  // Do not hold a pairing slot while the optional worker module initializes.
  // Re-read saved state and check revocation after this bounded wait.
  const features = await initRust() ? [...CAPABILITIES, 'rust-wasm-v1'] : CAPABILITIES;
  const { connections, enabled } = await savedConnections();
  if (restoreEpoch !== undefined && !enabled) throw new Error(`COMMAND_CANCELED: automatic connection to port ${port} was disabled`);
  const known = connections.find(item => item.port === port);
  // Prefer the address this port was paired with. A token is only ever sent to
  // the machine that issued it.
  const host = requestedHost ? normalizeServerHost(requestedHost) : known?.host ?? await storedHost();
  const staleRestore = () => restoreEpoch !== undefined && restoreEpoch !== lifecycleEpoch;
  if (staleRestore() || client.revoked) throw new Error(`COMMAND_CANCELED: connection to port ${port} was canceled`);
  if (!code && forgottenPorts.has(port)) throw new Error(`COMMAND_CANCELED: port ${port} was forgotten`);
  const saved = known;
  if (!code && !saved) throw new Error(`No saved pairing for port ${port}. Enter the 8-digit code from Harness.`);
  if (!code && saved && saved.host !== host) throw new Error(`PAIRING_REQUIRED: ${host}:${port} is a different machine from ${saved.host}:${port}; enter its pairing code.`);
  if (!saved) {
    if (connections.length + pairingInFlight.size >= MAX_CONNECTIONS) throw new Error(`TOO_MANY_CONNECTIONS: forget a saved Harness before pairing another (maximum ${MAX_CONNECTIONS})`);
    pairingInFlight.add(port);
    client.pairingReserved = true;
  }
  if (staleRestore() || client.revoked) throw new Error(`COMMAND_CANCELED: connection to port ${port} was canceled`);

  let socket;
  try {
    socket = new WebSocket(bridgeUrl(host, port));
    client.socket = socket;
    client.host = host;
    return await new Promise((resolve, reject) => {
      let done = false;
      let failed = false;
      let connectedAt;
      let timer;
      const finish = (settle, value) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        settle(value);
      };
      const fail = error => {
        failed = true;
        finish(reject, error instanceof Error ? error : new Error(String(error)));
        try { socket.close(); } catch {}
      };
      timer = setTimeout(() => fail(new Error(`Connection to ${host}:${port} timed out. Check that a Harness bridge is listening there.`)), 6000);
      client.abortStart = () => fail(new Error(`COMMAND_CANCELED: connection to port ${port} was canceled`));
      // Old hosts can dispatch immediately after ready. Hold only that socket's
      // in-flight arrivals, never requeue commands after disconnect or timeout.
      let initializing = false;
      let acknowledge = false;
      const early = new Map();
      let earlySize = 0;
      socket.onopen = () => {
        if (!isCurrent(client, socket)) return;
        socket.send(JSON.stringify({ ...(code ? { type: 'pair', code } : { type: 'auth', token: saved.token }), version: chrome.runtime.getManifest().version, features }));
      };
      socket.onmessage = async event => {
        if (!isCurrent(client, socket)) return;
        try {
          if (typeof event.data !== 'string' || event.data.length > MAX_MESSAGE) throw new Error('Invalid bridge message');
          const message = JSON.parse(event.data);
          if (message.type === 'ready') {
            if (initializing || done) throw new Error('Unexpected duplicate ready');
            if (message.protocol !== 1 || !isToken(message.token)) throw new Error('Unsupported bridge protocol');
            initializing = true;
            acknowledge = Array.isArray(message.features) && message.features.includes(READY_ACK);
            const name = cleanName(message.name);
            const persisted = await saveToken(client, port, message.token, name, host);
            if (!persisted || done || !isCurrent(client, socket) || socket.readyState !== WebSocket.OPEN) {
              fail(new Error(`COMMAND_CANCELED: connection to port ${port} was canceled`));
              return;
            }
            if (acknowledge) socket.send(JSON.stringify({ type: READY_ACK }));
            client.connected = true;
            connectedAt = performance.now();
            client.persist.committed = true;
            client.version = chrome.runtime.getManifest().version;
            client.name = name ?? client.name ?? null;
            client.lastError = '';
            portErrors.delete(port);
            lastError = '';
            finish(resolve, client);
            chrome.alarms.create('reconnect', { periodInMinutes: 0.5 }).catch(() => {});
            updateBadge();
          } else if (message.type === 'error') {
            client.lastError = String(message.error).slice(0, 2000);
            lastError = client.lastError;
            fail(new Error(client.lastError));
          } else if (message.type === 'command') {
            if (!client.connected) {
              if (!initializing || done || acknowledge) throw new Error('Unexpected command before ready');
              if (early.has(message.id)) throw new Error('DUPLICATE_COMMAND_ID');
              if (early.size >= 32 || earlySize + event.data.length > MAX_MESSAGE) throw new Error('Too many commands before ready');
              earlySize += event.data.length;
              early.set(message.id, false);
              try { await client.ready; } catch { return; } // Failed connection; nothing was dispatched.
              const canceled = early.get(message.id);
              early.delete(message.id);
              if (!isCurrent(client, socket) || !client.connected || socket.readyState !== WebSocket.OPEN) return;
              if (canceled || message.deadline <= Date.now()) {
                const code = canceled ? 'COMMAND_CANCELED' : 'BROWSER_TIMEOUT';
                sendResult(client, message, failResult(message.action, message, `${code}: command not dispatched during connection setup`));
                return;
              }
            }
            await handleCommand(client, message);
          } else if (message.type === 'cancel') {
            if (early.has(message.id)) early.set(message.id, true);
            if (typeof message.id === 'string') client.tasks.get(message.id)?.cancellation.abort();
          }
        } catch (error) {
          client.lastError = String(error.message).slice(0, 2000);
          lastError = client.lastError;
          fail(error);
        }
      };
      socket.onerror = () => { client.lastError = `Cannot reach a Harness bridge on port ${port}.`; };
      socket.onclose = event => {
        if (clients.get(port) !== client || client.socket !== socket) {
          finish(reject, new Error(client.lastError || `Connection to port ${port} closed. Reconnect to continue.`));
          return;
        }
        const trackCleanup = client.connected || attempt > 0;
        client.connected = false;
        clients.delete(port);
        updateBadge();
        const cleanup = drainClient(client, { closeOpened: true });
        cleanup.catch(error => { lastError = String(error.message); });
        if (trackCleanup) {
          // A flapping host must not earn three more attempts on each brief
          // handshake. A stable connection gets a fresh budget on its next loss.
          const previous = connectedAt !== undefined && performance.now() - connectedAt >= 30000 ? 0 : attempt;
          reconnects.lost(port, failed ? undefined : event?.code, previous, cleanup, next => {
            if (clients.has(port) || forgottenPorts.has(port)) return;
            connectPort(port, { restoreEpoch: lifecycleEpoch, host, attempt: next }).catch(() => {}); // connectPort records port errors.
          });
        }
        finish(reject, new Error(client.lastError || `Connection to port ${port} closed. Reconnect to continue.`));
      };
    });
  } catch (error) {
    throw error instanceof Error ? error : new Error(String(error));
  } finally {
    client.abortStart = undefined;
    if (client.pairingReserved) {
      pairingInFlight.delete(port);
      client.pairingReserved = false;
    }
  }
}

function beginIntent(port) {
  const intent = ++intentSeq;
  portIntents.set(port, intent);
  return intent;
}

function connectPort(port, options = {}) {
  reconnects.cancel(port);
  if (options.code) {
    forgottenPorts.delete(port);
    beginIntent(port);
  }
  const existing = clients.get(port);
  if (existing?.connected) {
    // Same host: keep the live socket. A different host needs a new dial, and the
    // old token must not be replayed to the new machine.
    if (!options.host || options.host === existing.host) return Promise.resolve(existing);
    const epoch = lifecycleEpoch;
    const intent = portIntents.get(port);
    return retireClient(existing).then(() => {
      if (epoch !== lifecycleEpoch || intent !== portIntents.get(port) || clients.has(port)) {
        throw new Error('COMMAND_CANCELED: connection changed while switching hosts');
      }
      return connectPort(port, options);
    });
  }
  // An explicit change of address or pairing code cannot reuse an automatic
  // dial: it would silently authenticate the previously saved machine.
  const replaceRestore = existing?.automatic && options.restoreEpoch === undefined && (options.code || options.host);
  if (existing?.ready && !replaceRestore) return existing.ready;
  if (existing) retireClient(existing).catch(() => {});
  const client = createClient(port);
  client.automatic = options.restoreEpoch !== undefined;
  clients.set(port, client);
  const start = startClient(client, options);
  const ready = start.finally(() => {
    if (client.ready === ready) client.ready = undefined;
    if (!client.connected && !client.revoked && clients.get(port) === client) clients.delete(port);
  });
  client.ready = ready;
  ready.catch(error => { if (!client.revoked && !/^COMMAND_CANCELED/.test(error.message)) portErrors.set(port, String(error.message).slice(0, 2000)); });
  return ready;
}

// Every failure keeps the plain CODE: message for older plugins and adds the
// structured parts (code, actionSent, retry, hint) for newer ones.
function failResult(action, message, error) {
  const text = String(error?.message ?? error).slice(0, 2000);
  // The controller already classified failures that crossed the page boundary
  // (it knows the action); keep that object instead of re-deriving it from text.
  const failure = error?.failure && typeof error.failure.code === 'string' ? error.failure : classifyFailure(text, action);
  return { error: text, failure };
}

function sendResult(client, message, response) {
  if (!isCurrent(client) || !client.connected || client.socket?.readyState !== WebSocket.OPEN) return;
  const body = JSON.stringify({ type: 'result', id: message.id, ...response });
  client.socket.send(body.length <= MAX_MESSAGE ? body : JSON.stringify({ type: 'result', id: message.id, error: 'RESULT_TOO_LARGE', failure: classifyFailure('RESULT_TOO_LARGE', message.action) }));
}

// Only the count and the senders reach the bridge; message text stays in
// storage until a tool asks for it, so the model never reads it unwittingly.
function pushInbox(sender, messages, cursors) {
  const delivered = [];
  for (const peer of clients.values()) {
    if (peer === sender || !peer.connected || !isCurrent(peer) || peer.socket?.readyState !== WebSocket.OPEN) continue;
    const unread = visibleMessages(String(peer.port), messages, cursors[String(peer.port)] ?? 0);
    if (!unread.length) continue;
    const senders = [...new Set(unread.map(message => message.from))].slice(0, 3);
    // The bridge only accepts counts up to the same cap, so clamp here instead
    // of sending a hint it would reject; chrome_messages still pages through.
    const count = Math.min(unread.length, MESSAGE_UNREAD_MAX);
    peer.socket.send(JSON.stringify({ type: 'inbox', unread: count, senders }));
    delivered.push(String(peer.port));
  }
  return delivered;
}

async function sendAgentMessage(client, message, args) {
  const to = messageTarget(args.to);
  // Another agent writes this text, so drop control characters (escape
  // sequences, NUL) before storing it; newlines and tabs are kept.
  const text = args.text.replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '').trim();
  if (!text) throw new Error('MESSAGE_TEXT: text must not be blank');
  takeMessageSlot(client);
  const from = String(client.port);
  const state = await mutateStorage(async () => {
    const stored = await chrome.storage.local.get(MESSAGE_STORAGE_KEYS);
    const now = Date.now();
    const messages = pruneMessages(validMessages(stored.agentMessages), now);
    const entry = { id: messageSeq(stored, messages) + 1, at: now, from, to, text };
    messages.push(entry);
    const kept = messages.length > MESSAGE_LIMIT ? messages.slice(-MESSAGE_LIMIT) : messages;
    const cursors = validMessageCursors(stored.agentCursors);
    await chrome.storage.local.set({ agentMessages: kept, agentSeq: entry.id });
    return { entry, messages: kept, cursors };
  });
  const delivered = pushInbox(client, state.messages, state.cursors);
  sendResult(client, message, { result: { ...state.entry, delivered } });
}

async function readAgentMessages(client, message, args) {
  const port = String(client.port);
  const limit = args.limit ?? 20;
  const outcome = await mutateStorage(async () => {
    const stored = await chrome.storage.local.get(MESSAGE_STORAGE_KEYS);
    const raw = validMessages(stored.agentMessages);
    const messages = pruneMessages(raw, Date.now());
    const cursors = validMessageCursors(stored.agentCursors);
    const cursor = cursors[port] ?? 0;
    // `after` replays from an explicit id but never moves the saved cursor
    // backwards, so the next normal read continues where it left off.
    const start = args.after === undefined ? cursor : args.after;
    const visible = visibleMessages(port, messages, start);
    const unread = visibleMessages(port, messages, cursor);
    // A busy inbox is capped instead of failing: return the newest page the
    // bridge can report, so the reader catches up without dumping everything.
    const page = unread.length > MESSAGE_UNREAD_MAX ? visible.slice(-MESSAGE_UNREAD_MAX) : visible.slice(0, limit);
    const nextCursor = Math.max(cursor, page.length ? page[page.length - 1].id : cursor);
    const unreadAfter = visibleMessages(port, messages, nextCursor).length;
    const patch = {};
    if (messages.length !== raw.length) patch.agentMessages = messages;
    if (nextCursor !== cursor) {
      cursors[port] = nextCursor;
      patch.agentCursors = cursors;
    }
    if (Object.keys(patch).length) await chrome.storage.local.set(patch);
    return { messages: page, cursor: nextCursor, unread: unreadAfter };
  });
  sendResult(client, message, { result: outcome });
}

async function settleFailedLease(client, tabId, action, canceled = false) {
  if (tabId === undefined || leases.owner(tabId) !== client) return;
  // A failed command must never clear a tab that is waiting for native cleanup.
  if (leases.get(tabId)?.state === 'quarantined') return;
  if (action === 'close') { leases.quarantine(tabId, client); return; }
  if (controller.attached.has(tabId)) return;
  if (controller.pendingCleanup.has(tabId)) { leases.quarantine(tabId, client); return; }
  // A canceled command keeps its bridge claim, so the lease stays with this
  // connection until an explicit release, a close or a disconnect.
  if (canceled) return;
  leases.release(tabId, client);
}

async function tabBrief(tabId) {
  try {
    const tab = await chrome.tabs.get(tabId);
    const state = controller.attached.get(tabId);
    return { tabId, title: responsePrefix(state, String(tab.title ?? ''), 300), url: responsePrefix(state, String(tab.url ?? ''), 2000) };
  } catch {
    return { tabId };
  }
}

// Close only tabs this connection created with chrome_open. A tab the user
// already had stays open even when this connection claimed it, because closing
// user tabs is never a cleanup side effect.
async function cleanupOpenedTabs(client, args, signal) {
  const keep = new Set(args.keep ?? []);
  const opened = [...client.opened];
  const targets = opened.filter(tabId => !keep.has(tabId));
  const kept = await Promise.all(opened.filter(tabId => keep.has(tabId)).map(tabBrief));
  if (args.dryRun) {
    const wouldClose = [];
    const skipped = [];
    for (const tabId of targets) {
      const owner = leases.owner(tabId);
      if (owner && owner !== client) skipped.push({ tabId, error: 'TAB_OWNED_BY_ANOTHER_HARNESS' });
      else wouldClose.push(await tabBrief(tabId));
    }
    return { dryRun: true, wouldClose, kept, closed: [], failed: skipped, note: 'Dry run: nothing was closed.' };
  }
  const closed = [];
  const failed = [];
  const forceClose = await forceCloseBeforeUnload();
  for (const tabId of targets) {
    signal.throwIfAborted();
    const owner = leases.owner(tabId);
    if (owner && owner !== client) {
      client.opened.delete(tabId);
      forgetIdleTab(tabId);
      failed.push({ tabId, error: 'TAB_OWNED_BY_ANOTHER_HARNESS: another Harness claimed this tab; cleanup left it alone' });
      continue;
    }
    const brief = await tabBrief(tabId);
    try {
      // Close while the debugger session is still attached so a beforeunload
      // prompt can be accepted. closeTab removes the tab and drops local state;
      // the lease is released explicitly below.
      signal.throwIfAborted();
      await closeOnce(client, tabId, `cleanup ${client.port}`, beforeClose => controller.closeTab(tabId, signal, { force: forceClose, attachIfNeeded: true, beforeClose }), { signal });
      closed.push(brief);
    } catch (error) {
      const message = String(error?.message ?? error).slice(0, 500);
      if (/No tab with id|Invalid tab ID/i.test(message)) {
        leases.release(tabId, client);
        client.opened.delete(tabId);
        forgetIdleTab(tabId);
        closed.push(brief);
      } else {
        failed.push({ ...brief, error: message });
      }
    }
  }
  return {
    dryRun: false,
    closed,
    kept,
    failed,
    note: failed.length ? 'Some closes were not confirmed; inspect the tab list.' : closed.length ? 'Closed tabs opened by this Harness. User-opened tabs and other Harnesses are untouched.' : 'No tabs opened by this Harness were open.',
  };
}

// A handoff waits for the user for up to 600 seconds; its command deadline
// follows timeoutSec (plus a small grace) and must be accepted here. Every other
// command keeps the tight generic bound.
function commandDeadlineMs(message) {
  if (message.action === 'handoff') {
    const timeoutSec = Number.isFinite(message.args?.timeoutSec) ? message.args.timeoutSec : 300;
    return Math.min(Math.max(timeoutSec, 10), 600) * 1000 + 7000;
  }
  return 20000;
}

async function handleCommand(client, message) {
  const id = message.id;
  if (typeof id !== 'string' || id.length > 200 || !Number.isFinite(message.deadline) || message.deadline <= Date.now() || message.deadline > Date.now() + commandDeadlineMs(message)) {
    throw new Error('Invalid command deadline');
  }
  if (client.tasks.has(id)) {
    sendResult(client, message, failResult(message.action, message, 'DUPLICATE_COMMAND_ID: this command id is already running'));
    return;
  }
  const action = message.action;
  let args;
  try {
    args = validateArgs(`chrome_${action}`, message.args, undefined, true);
  } catch (error) {
    sendResult(client, message, failResult(action, message, error));
    return;
  }
  // Inbox tools only touch extension storage: they need no tab, input lock,
  // lease or controller access, so they never take a busy tab or a task slot.
  if (action === 'send_message' || action === 'messages') {
    try {
      if (action === 'send_message') await sendAgentMessage(client, message, args);
      else await readAgentMessages(client, message, args);
    } catch (error) {
      sendResult(client, message, failResult(action, message, error));
    }
    return;
  }
  const tabId = Number.isSafeInteger(args.tabId) ? args.tabId : undefined;
  if (tabId !== undefined) touchIdleTab(tabId);
  const lease = tabId === undefined ? undefined : leases.get(tabId);
  if (lease?.state === 'quarantined') {
    sendResult(client, message, failResult(action, message, 'TAB_LEASE_QUARANTINED: this tab did not finish native cleanup; reload the extension to clear it'));
    return;
  }
  if (lease?.state === 'closing') {
    sendResult(client, message, failResult(action, message, 'TAB_LEASE_CLOSING: this tab is being cleaned up; retry after cleanup settles'));
    return;
  }
  if (tabId !== undefined && closingTabs.has(tabId)) {
    sendResult(client, message, failResult(action, message, 'TAB_BUSY: this tab is being closed; inspect it before retrying'));
    return;
  }
  if (tabId !== undefined && busyTabs.has(tabId)) {
    sendResult(client, message, failResult(action, message, 'TAB_BUSY: another command is already running on this tab'));
    return;
  }
  if (action === 'claim' && tabId !== undefined) {
    try {
      leases.acquire(tabId, client);
      // A tab opened by another session is no longer idle bookkeeping for that
      // session once this connection takes it over.
      if (!client.opened.has(tabId)) {
        for (const other of clients.values()) other.opened.delete(tabId);
        forgetIdleTab(tabId);
      }
    } catch (error) { sendResult(client, message, failResult(action, message, error)); return; }
  } else if (action === 'release' || action === 'close') {
    const owner = tabId === undefined ? undefined : leases.owner(tabId);
    if (!owner) { sendResult(client, message, failResult(action, message, 'TAB_NOT_LEASED: claim the tab first')); return; }
    if (owner !== client) { sendResult(client, message, failResult(action, message, 'TAB_OWNED_BY_ANOTHER_HARNESS: another Harness has claimed this tab; use another tab or release it there')); return; }
  } else if (tabId !== undefined) {
    const owner = leases.owner(tabId);
    if (!owner) { sendResult(client, message, failResult(action, message, 'TAB_NOT_LEASED: claim the tab first')); return; }
    if (owner !== client) { sendResult(client, message, failResult(action, message, 'TAB_OWNED_BY_ANOTHER_HARNESS: another Harness has claimed this tab; use another tab or release it there')); return; }
  }

  const cancellation = new AbortController();
  let finish;
  const done = new Promise(resolve => { finish = resolve; });
  const task = { id, client, tabId, cancellation, done };
  client.tasks.set(id, task);
  if (tabId !== undefined) busyTabs.set(tabId, task);
  // Reuse the command cancellation so late native input stays locked until
  // debugger cleanup. Never resolve a competing timeout promise early.
  const commandMs = message.deadline - Date.now();
  const planMs = action === 'batch' ? args.budget?.timeoutMs : undefined;
  const expires = performance.now() + (planMs ?? Infinity);
  let planExpired = false;
  const expire = () => {
    if (cancellation.signal.aborted) return;
    planExpired = planMs !== undefined && planMs < commandMs;
    cancellation.abort();
  };
  const deadline = setTimeout(expire, Math.min(commandMs, planMs ?? Infinity));
  let response;
  let releaseInput;
  let openedTabId;
  let cleanupFailed = false;
  const started = performance.now();
  const state = controller.attached.get(tabId);
  const initialSwitches = state?.tabSwitches ?? 0;
  const stats = {};
  let inputQueueMs = 0;
  const beginInput = async () => {
    const queued = performance.now();
    try { releaseInput = await acquireInput(cancellation.signal); }
    finally { inputQueueMs += performance.now() - queued; }
    try { await applyMode(); }
    catch (error) { lastError = error.message; }
  };
  const options = {
    stats,
    checkLease() {
      if (performance.now() >= expires) expire();
      cancellation.signal.throwIfAborted();
      if (leases.owner(tabId) !== client || busyTabs.get(tabId) !== task || client.tasks.get(id) !== task) throw new Error('TAB_NOT_LEASED: ownership changed during batch');
    },
    async withInput(work) {
      if (releaseInput) return work();
      await beginInput();
      try { return await work(); }
      finally {
        // Cancellation may leave native input in flight. Keep the lock
        // until the outer cleanup settles that tab's debugger session.
        if (!cancellation.signal.aborted && !controller.pendingCleanup.has(tabId)) {
          releaseInput?.();
          releaseInput = undefined;
        }
      }
    },
  };
  if (action === 'open') {
    options.onTabCreated = tabId => {
      openedTabId = tabId;
      const reserved = leases.reserve(tabId, client);
      if (reserved) {
        client.opened.add(tabId);
        trackIdleTab(client.port, tabId);
      }
      return reserved;
    };
  }
  try {
    if (needsInputLock(action, args)) await beginInput();
    const commandArgs = action === 'close' && args.force === undefined
      ? { ...args, force: await forceCloseBeforeUnload() }
      : args;
    const execute = () => controller.execute(action, commandArgs, cancellation.signal, options);
    if (action === 'close') response = { result: await closeOnce(client, tabId, `chat ${client.port}`, beforeClose => {
      options.beforeClose = beforeClose;
      return execute();
    }, { manual: true, signal: cancellation.signal }) };
    else response = { result: action === 'cleanup' ? await cleanupOpenedTabs(client, args, cancellation.signal) : await execute() };
  } catch (error) {
    response = failResult(action, message, error);
  } finally {
    clearTimeout(deadline);
    if (planExpired) {
      const error = new Error('PLAN_TIMEOUT: worker budget exhausted; inspect the page before continuing, do not replay the plan');
      error.failure = { code: 'PLAN_TIMEOUT', message: error.message, actionSent: null, retry: 'inspect' };
      response = failResult(action, message, error);
    }
    try {
      if (tabId !== undefined && leases.owner(tabId) === client && (cancellation.signal.aborted || controller.pendingCleanup.has(tabId))) {
        // A canceled command detaches without reporting a release: the bridge
        // still holds its claim, so the lease must survive the cleanup.
        try { await controller.detachTab(tabId, cancellation.signal.aborted ? 'canceled' : 'released'); }
        catch (error) {
          cleanupFailed = true;
          leases.quarantine(tabId, client);
          client.lastError = String(error.message).slice(0, 2000);
          portErrors.set(client.port, client.lastError);
        }
        if (controller.attached.has(tabId) || controller.pendingCleanup.has(tabId)) {
          cleanupFailed = true;
          leases.quarantine(tabId, client);
          client.lastError = 'BROWSER_CLEANUP_PENDING: native cleanup did not settle; reload the extension before touching this tab';
          portErrors.set(client.port, client.lastError);
        } else if (leases.get(tabId)?.state !== 'quarantined' && (action === 'close' || !cancellation.signal.aborted)) {
          // The host drops its claim on close. Only a close canceled before
          // dispatch may hand the tab back; sent closes stay quarantined.
          leases.release(tabId, client);
        }
      }
    } finally {
      client.tasks.delete(id);
      if (tabId !== undefined && busyTabs.get(tabId) === task) busyTabs.delete(tabId);
      releaseInput?.();
      finish();
    }
  }
  if (!response.error) {
    if ((action === 'release' || action === 'close') && tabId !== undefined) leases.release(tabId, client);
  } else {
    await settleFailedLease(client, openedTabId ?? tabId, action, cancellation.signal.aborted);
    // Report the final lease state, not a guess based on the debugger error.
    // A canceled command or a quarantined lease must not authorize a handoff.
    if (tabId !== undefined && !cancellation.signal.aborted && !leases.get(tabId)) response.leaseReleased = true;
  }
  // An unresolved native cleanup must not acknowledge the command: the bridge
  // would release its lock while Chrome may still dispatch the old work.
  if (cleanupFailed) {
    try { client.socket?.close(); } catch {}
    return;
  }
  response.metrics = {
    browserMs: Math.max(0, performance.now() - started - inputQueueMs),
    inputQueueMs,
    tabSwitches: (state?.tabSwitches ?? 0) - initialSwitches,
    ...(stats.pageWaitMs === undefined && response.result?.waitedMs === undefined
      ? {} : { pageWaitMs: stats.pageWaitMs ?? response.result.waitedMs }),
  };
  sendResult(client, message, response);
}

async function disconnectAll() {
  lifecycleEpoch++;
  reconnects.clear();
  portErrors.clear();
  const current = [...clients.values()];
  const oldClients = new Set(current);
  for (const client of current) {
    client.revoked = true;
    if (clients.get(client.port) === client) clients.delete(client.port);
    client.abortStart?.();
    try { client.socket?.close(); } catch {}
  }
  await mutateStorage(async () => {
    const stored = await readStored();
    const connections = validConnections(stored.connections);
    // A completed pairing is user state and survives disconnect. Only a token
    // written by a handshake that never reached ready is rolled back.
    const keep = connections.filter(item => {
      const client = current.find(candidate => candidate.port === item.port);
      if (!client?.persist.wrote) return true;
      return Boolean(client.persist.wasSaved || client.persist.committed);
    });
    await chrome.storage.local.set({ connections: keep, enabled: false });
    await chrome.storage.local.remove('token');
  });
  await chrome.alarms.clear('reconnect');
  await Promise.all(current.map(client => drainClient(client)));
  // Never reset the whole controller here: a new connection may already own
  // tabs while the old cleanup is still settling.
  for (const [tabId, entry] of leases.entries) {
    if (!oldClients.has(entry.client)) continue;
    if (entry.state === 'quarantined' || entry.state === 'closing' || controller.attached.has(tabId) || controller.pendingCleanup.has(tabId)) leases.quarantine(tabId, entry.client);
    else leases.release(tabId, entry.client);
  }
  updateBadge();
}

async function forgetConnection(port) {
  // Revoke the current connection and cancel pending restores synchronously,
  // before the first await. A concurrent explicit pairing must not receive the
  // soon-to-retire client.
  lifecycleEpoch++;
  reconnects.cancel(port);
  forgottenPorts.add(port);
  const intent = beginIntent(port);
  portErrors.delete(port);
  const client = clients.get(port);
  const retiring = client ? retireClient(client) : undefined;
  const remove = () => mutateStorage(async () => {
    const stored = await readStored();
    const connections = validConnections(stored.connections).filter(item => item.port !== port);
    await chrome.storage.local.set({ connections, ...(connections.length ? {} : { enabled: false }) });
    await chrome.storage.local.remove('token');
    return connections.length;
  });
  let remaining = await remove();
  if (retiring) await retiring;
  // A newer explicit pairing on the same port wins. Do not erase its token.
  if (portIntents.get(port) !== intent) { updateBadge(); return; }
  // A handshake that was already past the admission fence may have written a
  // token while cleanup ran. Remove it once more.
  remaining = await remove();
  if (!remaining) await chrome.alarms.clear('reconnect');
  updateBadge();
}

async function restoreConnections() {
  if (restoring) return restoring;
  restoring = (async () => {
    const epoch = lifecycleEpoch;
    await migration;
    if (epoch !== lifecycleEpoch) return;
    const { connections, enabled: auto } = await savedConnections();
    if (epoch !== lifecycleEpoch) return;
    if (!auto || !connections.length) { await chrome.alarms.clear('reconnect'); updateBadge(); return; }
    if (connections.length > MAX_CONNECTIONS) lastError = `TOO_MANY_CONNECTIONS: only the first ${MAX_CONNECTIONS} saved Harness connections are restored`;
    // Each missing port is attempted independently; one healthy peer must not
    // suppress recovery of another. The captured epoch cancels a stale restore
    // after disconnect or forget.
    await Promise.allSettled(connections.slice(0, MAX_CONNECTIONS).map(({ port }) => {
      if (epoch !== lifecycleEpoch) return null;
      if (clients.get(port)?.connected || reconnects.draining(port)) return null;
      return connectPort(port, { restoreEpoch: epoch }).catch(error => { lastError = String(error.message).slice(0, 2000); });
    }));
    if (epoch !== lifecycleEpoch) { updateBadge(); return; }
    // Create the retry alarm only after the admission-fenced attempts. A delayed
    // create can no longer race with disconnect/forget and revive a peer.
    await chrome.alarms.create('reconnect', { periodInMinutes: 0.5 });
    updateBadge();
  })();
  try { await restoring; } finally { restoring = undefined; }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id) return false;
  // The confirmation window answers for a protected origin; it is a separate
  // extension page with no other privileges.
  if (sender.url === chrome.runtime.getURL('confirm.html')) {
    if (message?.type !== 'protected-site-answer') return false;
    Promise.resolve(controller.resolveProtection(String(message.nonce ?? ''), Boolean(message.allow)))
      .then(result => respond({ ok: true, ...result }))
      .catch(error => respond({ ok: false, error: String(error?.message ?? error).slice(0, 500) }));
    return true;
  }
  if (sender.url !== chrome.runtime.getURL('popup.html')) return false;
  (async () => {
    if (message.action === 'connect') {
      const raw = String(message.code ?? '').trim();
      const suppliedPort = message.port === undefined || String(message.port).trim() === '' ? undefined : popupPort(message.port);
      let port;
      let code;
      if (raw) {
        const parsed = classifyPairingCode(raw);
        if (!parsed) throw new Error('Enter the 8-character pairing code from Harness.');
        if (parsed.kind === 'encoded') {
          if (suppliedPort !== undefined && suppliedPort !== parsed.port) throw new Error(`PAIRING_CODE_PORT_MISMATCH: this code belongs to port ${parsed.port}; clear or update the port field`);
          port = parsed.port;
        } else {
          port = suppliedPort ?? PORT;
        }
        code = parsed.code;
      } else {
        port = suppliedPort ?? PORT;
      }
      const host = message.host === undefined ? undefined : normalizeServerHost(message.host);
      await connectPort(port, { ...(code ? { code } : {}), ...(host === undefined ? {} : { host }) });
      // Persist only after the handshake succeeded: a typo must not replace the
      // address that reconnect uses. A token is stored with its own host, so a
      // failure here leaves the previous pairing intact.
      if (host !== undefined) await chrome.storage.local.set({ serverHost: host });
    } else if (message.action === 'disconnect') await disconnectAll();
    else if (message.action === 'forget') await forgetConnection(popupPort(message.port));
    else if (message.action !== 'status') throw new Error('Unknown action');
    const { connections, enabled: auto } = await savedConnections();
    const connected = [...clients.values()].some(client => client.connected);
    return {
      // Old single-connection fields stay for the first-generation popup.
      connected,
      paired: connections.length > 0,
      reconnecting: auto && !connected,
      connections: connections.map(item => {
        const client = clients.get(item.port);
        return { port: item.port, host: client?.host ?? item.host ?? null, name: client?.name ?? item.name ?? null, connected: Boolean(client?.connected), version: client?.version ?? null, error: client?.lastError || portErrors.get(item.port) || '' };
      }),
      enabled: auto,
      // Feature negotiation: an agent can compare these with the tools the
      // Harness exposes before relying on a capability the installed build lacks.
      capabilities: CAPABILITIES,
      version: chrome.runtime.getManifest().version,
      error: lastError,
      idle: await idleSummary(),
      tabs: (await chrome.tabs.query({})).filter(tab => controller.attached.has(tab.id)).map(tab => ({ id: tab.id,
        title: responsePrefix(controller.attached.get(tab.id), String(tab.title ?? ''), 300), attached: true })),
    };
  })().then(result => respond({ ok: true, ...result }), error => respond({ ok: false, error: error.message }));
  return true;
});

chrome.tabs.onRemoved.addListener(tabId => {
  if (leases.get(tabId)?.state === 'quarantined') leases.release(tabId);
  for (const client of clients.values()) client.opened.delete(tabId);
  forgetIdleTab(tabId);
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  // The popup writes this setting; applying it here makes the toggle take
  // effect immediately instead of after the next worker start.
  if (changes.foregroundMode) applyMode().catch(error => { lastError = error.message; });
  if (changes[IDLE_SETTING]) syncIdleAlarm().catch(error => { lastError = error.message; });
});
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === 'reconnect') restoreConnections().catch(error => { lastError = error.message; });
  else if (alarm.name === IDLE_ALARM) sweepIdleTabs().catch(error => { lastError = error.message; });
});
chrome.runtime.onStartup.addListener(() => {
  restoreConnections().catch(error => { lastError = error.message; });
  syncIdleAlarm().catch(error => { lastError = error.message; });
});
// Menus survive worker restarts, so creating the item again is expected; the
// helper swallows the duplicate-id error.
chrome.runtime.onInstalled.addListener(createTabReferenceMenu);
createTabReferenceMenu();
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== TAB_REFERENCE_MENU_ID) return;
  copyTabReference(tab).catch(error => {
    lastError = `COPY_REFERENCE_FAILED: ${error.message}`;
    console.warn('dsh-chrome-use: could not copy the tab reference', error);
  });
});
restoreConnections().catch(error => { lastError = error.message; });
syncIdleAlarm().catch(error => { lastError = error.message; });
