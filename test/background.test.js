import test from 'node:test';
import assert from 'node:assert/strict';
import { CAPABILITIES, PARALLEL_TABS } from '../extension/protocol.js';
import { encodePairingCode } from '../extension/pairing-code.js';
import { IDLE_CLOSE_MS } from '../extension/idle-tabs.js';

async function until(predicate, timeout = 2000) {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeout) throw new Error('condition not reached in time');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

async function fixture(t, initial = {}) {
  const stored = { ...initial };
  const session = {};
  const listeners = {};
  const sockets = [];
  const alarms = new Set();
  const tabUrls = new Map();
  const readyTokens = new Map();
  const readyNames = new Map();
  const heldReady = new Set();
  let autoReady = true;
  let nextTabId = 9;
  // Chrome keeps every listener. Keeping them all matters for onRemoved: the
  // controller tracks debugger state and background.js tracks idle state.
  const event = name => ({
    addListener(fn) {
      const registered = listeners[`${name}Listeners`] ??= [];
      registered.push(fn);
      listeners[name] = (...args) => { for (const each of registered) each(...args); };
    },
  });
  const originalChrome = globalThis.chrome;
  const originalSocket = globalThis.WebSocket;
  const contextMenus = new Map();
  const offscreenDocs = [];
  const runtimeMessages = [];
  let sendMessageResult = { ok: true };
  let sendMessageFailures = 0;
  const runtime = {
    id: 'test-extension',
    getURL: file => `chrome-extension://test-extension/${file}`,
    getManifest: () => ({ version: '0.1.1' }),
    onMessage: event('message'),
    onStartup: event('startup'),
    onInstalled: event('installed'),
    lastError: undefined,
    getContexts: async ({ contextTypes, documentUrls } = {}) => {
      if (!contextTypes?.includes('OFFSCREEN_DOCUMENT')) return [];
      const docs = offscreenDocs.map(doc => ({ contextType: 'OFFSCREEN_DOCUMENT', documentUrl: runtime.getURL(doc.url) }));
      return documentUrls ? docs.filter(doc => documentUrls.includes(doc.documentUrl)) : docs;
    },
    sendMessage: async message => {
      if (sendMessageFailures > 0) {
        sendMessageFailures--;
        throw new Error('Could not establish connection. Receiving end does not exist.');
      }
      runtimeMessages.push(message);
      return sendMessageResult;
    },
  };
  const api = {
    runtime,
    i18n: {
      getMessage(key) {
        if (key === 'tabReferenceMenuTitle') return '复制 DSH Chrome Use 引用';
        if (key === 'handoffDone') return '我做完了';
        return '';
      },
    },
    contextMenus: {
      onClicked: event('contextMenuClicked'),
      create(options, callback) {
        queueMicrotask(() => {
          if (contextMenus.has(options.id)) runtime.lastError = { message: 'Cannot create item with duplicate id' };
          else {
            contextMenus.set(options.id, options);
            runtime.lastError = undefined;
          }
          callback?.();
        });
      },
    },
    offscreen: {
      createDocument: async options => { offscreenDocs.push(options); },
      closeDocument: async () => {},
    },
    storage: {
      local: {
        get: async () => ({ ...stored }),
        set: async value => { Object.assign(stored, value); },
        remove: async key => { delete stored[key]; },
      },
      session: {
        get: async key => ({ [key]: session[key] }),
        set: async value => { Object.assign(session, value); },
        remove: async key => { delete session[key]; },
      },
      onChanged: event('storageChanged'),
    },
    action: { setBadgeText() {}, setBadgeBackgroundColor() {} },
    alarms: { onAlarm: event('alarm'), create: async name => alarms.add(name), clear: async name => alarms.delete(name) },
    tabs: {
      onRemoved: event('removed'),
      query: async () => [],
      get: async id => ({ id, url: tabUrls.get(id) ?? 'https://example.com/', windowId: 1 }),
      create: async () => { const id = nextTabId++; tabUrls.set(id, 'about:blank'); return { id, url: 'about:blank', windowId: 1 }; },
      group: async options => { listeners.group?.({ options }); return 77; },
      update: async (id, info) => ({ id, ...info }),
      remove: async id => { tabUrls.delete(id); listeners.removed?.(id); },
    },
    windows: { update: async (id, info) => ({ id, ...info }) },
    tabGroups: { query: async () => [], update: async () => {} },
    downloads: { search: async () => [] },
    debugger: {
      onDetach: event('detach'),
      onEvent: event('debugEvent'),
      getTargets: async () => [],
      attach: async () => {},
      detach: async () => {},
      sendCommand: async (target, method, params) => {
        if (method === 'Page.navigate') tabUrls.set(target.tabId, params.url);
        return {};
      },
    },
  };
  globalThis.chrome = api;
  globalThis.WebSocket = class {
    static OPEN = 1;
    readyState = 1;
    sent = [];
    constructor(url) {
      this.url = url;
      this.port = Number(/:(\d+)\/bridge$/.exec(url)?.[1]);
      this.pendingReady = undefined;
      sockets.push(this);
      queueMicrotask(() => { if (this.readyState === 1) this.onopen?.(); });
    }
    send(body) {
      if (this.readyState !== 1) return;
      const message = JSON.parse(body);
      this.sent.push(message);
      if (message.type !== 'auth' && message.type !== 'pair') return;
      const reply = () => {
        if (this.readyState !== 1) return;
        const name = readyNames.get(this.port);
        this.onmessage?.({ data: JSON.stringify({ type: 'ready', protocol: 1, token: readyTokens.get(this.port) ?? 'a'.repeat(64), ...(name ? { name } : {}) }) });
      };
      if (autoReady && !heldReady.has(this.port)) queueMicrotask(reply);
      else this.pendingReady = reply;
    }
    close(code = 1000) {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.onclose?.({ code });
    }
  };
  // Separate module instances model a newly started extension worker. No browser or network is used.
  await import(`../extension/background.js?test=${crypto.randomUUID()}`);
  const message = (action, extra = {}) => new Promise(resolve => listeners.message({ action, ...extra }, { id: runtime.id, url: runtime.getURL('popup.html') }, resolve));
  const settled = () => new Promise(resolve => setImmediate(resolve));
  const socketFor = port => [...sockets].reverse().find(socket => socket.port === port && socket.readyState === 1);
  const socketCount = port => sockets.filter(socket => socket.port === port).length;
  const commandOn = (port, id, action, args = {}) => {
    const socket = socketFor(port);
    if (!socket) throw new Error(`no open socket on ${port}`);
    return socket.onmessage({ data: JSON.stringify({ type: 'command', id, action, args, deadline: Date.now() + 5000 }) });
  };
  const defaultPort = () => socketFor(18791) ? 18791 : socketFor(18793) ? 18793 : sockets[0]?.port;
  const command = (id, action, args = {}) => commandOn(defaultPort(), id, action, args);
  const releaseReady = port => {
    heldReady.delete(port);
    const socket = [...sockets].reverse().find(item => item.port === port && item.readyState === 1);
    socket?.pendingReady?.();
  };
  t.after(async () => {
    await message('disconnect');
    globalThis.chrome = originalChrome;
    globalThis.WebSocket = originalSocket;
  });
  await settled();
  await settled();
  return {
    stored, session, sockets, alarms, listeners, message, settled, command, commandOn, socketFor, socketCount,
    api, readyTokens, heldReady, setReadyName: (port, name) => readyNames.set(port, name),
    holdReady: port => { autoReady = false; heldReady.add(port); },
    releaseReady,
    setNextTabId: id => { nextTabId = id; },
    setAutoReady: value => { autoReady = value; },
    setSendMessageResult: value => { sendMessageResult = value; },
    setSendMessageFailures: value => { sendMessageFailures = value; },
    contextMenus, offscreenDocs, runtimeMessages,
    tabUrls,
  };
}

test('canceling a pairing during optional compilation cannot consume or free the retry slot', async t => {
  const { initRust } = await import('../extension/rust-core.js');
  const gate = Promise.withResolvers();
  // Node 22 also compiles Undici's parser on first access to WebSocket.
  // Delay only the fixture, never the runtime's unrelated compilations.
  const bytes = new Uint8Array(1);
  const compile = WebAssembly.compile;
  t.mock.method(WebAssembly, 'compile', (source, ...rest) => source === bytes ? gate.promise : compile(source, ...rest));
  const loading = initRust(bytes);
  const { message, socketCount, settled, setAutoReady, releaseReady } = await fixture(t, {
    connections: Array.from({ length: 9 }, (_, i) => ({ port: 18820 + i, token: String(i).repeat(64) })), enabled: false,
  });
  setAutoReady(false);
  const pair = port => message('connect', { port, code: '12345678' });
  const first = pair(18802);
  await settled();
  await message('disconnect');
  const retry = pair(18802);
  await settled();
  assert.equal(socketCount(18802), 0);
  gate.reject(new Error('synthetic compile failure'));
  assert.equal(await loading, false);
  assert.match((await first).error, /COMMAND_CANCELED/);
  await until(() => socketCount(18802) === 1);
  assert.match((await pair(18803)).error, /TOO_MANY_CONNECTIONS/);
  assert.equal(socketCount(18803), 0);
  releaseReady(18802);
  assert.equal((await retry).ok, true);
});

test('a stored host that no longer validates is dropped instead of dialled on loopback', async t => {
  const { sockets, message } = await fixture(t, {
    connections: [{ port: 18791, token: 'a'.repeat(64), host: 'example.com' }],
    enabled: true,
  });
  assert.equal(sockets.length, 0, 'an untrusted address must not be replaced with loopback');
  const status = await message('status');
  assert.equal(status.connections.length, 0);
  assert.equal(status.paired, false);
});

test('a saved token is never sent to a different machine', async t => {
  const saved = [{ port: 18791, token: 'a'.repeat(64), host: '127.0.0.1' }];
  const { sockets, stored, message } = await fixture(t, { connections: saved, enabled: true });
  const before = sockets.length;
  const result = await message('connect', { host: '192.168.1.20' });
  assert.match(result.error, /PAIRING_REQUIRED/);
  assert.equal(sockets.length, before, 'no socket may be opened to the other machine');
  assert.deepEqual(stored.connections, saved);
  assert.equal(stored.serverHost, undefined, 'a failed attempt must not replace the saved address');
});

test('a reconnect dials the address the token was paired with, not the global one', async t => {
  const { sockets } = await fixture(t, {
    connections: [{ port: 18791, token: 'a'.repeat(64), host: '127.0.0.1' }],
    serverHost: '192.168.1.20',
    enabled: true,
  });
  assert.equal(sockets.length, 1);
  assert.equal(sockets[0].url, 'ws://127.0.0.1:18791/bridge');
  assert.equal(sockets[0].sent[0].type, 'auth');
});

test('worker startup migrates the legacy token to port 18791 and disconnect keeps it but disables reconnect', async t => {
  const { sockets, alarms, stored, message, listeners, settled } = await fixture(t, { token: 'a'.repeat(64), enabled: true, foregroundMode: false });
  assert.equal(sockets.length, 1);
  assert.equal(sockets[0].url, 'ws://127.0.0.1:18791/bridge');
  assert.equal(sockets[0].sent[0].type, 'auth');
  assert.equal(sockets[0].sent[0].code, undefined);
  assert.deepEqual(sockets[0].sent[0].features, CAPABILITIES);
  assert.deepEqual(stored.connections, [{ port: 18791, token: 'a'.repeat(64), host: '127.0.0.1' }]);
  assert.equal(stored.token, undefined);
  const status = await message('status');
  assert.equal(status.connected, true);
  assert.equal(status.paired, true);
  assert.deepEqual(status.connections.map(row => row.port), [18791]);
  assert.equal(alarms.has('reconnect'), true);
  await message('disconnect');
  assert.equal(stored.enabled, false);
  assert.deepEqual(stored.connections, [{ port: 18791, token: 'a'.repeat(64), host: '127.0.0.1' }]);
  listeners.alarm({ name: 'reconnect' });
  await settled();
  assert.equal(sockets.length, 1);
  assert.equal(alarms.has('reconnect'), false);
});

test('a saved pair waits for Connect, then reconnects without a code and restores the missing peer', async t => {
  const { sockets, message, listeners, settled, socketFor, socketCount } = await fixture(t, {
    connections: [{ port: 18791, token: 'a'.repeat(64) }, { port: 18793, token: 'b'.repeat(64) }],
    enabled: false,
  });
  assert.equal(sockets.length, 0);
  assert.equal((await message('status')).paired, true);
  await message('connect', { port: 18791 });
  await message('connect', { port: 18793 });
  assert.equal(socketFor(18791).sent[0].type, 'auth');
  assert.equal(socketFor(18793).sent[0].type, 'auth');
  socketFor(18793).close();
  listeners.alarm({ name: 'reconnect' });
  await until(() => socketCount(18793) === 2);
  assert.equal(socketCount(18791), 1); // one original, never a duplicate
  await settled();
  assert.equal((await message('status')).connected, true);
});

test('an unchanged reconnect skips storage mutations but a renamed peer persists', async t => {
  const { api, message, setReadyName, stored, socketFor } = await fixture(t, {
    connections: [{ port: 18791, token: 'a'.repeat(64), host: '127.0.0.1' }], enabled: true,
  });
  socketFor(18791).close();
  const { set, remove } = api.storage.local;
  const writes = [];
  api.storage.local.set = async values => { writes.push(Object.keys(values)); await set(values); };
  api.storage.local.remove = async key => { writes.push([key]); await remove(key); };
  assert.equal((await message('connect', { port: 18791 })).connected, true);
  assert.deepEqual(writes, []);
  socketFor(18791).close();
  setReadyName(18791, 'Renamed');
  assert.equal((await message('connect', { port: 18791 })).connected, true);
  assert.deepEqual(writes, [['connections', 'enabled']]);
  assert.equal(stored.connections[0].name, 'Renamed');
});

test('a bridge name is saved and shown in status, and survives a reconnect without one', async t => {
  const { message, setReadyName, stored, socketFor, settled } = await fixture(t, {
    connections: [{ port: 18791, token: 'a'.repeat(64) }],
    enabled: false,
  });
  setReadyName(18791, 'Codex');
  await message('connect', { port: 18791 });
  await settled();
  assert.deepEqual(stored.connections, [{ port: 18791, token: 'a'.repeat(64), host: '127.0.0.1', name: 'Codex' }]);
  let status = await message('status');
  assert.equal(status.connections[0].name, 'Codex');
  socketFor(18791).close();
  setReadyName(18791, undefined);
  await message('connect', { port: 18791 });
  await settled();
  status = await message('status');
  assert.equal(status.connections[0].name, 'Codex');
});

test('disconnect cancels a Connect before it has read saved state', async t => {
  const { api, message, sockets } = await fixture(t, {
    connections: [{ port: 18791, token: 'a'.repeat(64) }],
    enabled: false,
  });
  const get = api.storage.local.get;
  let releaseRead;
  let gated = false;
  api.storage.local.get = async keys => {
    if (!gated) {
      gated = true;
      await new Promise(resolve => { releaseRead = resolve; });
    }
    return get(keys);
  };
  const connecting = message('connect', { port: 18791 });
  await until(() => gated);
  const disconnecting = message('disconnect');
  releaseRead();
  const [result] = await Promise.all([connecting, disconnecting]);
  assert.equal(result.ok, false);
  assert.equal(sockets.length, 0);
});

test('tab-switching commands are FIFO across tabs while reads remain parallel', async t => {
  const { api, command, settled } = await fixture(t, {
    connections: [{ port: 18791, token: 'a'.repeat(64) }], enabled: true, foregroundMode: false,
  });
  for (const tabId of [7, 8, 9, 10]) await command(`claim-${tabId}`, 'claim', { tabId });
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const focused = [];
  api.tabs.update = async (id, info) => {
    focused.push(id);
    if (id === 7) await gate;
    return { id, ...info };
  };
  const first = command('first', 'key', { tabId: 7, key: 'Enter' });
  await until(() => focused.length === 1);
  const second = command('second', 'key', { tabId: 8, key: 'Enter' });
  const third = command('third', 'key', { tabId: 9, key: 'Enter' });
  try {
    await command('read', 'tabs');
    await command('tab-read', 'screenshot', { tabId: 10 });
    await settled();
    assert.deepEqual(focused, [7]);
  } finally { release(); await Promise.all([first, second, third]); }
  assert.deepEqual(focused, [7, 8, 9]);
});

test('the popup foreground switch applies without restarting the worker', async t => {
  const { api, command, socketFor, stored, listeners, settled } = await fixture(t, {
    connections: [{ port: 18791, token: 'a'.repeat(64) }], enabled: true, foregroundMode: true,
  });
  await command('claim-mode', 'claim', { tabId: 7 });
  const original = api.debugger.sendCommand;
  api.debugger.sendCommand = async (target, method, params) => {
    if (method === 'Accessibility.getFullAXTree') {
      return { nodes: [{ role: { value: 'button' }, name: { value: 'Go' }, backendDOMNodeId: 42 }] };
    }
    if (method === 'DOM.resolveNode') return { object: { objectId: 'object' } };
    if (method === 'Runtime.callFunctionOn') return { result: { value: { performed: true } } };
    return original(target, method, params);
  };
  const socket = socketFor(18791);
  await command('find-mode', 'find', { tabId: 7, role: 'button' });
  const ref = socket.sent.find(item => item.id === 'find-mode').result.elements[0].ref;
  stored.foregroundMode = false;
  listeners.storageChanged({ foregroundMode: { newValue: false } }, 'local');
  await settled();
  await command('click-mode', 'click', { tabId: 7, ref });
  assert.equal(socket.sent.find(item => item.id === 'click-mode').result.inputMode, 'dom');
});

test('DOM clicks on another leased tab run during trusted input', async t => {
  const { api, command, socketFor } = await fixture(t, {
    connections: [{ port: 18791, token: 'a'.repeat(64) }], enabled: true, foregroundMode: false,
  });
  for (const tabId of [7, 8]) await command(`claim-${tabId}`, 'claim', { tabId });
  const original = api.debugger.sendCommand;
  api.debugger.sendCommand = async (target, method, params) => {
    if (method === 'Accessibility.getFullAXTree') {
      return { nodes: [{ role: { value: 'button' }, name: { value: 'Go' }, backendDOMNodeId: 42 }] };
    }
    if (method === 'DOM.resolveNode') return { object: { objectId: 'object' } };
    if (method === 'Runtime.callFunctionOn') return { result: { value: { performed: true } } };
    return original(target, method, params);
  };
  const socket = socketFor(18791);
  await command('find', 'find', { tabId: 8, role: 'button' });
  const ref = socket.sent.find(item => item.id === 'find').result.elements[0].ref;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const focused = [];
  api.tabs.update = async (id, info) => {
    focused.push(id);
    if (id === 7) await gate;
    return { id, ...info };
  };
  const first = command('key', 'key', { tabId: 7, key: 'Enter' });
  await until(() => focused.length === 1);
  const click = command('dom-click', 'click', { tabId: 8, ref });
  try {
    await until(() => socket.sent.some(item => item.id === 'dom-click'));
    const finished = socket.sent.find(item => item.id === 'dom-click');
    assert.equal(finished.result.inputMode, 'dom');
    assert.equal(finished.metrics.inputQueueMs, 0);
    assert.equal(finished.metrics.tabSwitches, 0);
    assert.deepEqual(focused, [7]);
  } finally {
    release();
    await Promise.all([first, click]);
  }
  assert.equal(socket.sent.find(item => item.id === 'key').metrics.tabSwitches, 1);
});

test('plan timeout holds the native input lock through cleanup and reports uncertain outcome', async t => {
  const { api, command, socketFor } = await fixture(t, {
    connections: [{ port: 18791, token: 'a'.repeat(64) }], enabled: true, foregroundMode: false,
  });
  for (const tabId of [7, 8]) await command(`claim-${tabId}`, 'claim', { tabId });
  const socket = socketFor(18791);
  const send = api.debugger.sendCommand;
  api.debugger.sendCommand = async (target, method, params) => method === 'Runtime.evaluate' && params.expression.includes('location.href')
    ? { result: { value: 'document' } } : send(target, method, params);
  const focused = [];
  api.tabs.update = async id => { focused.push(id); if (id === 7) return new Promise(() => {}); return { id }; };
  let release;
  let cleaning = false;
  const gate = new Promise(resolve => { release = resolve; });
  api.debugger.detach = async () => { cleaning = true; await gate; };
  const key = { action: 'key', args: { key: 'Tab' } };
  const first = command('plan', 'batch', { tabId: 7, plan: true, budget: { timeoutMs: 100 }, steps: [key, key] });
  await until(() => focused.length || resultOf(socket, 'plan'));
  assert.deepEqual(focused, [7]);
  const next = command('next', 'key', { tabId: 8, key: 'Tab' });
  try {
    await until(() => cleaning);
    assert.deepEqual(focused, [7]);
    assert.equal(resultOf(socket, 'plan'), undefined);
  } finally { release(); await Promise.all([first, next]); }
  assert.deepEqual(focused, [7, 8]);
  const { failure } = resultOf(socket, 'plan');
  assert.equal(failure.code, 'PLAN_TIMEOUT');
  assert.equal(failure.actionSent, null);
  assert.equal(failure.retry, 'inspect');
});

test('cancellation holds tab and input lock until detach completes and acknowledges cleanup', async t => {
  const { api, command, socketFor, settled } = await fixture(t, {
    connections: [{ port: 18791, token: 'a'.repeat(64) }], enabled: true, foregroundMode: false,
  });
  for (const tabId of [7, 8]) await command(`claim-${tabId}`, 'claim', { tabId });
  const socket = socketFor(18791);
  const focused = [];
  api.tabs.update = async (id, info) => {
    focused.push(id);
    if (id === 7) return new Promise(() => {});
    return { id, ...info };
  };
  let detached = false;
  let finishDetach;
  const detachGate = new Promise(resolve => { finishDetach = resolve; });
  api.debugger.detach = async () => { detached = true; await detachGate; };
  const first = command('first', 'key', { tabId: 7, key: 'Enter' });
  await until(() => focused.length === 1);
  const second = command('second', 'key', { tabId: 8, key: 'Enter' });
  socket.onmessage({ data: JSON.stringify({ type: 'cancel', id: 'first' }) });
  await until(() => detached);
  try {
    await settled();
    assert.deepEqual(focused, [7]);
    assert.equal(socket.sent.some(item => item.type === 'result' && item.id === 'first'), false);
    await command('early-claim', 'claim', { tabId: 7 });
    assert.match(socket.sent.find(item => item.id === 'early-claim').error, /TAB_BUSY/);
  } finally { finishDetach(); await Promise.all([first, second]); }
  const notification = socket.sent.findIndex(item => item.type === 'detached' && item.tabId === 7);
  const result = socket.sent.findIndex(item => item.type === 'result' && item.id === 'first');
  assert.ok(notification >= 0 && result > notification);
  assert.deepEqual(focused, [7, 8]);
});

test('unresolved cancellation cleanup closes the socket without acknowledging success', async t => {
  const { api, command, socketFor } = await fixture(t, {
    connections: [{ port: 18791, token: 'a'.repeat(64) }], enabled: true, foregroundMode: false,
  });
  await command('claim', 'claim', { tabId: 7 });
  let started = false;
  api.tabs.update = async () => { started = true; return new Promise(() => {}); };
  api.debugger.detach = () => new Promise(() => {});
  const socket = socketFor(18791);
  const work = command('canceled', 'key', { tabId: 7, key: 'Enter' });
  await until(() => started);
  await socket.onmessage({ data: JSON.stringify({ type: 'cancel', id: 'canceled' }) });
  await work;
  assert.equal(socket.readyState, 3);
  assert.equal(socket.sent.some(item => item.type === 'result' && item.id === 'canceled'), false);
});

test('canceling a queued input command removes it without blocking the next tab', async t => {
  const { api, command, socketFor } = await fixture(t, {
    connections: [{ port: 18791, token: 'a'.repeat(64) }], enabled: true, foregroundMode: false,
  });
  for (const tabId of [7, 8, 9]) await command(`claim-${tabId}`, 'claim', { tabId });
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const focused = [];
  api.tabs.update = async (id, info) => {
    focused.push(id);
    if (id === 7) await gate;
    return { id, ...info };
  };
  const first = command('first', 'key', { tabId: 7, key: 'Enter' });
  await until(() => focused.length === 1);
  const canceled = command('canceled', 'key', { tabId: 8, key: 'Enter' });
  const third = command('third', 'key', { tabId: 9, key: 'Enter' });
  try {
    await socketFor(18791).onmessage({ data: JSON.stringify({ type: 'cancel', id: 'canceled' }) });
    await canceled;
    assert.match(socketFor(18791).sent.find(item => item.id === 'canceled').error, /COMMAND_CANCELED/);
    assert.deepEqual(focused, [7]);
  } finally { release(); await Promise.all([first, third]); }
  assert.deepEqual(focused, [7, 9]);
});

test('foreground mode makes input raise the Chrome window', async t => {
  const { api, command } = await fixture(t, {
    connections: [{ port: 18791, token: 'a'.repeat(64) }], enabled: true, foregroundMode: true,
  });
  await command('claim', 'claim', { tabId: 7 });
  const methods = [];
  api.debugger.sendCommand = async (target, method) => { methods.push(method); return {}; };
  api.tabs.update = async (id, info) => { methods.push('tabs.update'); return { id, ...info }; };
  await command('key', 'key', { tabId: 7, key: 'Enter' });
  assert.ok(methods.includes('Page.bringToFront'));
  assert.ok(!methods.includes('tabs.update'));
});

test('background silent mode switches the tab without raising the window', async t => {
  const { api, command } = await fixture(t, {
    connections: [{ port: 18791, token: 'a'.repeat(64) }], enabled: true, foregroundMode: false,
  });
  await command('claim', 'claim', { tabId: 7 });
  const methods = [];
  api.debugger.sendCommand = async (target, method) => { methods.push(method); return {}; };
  const update = api.tabs.update;
  api.tabs.update = async (id, info) => { methods.push('tabs.update'); return update(id, info); };
  await command('key', 'key', { tabId: 7, key: 'Enter' });
  assert.ok(methods.includes('tabs.update'));
  assert.ok(!methods.includes('Page.bringToFront'));
});

test('commands without a tab run together instead of being rejected as busy', async t => {
  const { socketFor } = await fixture(t, {
    connections: [{ port: 18791, token: 'a'.repeat(64) }], enabled: true, foregroundMode: false,
  });
  const socket = socketFor(18791);
  let started = 0;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  globalThis.chrome.tabs.query = async () => {
    started++;
    if (started === 2) release();
    await gate;
    return [{ id: 7, url: 'https://example.com/', title: 'Example' }];
  };
  const deadline = Date.now() + 5000;
  socket.onmessage({ data: JSON.stringify({ type: 'command', id: 'one', action: 'tabs', args: {}, deadline }) });
  socket.onmessage({ data: JSON.stringify({ type: 'command', id: 'two', action: 'tabs', args: {}, deadline }) });
  await until(() => started === 2);
  release();
  await until(() => socket.sent.filter(message => message.type === 'result').length === 2);
  const results = socket.sent.filter(message => message.type === 'result');
  assert.deepEqual(results.map(result => result.id).sort(), ['one', 'two']);
  assert.ok(results.every(result => result.result.tabs[0].tabId === 7));
});

async function twoHarnesses(t) {
  const fixtureState = await fixture(t, {
    connections: [{ port: 18791, token: 'a'.repeat(64) }, { port: 18793, token: 'b'.repeat(64) }],
    enabled: true,
    foregroundMode: false,
    autoCloseIdleTabs: true,
  });
  await until(() => fixtureState.socketFor(18791) && fixtureState.socketFor(18793));
  return fixtureState;
}
const resultOf = (socket, id) => socket.sent.find(item => item.type === 'result' && item.id === id);

test('a tab claimed by one Harness is rejected for another, and release hands it over', async t => {
  const { commandOn, socketFor } = await twoHarnesses(t);
  await commandOn(18791, 'a-claim', 'claim', { tabId: 7 });
  assert.equal(resultOf(socketFor(18791), 'a-claim').result.attached, true);
  await commandOn(18793, 'b-claim', 'claim', { tabId: 7 });
  assert.match(resultOf(socketFor(18793), 'b-claim').error, /TAB_OWNED_BY_ANOTHER_HARNESS/);
  await commandOn(18793, 'b-other', 'claim', { tabId: 8 });
  assert.equal(resultOf(socketFor(18793), 'b-other').result.attached, true);
  await commandOn(18791, 'a-release', 'release', { tabId: 7 });
  await commandOn(18793, 'b-reclaim', 'claim', { tabId: 7 });
  assert.equal(resultOf(socketFor(18793), 'b-reclaim').result.attached, true);
});

test('a failed re-claim reports release only after relinquishing the live detached lease', async t => {
  const { api, commandOn, socketFor, listeners, settled } = await twoHarnesses(t);
  await commandOn(18791, 'a-claim', 'claim', { tabId: 7 });
  listeners.detach({ tabId: 7 }, 'target_closed');
  await settled();
  await commandOn(18793, 'b-blocked', 'claim', { tabId: 7 });
  assert.match(resultOf(socketFor(18793), 'b-blocked').error, /TAB_OWNED_BY_ANOTHER_HARNESS/);
  assert.equal(resultOf(socketFor(18793), 'b-blocked').leaseReleased, undefined);
  const attach = api.debugger.attach;
  api.debugger.attach = async () => { throw new Error('debugger unavailable'); };
  await commandOn(18791, 'a-reclaim', 'claim', { tabId: 7 });
  const failed = resultOf(socketFor(18791), 'a-reclaim');
  assert.match(failed.error, /ATTACH_FAILED/);
  assert.equal(failed.leaseReleased, true);
  api.debugger.attach = attach;
  await commandOn(18793, 'b-claim', 'claim', { tabId: 7 });
  assert.equal(resultOf(socketFor(18793), 'b-claim').result.attached, true);
});

test('disconnect marks idle leases closing and blocks claims until native detach resolves', async t => {
  const { api, commandOn, socketFor, settled } = await twoHarnesses(t);
  await commandOn(18791, 'a-claim', 'claim', { tabId: 7 });
  let started = false;
  let finishDetach;
  api.debugger.detach = async () => { started = true; await new Promise(resolve => { finishDetach = resolve; }); };
  socketFor(18791).close();
  await until(() => started);
  await commandOn(18793, 'b-claim', 'claim', { tabId: 7 });
  assert.match(resultOf(socketFor(18793), 'b-claim').error, /TAB_LEASE_CLOSING/);
  finishDetach();
  await settled();
  await until(() => resultOf(socketFor(18793), 'b-claim'));
  await commandOn(18793, 'b-reclaim', 'claim', { tabId: 7 });
  assert.equal(resultOf(socketFor(18793), 'b-reclaim').result.attached, true);
});

test('open reserves the new tab before group and navigation, so a concurrent claim fails', async t => {
  const { api, commandOn, socketFor, setNextTabId } = await twoHarnesses(t);
  setNextTabId(9);
  let grouped = false;
  let finishGroup;
  const gate = new Promise(resolve => { finishGroup = resolve; });
  api.tabs.group = async () => { grouped = true; await gate; return 77; };
  const opening = commandOn(18791, 'a-open', 'open', { url: 'https://example.com/', group: 'series' });
  await until(() => grouped);
  await commandOn(18793, 'b-claim9', 'claim', { tabId: 9 });
  assert.match(resultOf(socketFor(18793), 'b-claim9').error, /TAB_OWNED_BY_ANOTHER_HARNESS/);
  finishGroup();
  await opening;
  assert.equal(resultOf(socketFor(18791), 'a-open').result.tabId, 9);
  await commandOn(18791, 'a-release9', 'release', { tabId: 9 });
  await commandOn(18793, 'b-reclaim9', 'claim', { tabId: 9 });
  const reclaim9 = resultOf(socketFor(18793), 'b-reclaim9');
  assert.equal(reclaim9.result?.attached, true, JSON.stringify(reclaim9));
});

test('an open lease collision fails closed without detaching the owner tab', async t => {
  const { api, commandOn, socketFor } = await twoHarnesses(t);
  await commandOn(18791, 'a-claim', 'claim', { tabId: 7 });
  let detached = false;
  api.debugger.detach = async () => { detached = true; };
  api.tabs.create = async () => ({ id: 7, url: 'about:blank', windowId: 1 });
  await commandOn(18791, 'a-open-conflict', 'open', { url: 'https://example.com/', group: 'series' });
  assert.match(resultOf(socketFor(18791), 'a-open-conflict').error, /LEASE_CONFLICT/);
  assert.equal(detached, false);
  await commandOn(18791, 'a-reclaim', 'claim', { tabId: 7 });
  assert.equal(resultOf(socketFor(18791), 'a-reclaim').result.attached, true);
});

test('two Connect calls for one port share one handshake', async t => {
  const { api, message, socketCount } = await fixture(t, {
    connections: [{ port: 18791, token: 'a'.repeat(64) }],
    enabled: false,
  });
  const get = api.storage.local.get;
  let releaseRead;
  let gated = false;
  api.storage.local.get = async keys => {
    if (!gated) {
      gated = true;
      await new Promise(resolve => { releaseRead = resolve; });
    }
    return get(keys);
  };
  const first = message('connect', { port: 18793, code: '12345678' });
  const second = message('connect', { port: 18793, code: '12345678' });
  await until(() => gated);
  releaseRead();
  await Promise.all([first, second]);
  assert.equal(socketCount(18793), 1);
});

test('the same command id and cancel id on two connections stay isolated', async t => {
  const { api, commandOn, socketFor, settled } = await twoHarnesses(t);
  await commandOn(18791, 'a-claim', 'claim', { tabId: 7 });
  await commandOn(18793, 'b-claim', 'claim', { tabId: 8 });
  let started = 0;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  api.tabs.update = async (id, info) => {
    started++;
    await gate;
    return { id, ...info };
  };
  const first = commandOn(18791, 'same', 'key', { tabId: 7, key: 'Enter' });
  await until(() => started === 1);
  const second = commandOn(18793, 'same', 'key', { tabId: 8, key: 'Enter' });
  await settled();
  await socketFor(18793).onmessage({ data: JSON.stringify({ type: 'cancel', id: 'same' }) });
  await second;
  assert.match(resultOf(socketFor(18793), 'same').error, /COMMAND_CANCELED/);
  release();
  await first;
  const aResult = resultOf(socketFor(18791), 'same');
  assert.equal(aResult.result?.pressed, 'Enter', JSON.stringify(aResult));
});

test('network loss reauthenticates only the lost port after cleanup, without replay or inherited claims', async t => {
  const { api, socketFor, commandOn, socketCount, settled, listeners } = await twoHarnesses(t);
  await commandOn(18791, 'old', 'claim', { tabId: 7 });
  const detach = Promise.withResolvers();
  api.debugger.detach = () => detach.promise;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const old = socketFor(18791);
  old.close(1006);
  await settled();
  t.mock.timers.tick(500);
  await settled();
  assert.equal(socketCount(18791), 1);
  detach.resolve();
  await settled();
  t.mock.timers.tick(500);
  await settled();
  assert.equal(socketCount(18791), 2);
  const next = socketFor(18791);
  assert.deepEqual(next.sent.map(item => item.type), ['auth']);
  assert.equal(next.sent[0].token === 'a'.repeat(64), true);
  await commandOn(18791, 'new', 'key', { tabId: 7, key: 'Enter' });
  assert.match(resultOf(next, 'new').error, /TAB_NOT_LEASED/);
  old.onclose({ code: 1006 });
  listeners.alarm({ name: 'reconnect' });
  await settled();
  t.mock.timers.tick(10000);
  await settled();
  assert.equal(socketCount(18791), 2);
  assert.equal(socketCount(18793), 1);
});

test('network retries back off, stop after three attempts and leave the alarm available', async t => {
  const { socketFor, socketCount, heldReady, settled, listeners, alarms } = await twoHarnesses(t);
  heldReady.add(18791);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const [index, delay] of [250, 1000, 4000].entries()) {
    socketFor(18791).close(1006);
    await settled();
    t.mock.timers.tick(delay - 1);
    await settled();
    assert.equal(socketCount(18791), index + 1);
    t.mock.timers.tick(251);
    await settled();
    assert.equal(socketCount(18791), index + 2);
  }
  socketFor(18791).close(1006);
  await settled();
  t.mock.timers.tick(30000);
  await settled();
  assert.equal(socketCount(18791), 4);
  assert.ok(alarms.has('reconnect'));
  heldReady.delete(18791);
  listeners.alarm({ name: 'reconnect' });
  await settled();
  assert.equal(socketCount(18791), 5);
});

for (const action of ['disconnect', 'forget', 'disable', 'policy', 'authentication failure']) {
  test(`fast reconnect cannot override ${action}`, async t => {
    const { socketFor, socketCount, settled, message, stored, heldReady } = await twoHarnesses(t);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    socketFor(18791).close(action === 'policy' ? 1008 : 1006);
    await settled();
    if (action === 'disable') stored.enabled = false;
    if (action === 'disconnect' || action === 'forget') await message(action, { port: 18791 });
    if (action === 'authentication failure') {
      heldReady.add(18791);
      t.mock.timers.tick(500);
      await settled();
      await socketFor(18791).onmessage({ data: JSON.stringify({ type: 'error', error: 'AUTH_FAILED' }) });
    }
    t.mock.timers.tick(15000);
    await settled();
    assert.equal(socketCount(18791), action === 'authentication failure' ? 2 : 1);
    assert.equal(socketCount(18793), 1);
  });
}

test('disconnect while retiring a host prevents the replacement dial', async t => {
  const { api, message, commandOn, socketCount, stored } = await twoHarnesses(t);
  await commandOn(18791, 'claim', 'claim', { tabId: 7 });
  const detach = Promise.withResolvers();
  let retiring = false;
  api.debugger.detach = () => { retiring = true; return detach.promise; };
  const switching = message('connect', { port: 18791, code: '12345678', host: '127.0.0.2' });
  await until(() => retiring);
  await message('disconnect');
  detach.resolve();
  assert.match((await switching).error, /COMMAND_CANCELED/);
  assert.equal(socketCount(18791), 1);
  assert.equal(stored.enabled, false);
});

test('recovery after an interrupted open never creates the tab twice', async t => {
  const { api, socketFor, socketCount, commandOn, settled } = await twoHarnesses(t);
  let created = 0;
  const create = api.tabs.create;
  api.tabs.create = options => { created++; return create(options); };
  const group = Promise.withResolvers();
  let grouping = false;
  api.tabs.group = () => { grouping = true; return group.promise; };
  const opening = commandOn(18791, 'open', 'open', { url: 'https://example.com/', group: 'fixture' });
  await until(() => grouping);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  socketFor(18791).close(1006);
  group.resolve(77);
  await opening;
  await settled();
  t.mock.timers.tick(500);
  await settled();
  assert.equal(socketCount(18791), 2);
  assert.equal(created, 1);
  assert.deepEqual(socketFor(18791).sent.map(item => item.type), ['auth']);
});

test('a manual pairing replaces an automatic dial rather than accepting its old identity', async t => {
  const { socketFor, socketCount, settled, message, heldReady } = await twoHarnesses(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  heldReady.add(18791);
  socketFor(18791).close(1006);
  await settled();
  t.mock.timers.tick(500);
  await settled();
  const automatic = socketFor(18791);
  assert.equal(automatic.sent[0].type, 'auth');
  heldReady.delete(18791);
  const result = await message('connect', { port: 18791, code: '12345678' });
  assert.equal(result.ok, true);
  assert.equal(automatic.readyState, 3);
  assert.equal(socketCount(18791), 3);
  assert.equal(socketFor(18791).sent[0].type, 'pair');
  assert.equal(socketFor(18791).sent[0].code, '12345678');
});

test('a stalled cleanup bounds manual waits and does not block another port on the next alarm', async t => {
  const { api, socketFor, socketCount, commandOn, message, listeners, settled } = await twoHarnesses(t);
  await commandOn(18791, 'old', 'claim', { tabId: 7 });
  const detach = Promise.withResolvers();
  api.debugger.detach = () => detach.promise;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    await socketFor(18791).onmessage({ data: 'not JSON' });
    await settled();
    listeners.alarm({ name: 'reconnect' });
    await settled();
    const manual = message('connect', { port: 18791 });
    await settled();
    socketFor(18793).close();
    await settled();
    listeners.alarm({ name: 'reconnect' });
    await settled();
    assert.equal(socketCount(18793), 2);
    assert.equal(socketCount(18791), 1);
    t.mock.timers.tick(6000);
    assert.match((await manual).error, /BROWSER_CLEANUP_PENDING/);
    const retry = message('connect', { port: 18791 });
    await message('disconnect');
    assert.match((await retry).error, /COMMAND_CANCELED/);
  } finally { detach.resolve(); await settled(); }
  t.mock.timers.tick(10000);
  await settled();
  assert.equal(socketCount(18791), 1);
});

test('short-lived connections do not reset the retry budget', async t => {
  const { socketFor, socketCount, settled } = await twoHarnesses(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const delay of [500, 1250, 4250, 10000]) {
    socketFor(18791).close(1012);
    await settled();
    t.mock.timers.tick(delay);
    await settled();
  }
  assert.equal(socketCount(18791), 4);
  assert.equal(socketFor(18791), undefined);
});

test('a stale socket cannot delete or command a newer connection on the same port', async t => {
  const { message, socketFor, socketCount } = await fixture(t, {
    connections: [{ port: 18791, token: 'a'.repeat(64) }],
    enabled: false,
  });
  await message('connect', { port: 18791 });
  const old = socketFor(18791);
  await message('disconnect');
  await message('connect', { port: 18791 });
  assert.equal(socketCount(18791), 2);
  old.onclose?.();
  old.onmessage?.({ data: JSON.stringify({ type: 'command', id: 'stale', action: 'tabs', args: {}, deadline: Date.now() + 5000 }) });
  assert.equal((await message('status')).connected, true);
  assert.equal(socketFor(18791).sent.some(item => item.id === 'stale'), false);
});

async function pendingHandshake(t) {
  const f = await fixture(t, { enabled: false });
  f.holdReady(18793);
  const connecting = f.message('connect', { port: 18793, code: '12345678' });
  await until(() => f.socketFor(18793)?.pendingReady);
  const socket = f.socketFor(18793);
  const receive = message => socket.onmessage({ data: JSON.stringify(message) });
  const ready = features => receive({ type: 'ready', protocol: 1, token: 'a'.repeat(64), features });
  return { ...f, socket, receive, ready, connecting };
}

test('failed initial cursor write cannot leave a saved connection or send ready-ack', async t => {
  const { api, socket, ready, connecting, stored, message, setAutoReady, releaseReady } = await pendingHandshake(t);
  stored.agentSeq = 14;
  const set = api.storage.local.set;
  api.storage.local.set = async patch => {
    if (patch.agentCursors) throw new Error('storage unavailable');
    await set(patch);
  };
  await ready(['ready-ack']);
  assert.equal((await connecting).ok, false);
  assert.ok(!stored.connections?.length);
  assert.ok(!socket.sent.some(item => item.type === 'ready-ack'));
  api.storage.local.set = set;
  setAutoReady(true);
  releaseReady(18793);
  assert.equal((await message('connect', { port: 18793 })).ok, false);
  stored.agentSeq = 18;
  assert.equal((await message('connect', { port: 18793, code: '12345678' })).ok, true);
  assert.equal(stored.agentCursors['18793'], 18);
});

test('negotiated ready acknowledgement follows persistence', async t => {
  const { socket, ready, connecting, stored } = await pendingHandshake(t);
  const ack = () => socket.sent.filter(item => item.type === 'ready-ack');
  const pending = ready(['ready-ack']);
  assert.equal(ack().length, 0);
  await pending;
  assert.equal((await connecting).ok, true);
  assert.equal(stored.connections[0].port, 18793);
  assert.deepEqual(ack(), [{ type: 'ready-ack' }]);
});

test('legacy early commands run once after ready, excluding cancellation and expiry', async t => {
  const { socket, ready, connecting, receive, commandOn, api, settled } = await pendingHandshake(t);
  const attached = [];
  api.debugger.attach = async target => { attached.push(target.tabId); };
  const pending = ready();
  const first = commandOn(18793, 'first', 'claim', { tabId: 7 });
  const cancel = commandOn(18793, 'cancel', 'claim', { tabId: 8 });
  const expired = receive({ type: 'command', id: 'expired', action: 'claim', args: { tabId: 9 }, deadline: Date.now() - 1 });
  const cancellation = receive({ type: 'cancel', id: 'cancel' });
  assert.deepEqual(attached, []);
  await Promise.all([pending, first, cancel, expired, cancellation]);
  await settled();
  assert.equal((await connecting).ok, true);
  assert.deepEqual(attached, [7]);
  assert.equal(resultOf(socket, 'first').result.tabId, 7);
  assert.match(resultOf(socket, 'cancel').error, /CANCELED/);
  assert.match(resultOf(socket, 'expired').error, /TIMEOUT/);
  assert.ok(!socket.sent.some(item => item.type === 'ready-ack'));
});

for (const scenario of ['duplicate id', 'overflow', 'command before negotiated ack']) {
  test(`early ${scenario} fails closed without executing a queued command`, async t => {
    const { socket, ready, connecting, commandOn, api } = await pendingHandshake(t);
    let attached = 0;
    api.debugger.attach = async () => { attached++; };
    const pending = ready(scenario === 'command before negotiated ack' ? ['ready-ack'] : undefined);
    const count = scenario === 'overflow' ? 33 : scenario === 'duplicate id' ? 2 : 1;
    const commands = Array.from({ length: count }, (_, i) =>
      commandOn(18793, scenario === 'duplicate id' ? 'same' : String(i), 'claim', { tabId: i + 1 }));
    await Promise.all([pending, ...commands]);
    assert.equal((await connecting).ok, false);
    assert.equal(socket.readyState, 3);
    assert.equal(attached, 0);
  });
}

test('closing during ready discards early commands without touching the tab', async t => {
  const { socket, ready, connecting, commandOn, api } = await pendingHandshake(t);
  let queries = 0;
  api.tabs.query = async () => { queries++; return []; };
  const pending = ready();
  const command = commandOn(18793, 'first', 'tabs');
  socket.close();
  await Promise.all([pending, command]);
  assert.equal((await connecting).ok, false);
  assert.equal(queries, 0);
});

test('a late ready after disconnect does not persist a new connection', async t => {
  const { message, stored, holdReady, releaseReady, socketFor } = await fixture(t, {
    connections: [{ port: 18791, token: 'a'.repeat(64) }],
    enabled: false,
  });
  holdReady(18793);
  const connecting = message('connect', { port: 18793, code: '12345678' });
  await until(() => socketFor(18793)?.sent.some(item => item.type === 'pair'));
  await message('disconnect');
  releaseReady(18793);
  const result = await connecting;
  assert.equal(result.ok, false);
  assert.equal(stored.enabled, false);
  assert.deepEqual(stored.connections, [{ port: 18791, token: 'a'.repeat(64), host: '127.0.0.1' }]);
});

test('the eleventh pairing is rejected before creating a socket', async t => {
  const ports = [18791, 18793, 18794, 18795, 18796, 18797, 18798, 18799, 18800, 18801];
  const { message, socketCount } = await fixture(t, {
    connections: ports.map((port, index) => ({ port, token: '0123456789abcdef'[index].repeat(64) })),
    enabled: false,
  });
  const result = await message('connect', { port: 18802, code: '12345678' });
  assert.equal(result.ok, false);
  assert.match(result.error, /TOO_MANY_CONNECTIONS/);
  assert.equal(socketCount(18802), 0);
});

test('failed native cleanup quarantines the tab instead of releasing it', async t => {
  const { api, commandOn, message, socketFor, settled } = await twoHarnesses(t);
  await commandOn(18791, 'a-claim', 'claim', { tabId: 7 });
  api.debugger.detach = async () => { throw new Error('DETACH_FAILED'); };
  socketFor(18791).close();
  await settled();
  await settled();
  await commandOn(18793, 'b-claim', 'claim', { tabId: 7 });
  assert.match(resultOf(socketFor(18793), 'b-claim').error, /TAB_LEASE_QUARANTINED/);
  const status = await message('status');
  assert.match(status.connections.find(row => row.port === 18791).error, /DETACH_FAILED/);
});

test('a detach notice reaches only the lease owner; a live tab keeps its lease', async t => {
  const { commandOn, socketFor, listeners, settled } = await twoHarnesses(t);
  await commandOn(18791, 'a-claim', 'claim', { tabId: 7 });
  listeners.detach({ tabId: 7 }, 'replaced_with_devtools');
  await settled();
  const notice = socketFor(18791).sent.find(item => item.type === 'detached' && item.tabId === 7);
  assert.ok(notice);
  assert.equal(notice.tabExists, true);
  assert.equal(socketFor(18793).sent.some(item => item.type === 'detached' && item.tabId === 7), false);
  listeners.detach({ tabId: 99 }, 'target_closed');
  await settled();
  assert.equal(socketFor(18791).sent.some(item => item.type === 'detached' && item.tabId === 99), false);
  assert.equal(socketFor(18793).sent.some(item => item.type === 'detached' && item.tabId === 99), false);
  // The tab still exists, so the original owner keeps it against other Harnesses.
  await commandOn(18793, 'b-after-detach', 'claim', { tabId: 7 });
  assert.match(resultOf(socketFor(18793), 'b-after-detach').error, /TAB_OWNED_BY_ANOTHER_HARNESS/);
});

test('closing a leased tab releases it for another Harness', async t => {
  const { commandOn, socketFor, listeners, settled } = await twoHarnesses(t);
  await commandOn(18791, 'a-claim', 'claim', { tabId: 7 });
  assert.equal(resultOf(socketFor(18791), 'a-claim').result.attached, true);
  listeners.removed(7);
  await settled();
  const notice = socketFor(18791).sent.find(item => item.type === 'detached' && item.tabId === 7);
  assert.equal(notice.tabExists, false);
  await commandOn(18793, 'b-after-close', 'claim', { tabId: 7 });
  assert.equal(resultOf(socketFor(18793), 'b-after-close').result.attached, true);
});

test('two simultaneous pairings are serialized and neither token is lost', async t => {
  const { message, stored, socketCount } = await fixture(t, {
    connections: [{ port: 18791, token: 'a'.repeat(64) }],
    enabled: false,
  });
  const [first, second] = await Promise.all([
    message('connect', { port: 18793, code: '12345678' }),
    message('connect', { port: 18794, code: '12345678' }),
  ]);
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(socketCount(18793), 1);
  assert.equal(socketCount(18794), 1);
  assert.deepEqual(stored.connections.map(item => item.port), [18791, 18793, 18794]);
});

test('disconnect also cleans a tab that was opened but never released', async t => {
  const { api, commandOn, socketFor, settled } = await twoHarnesses(t);
  const removed = [];
  const remove = api.tabs.remove;
  api.tabs.remove = async id => { removed.push(id); return remove(id); };
  await commandOn(18791, 'a-open', 'open', { url: 'https://example.com/', group: 'series' });
  assert.equal(resultOf(socketFor(18791), 'a-open').result.tabId, 9);
  socketFor(18791).close();
  await settled();
  await settled();
  assert.deepEqual(removed, [9]);
  await commandOn(18793, 'b-claim9', 'claim', { tabId: 9 });
  assert.equal(resultOf(socketFor(18793), 'b-claim9').result.attached, true);
});

for (const action of ['close', 'cleanup', 'idle']) {
  test(`uncertain ${action} is not replayed by cleanup, alarms or disconnect`, async t => {
    const { api, commandOn, socketFor, settled, session, listeners } = await twoHarnesses(t);
    await commandOn(18791, 'open', 'open', { url: 'https://example.com/', group: 'fixture' });
    await until(() => session.openedTabActivity?.length === 1);
    let attempts = 0;
    api.tabs.remove = async () => { attempts++; throw new Error('reply lost'); };
    if (action === 'idle') {
      await commandOn(18791, 'release', 'release', { tabId: 9 });
      await settled();
      session.openedTabActivity[0].lastActivityAt = Date.now() - IDLE_CLOSE_MS - 10;
      listeners.alarm({ name: 'idle-tabs' });
      await until(() => attempts > 0);
    } else await commandOn(18791, 'first', action, action === 'close' ? { tabId: 9 } : {});
    await settled();
    await commandOn(18791, 'second', 'cleanup', {});
    listeners.alarm({ name: 'idle-tabs' });
    socketFor(18791).close();
    await settled();
    await settled();
    assert.equal(attempts, 1);
    assert.deepEqual(session.openedTabActivity, []);
    await commandOn(18793, 'claim', 'claim', { tabId: 9 });
    assert.match(resultOf(socketFor(18793), 'claim').error, /QUARANTINED/);
  });
}

test('cancel while waiting for idle storage sends no close and allows a fresh claim', async t => {
  const { api, commandOn, socketFor } = await twoHarnesses(t);
  await commandOn(18791, 'open', 'open', { url: 'https://example.com/', group: 'fixture' });
  let attempts = 0;
  api.tabs.remove = async () => { attempts++; };
  const set = api.storage.session.set;
  const blocked = Promise.withResolvers();
  let clearing = false;
  api.storage.session.set = async patch => {
    if (patch.openedTabActivity?.length === 0) { clearing = true; await blocked.promise; }
    return set(patch);
  };
  const closing = commandOn(18791, 'close', 'close', { tabId: 9 });
  await until(() => clearing);
  await socketFor(18791).onmessage({ data: JSON.stringify({ type: 'cancel', id: 'close' }) });
  await closing;
  blocked.resolve();
  await commandOn(18793, 'claim', 'claim', { tabId: 9 });
  assert.equal(resultOf(socketFor(18793), 'claim').result.attached, true);
  assert.equal(attempts, 0);
});

test('cleanup rechecks ownership after reading a released tab description', async t => {
  const { commandOn, api, tabUrls, socketFor } = await twoHarnesses(t);
  await commandOn(18791, 'open', 'open', { url: 'https://example.com/', group: 'fixture' });
  await commandOn(18791, 'release', 'release', { tabId: 9 });
  const get = api.tabs.get;
  api.tabs.get = async id => {
    api.tabs.get = get;
    await commandOn(18793, 'claim', 'claim', { tabId: id });
    return get(id);
  };
  await commandOn(18791, 'cleanup', 'cleanup', {});
  assert.equal(resultOf(socketFor(18793), 'claim').result.attached, true);
  assert.ok(tabUrls.has(9));
  assert.match(resultOf(socketFor(18791), 'cleanup').result.failed[0].error, /TAB_OWNED_BY_ANOTHER_HARNESS/);
});

test('a canceled close stays quarantined instead of handing the tab to another Harness', async t => {
  const { api, commandOn, socketFor, settled } = await twoHarnesses(t);
  await commandOn(18791, 'a-claim', 'claim', { tabId: 7 });
  let removing = false;
  api.tabs.remove = async () => { removing = true; return new Promise(() => {}); };
  const closing = commandOn(18791, 'a-close', 'close', { tabId: 7 });
  await until(() => removing);
  await socketFor(18791).onmessage({ data: JSON.stringify({ type: 'cancel', id: 'a-close' }) });
  await closing;
  await settled();
  assert.match(resultOf(socketFor(18791), 'a-close').error, /COMMAND_CANCELED/);
  await commandOn(18793, 'b-claim', 'claim', { tabId: 7 });
  assert.match(resultOf(socketFor(18793), 'b-claim').error, /TAB_LEASE_QUARANTINED/);
});

test('a canceled command keeps its lease instead of handing the tab to another Harness', async t => {
  const { api, commandOn, socketFor, settled } = await twoHarnesses(t);
  await commandOn(18791, 'a-claim', 'claim', { tabId: 7 });
  let switching = false;
  api.tabs.update = async () => { switching = true; return new Promise(() => {}); };
  const typing = commandOn(18791, 'a-key', 'key', { tabId: 7, key: 'Enter' });
  await until(() => switching);
  await socketFor(18791).onmessage({ data: JSON.stringify({ type: 'cancel', id: 'a-key' }) });
  await typing;
  await settled();
  assert.match(resultOf(socketFor(18791), 'a-key').error, /COMMAND_CANCELED/);
  assert.equal(resultOf(socketFor(18791), 'a-key').leaseReleased, undefined);
  // The bridge still holds its claim after a cancel, so releasing the lease
  // here would let another Harness take a tab this one still believes it owns.
  await commandOn(18793, 'b-claim', 'claim', { tabId: 7 });
  assert.match(resultOf(socketFor(18793), 'b-claim').error, /TAB_OWNED_BY_ANOTHER_HARNESS/);
});

test('a failed saved connection keeps its error in the per-port status', async t => {
  const { message, readyTokens, socketFor } = await fixture(t, {
    connections: [{ port: 18791, token: 'a'.repeat(64) }, { port: 18793, token: 'b'.repeat(64) }],
    enabled: false,
  });
  await message('connect', { port: 18791 });
  readyTokens.set(18793, 'not-a-token');
  const failed = await message('connect', { port: 18793 });
  assert.equal(failed.ok, false);
  const status = await message('status');
  const row = status.connections.find(item => item.port === 18793);
  assert.match(row.error, /Unsupported bridge protocol/);
  assert.equal(status.connected, true);
  assert.ok(socketFor(18791));
});

test('disconnect all does not clear a quarantined tab before native cleanup is proven', async t => {
  const { api, message, commandOn, socketFor, settled } = await twoHarnesses(t);
  await commandOn(18791, 'a-claim', 'claim', { tabId: 7 });
  api.debugger.detach = async () => { throw new Error('DETACH_FAILED'); };
  socketFor(18791).close();
  await settled();
  await settled();
  await message('disconnect');
  await message('connect', { port: 18793 });
  await commandOn(18793, 'b-claim', 'claim', { tabId: 7 });
  assert.match(resultOf(socketFor(18793), 'b-claim').error, /TAB_LEASE_QUARANTINED/);
});

test('forget removes the port without reviving the legacy token or auto-reconnect', async t => {
  const { message, stored, sockets, alarms, settled } = await fixture(t, { token: 'a'.repeat(64), enabled: true, foregroundMode: false });
  assert.equal(sockets.length, 1);
  await message('forget', { port: 18791 });
  await settled();
  assert.deepEqual(stored.connections, []);
  assert.equal(stored.token, undefined);
  assert.equal(stored.enabled, false);
  assert.equal(alarms.has('reconnect'), false);
  assert.equal(sockets[0].readyState, 3);
});

test('disconnect keeps a completed first-time pairing so it can reconnect without a code', async t => {
  const { message, stored, readyTokens } = await fixture(t, {
    connections: [{ port: 18791, token: 'a'.repeat(64) }],
    enabled: false,
  });
  readyTokens.set(18793, 'b'.repeat(64));
  const paired = await message('connect', { port: 18793, code: '12345678' });
  assert.equal(paired.ok, true);
  await message('disconnect');
  assert.deepEqual(stored.connections.map(item => item.port), [18791, 18793]);
  assert.equal(stored.enabled, false);
  const reconnect = await message('connect', { port: 18793 });
  assert.equal(reconnect.ok, true);
});

test('a restore gated in storage cannot reconnect after disconnect all', async t => {
  const { api, listeners, message, stored, socketCount, settled } = await fixture(t, {
    connections: [{ port: 18791, token: 'a'.repeat(64) }],
    enabled: false,
  });
  stored.enabled = true;
  const get = api.storage.local.get;
  let releaseRead;
  let gated = false;
  api.storage.local.get = async keys => {
    if (!gated) {
      gated = true;
      await new Promise(resolve => { releaseRead = resolve; });
    }
    return get(keys);
  };
  listeners.alarm({ name: 'reconnect' });
  await until(() => gated);
  await message('disconnect');
  releaseRead();
  await settled();
  await settled();
  assert.equal(socketCount(18791), 0);
  assert.equal(stored.enabled, false);
});

test('forget removes the entry before cleanup, so an alarm cannot revive the port', async t => {
  const { api, commandOn, message, listeners, stored, socketCount, settled } = await twoHarnesses(t);
  await commandOn(18791, 'a-claim', 'claim', { tabId: 7 });
  let started = false;
  let finishDetach;
  api.debugger.detach = async () => { started = true; await new Promise(resolve => { finishDetach = resolve; }); };
  const forgetting = message('forget', { port: 18791 });
  await until(() => started);
  assert.deepEqual(stored.connections.map(item => item.port), [18793]);
  listeners.alarm({ name: 'reconnect' });
  await settled();
  await settled();
  assert.equal(socketCount(18791), 1);
  finishDetach();
  await forgetting;
  await settled();
  assert.equal(socketCount(18791), 1);
});

test('a new connection can claim a tab while disconnect all is still draining an old one', async t => {
  const { api, commandOn, message, socketFor, settled } = await twoHarnesses(t);
  await commandOn(18791, 'a-claim', 'claim', { tabId: 7 });
  let started = false;
  let finishDetach;
  api.debugger.detach = async () => { started = true; await new Promise(resolve => { finishDetach = resolve; }); };
  const disconnecting = message('disconnect');
  await until(() => started);
  await message('connect', { port: 18793 });
  await commandOn(18793, 'new-claim', 'claim', { tabId: 9 });
  finishDetach();
  await disconnecting;
  await settled();
  assert.equal(resultOf(socketFor(18793), 'new-claim').result.attached, true);
  assert.equal((await message('status')).connected, true);
});

test('a quarantined lease blocks release as well as claim', async t => {
  const { api, commandOn, socketFor } = await twoHarnesses(t);
  await commandOn(18791, 'a-claim', 'claim', { tabId: 7 });
  let removing = false;
  api.tabs.remove = async () => { removing = true; return new Promise(() => {}); };
  const closing = commandOn(18791, 'a-close', 'close', { tabId: 7 });
  await until(() => removing);
  await socketFor(18791).onmessage({ data: JSON.stringify({ type: 'cancel', id: 'a-close' }) });
  await closing;
  await commandOn(18791, 'a-release', 'release', { tabId: 7 });
  assert.match(resultOf(socketFor(18791), 'a-release').error, /TAB_LEASE_QUARANTINED/);
  await commandOn(18791, 'a-snapshot', 'snapshot', { tabId: 7, format: 'text' });
  assert.match(resultOf(socketFor(18791), 'a-snapshot').error, /TAB_LEASE_QUARANTINED/);
});

test('a restore gated at alarm creation cannot revive a port forgotten meanwhile', async t => {
  const { api, message, listeners, socketCount, settled } = await twoHarnesses(t);
  let releaseAlarm;
  let gated = false;
  api.alarms.create = async () => {
    if (!gated) {
      gated = true;
      await new Promise(resolve => { releaseAlarm = resolve; });
    }
  };
  listeners.alarm({ name: 'reconnect' });
  await until(() => gated);
  await message('forget', { port: 18791 });
  releaseAlarm();
  await settled();
  await settled();
  assert.equal(socketCount(18791), 1);
  assert.equal((await message('status')).connected, true);
});

test('numeric-string tab ids are validated before lease checks across peers', async t => {
  const { commandOn, socketFor } = await twoHarnesses(t);
  await commandOn(18791, 'a-claim', 'claim', { tabId: 7 });
  await commandOn(18793, 'b-string-read', 'snapshot', { tabId: '7', format: 'text' });
  assert.match(resultOf(socketFor(18793), 'b-string-read').error, /TAB_OWNED_BY_ANOTHER_HARNESS/);
  await commandOn(18793, 'b-string-claim', 'claim', { tabId: '8' });
  assert.equal(resultOf(socketFor(18793), 'b-string-claim').result.attached, true);
  await commandOn(18791, 'a-claim-8', 'claim', { tabId: 8 });
  assert.match(resultOf(socketFor(18791), 'a-claim-8').error, /TAB_OWNED_BY_ANOTHER_HARNESS/);
});

test('an invalid claim argument does not reserve a lease', async t => {
  const { commandOn, socketFor } = await twoHarnesses(t);
  await commandOn(18793, 'bad-claim', 'claim', { tabId: 'not-a-tab' });
  assert.match(resultOf(socketFor(18793), 'bad-claim').error, /INVALID_ARGUMENT/);
  await commandOn(18791, 'a-claim', 'claim', { tabId: 7 });
  assert.equal(resultOf(socketFor(18791), 'a-claim').result.attached, true);
});

test('a canceled command cannot make an old drain detach a tab reclaimed by another peer', async t => {
  const { api, commandOn, socketFor, settled } = await twoHarnesses(t);
  await commandOn(18791, 'a-claim-7', 'claim', { tabId: 7 });
  await commandOn(18791, 'a-claim-8', 'claim', { tabId: 8 });
  const detaches = [];
  let release7;
  let release8;
  api.debugger.detach = async ({ tabId }) => {
    detaches.push(tabId);
    await new Promise(resolve => { if (tabId === 7) release7 = resolve; else release8 = resolve; });
  };
  const releasing = commandOn(18791, 'a-release-7', 'release', { tabId: 7 });
  await until(() => detaches.includes(7));
  socketFor(18791).close();
  release7();
  await until(() => detaches.includes(8));
  await commandOn(18793, 'b-reclaim-7', 'claim', { tabId: 7 });
  release8();
  await releasing;
  await settled();
  assert.equal(resultOf(socketFor(18793), 'b-reclaim-7').result.attached, true);
  assert.equal(detaches.filter(tabId => tabId === 7).length, 1);
  assert.equal(socketFor(18793).sent.some(item => item.type === 'detached' && item.tabId === 7), false);
});

test('an open task that is still running when its connection drains detaches its new tab', async t => {
  const { api, commandOn, socketFor, settled, tabUrls } = await twoHarnesses(t);
  let grouped = false;
  let finishGroup;
  api.tabs.group = async () => { grouped = true; await new Promise(resolve => { finishGroup = resolve; }); return 77; };
  const opening = commandOn(18791, 'a-open', 'open', { url: 'https://example.com/', group: 'series' });
  await until(() => grouped);
  socketFor(18791).close();
  finishGroup();
  await opening;
  await settled();
  tabUrls.set(9, 'https://example.com/');
  await commandOn(18793, 'b-claim-9', 'claim', { tabId: 9 });
  assert.equal(resultOf(socketFor(18793), 'b-claim-9').result.attached, true);
});

test('forget does not erase a newer explicit pairing for the same port', async t => {
  const { api, commandOn, message, socketFor, stored, settled } = await twoHarnesses(t);
  await commandOn(18791, 'a-claim', 'claim', { tabId: 7 });
  let started = false;
  let finishDetach;
  api.debugger.detach = async () => { started = true; await new Promise(resolve => { finishDetach = resolve; }); };
  const forgetting = message('forget', { port: 18791 });
  await until(() => started);
  const paired = await message('connect', { port: 18791, code: '12345678' });
  assert.equal(paired.ok, true);
  finishDetach();
  await forgetting;
  await settled();
  assert.ok(stored.connections.some(item => item.port === 18791));
  assert.equal((await message('status')).connected, true);
  assert.equal(socketFor(18791).sent[0].type, 'pair');
});


test('an encoded pairing code selects its port and is sent unchanged', async t => {
  const { message, socketFor, socketCount } = await fixture(t, {
    connections: [{ port: 18791, token: 'a'.repeat(64) }],
    enabled: false,
  });
  const code = encodePairingCode(18793, 7);
  const result = await message('connect', { port: 18793, code });
  assert.equal(result.ok, true);
  assert.equal(socketFor(18793).url, 'ws://127.0.0.1:18793/bridge');
  assert.equal(socketFor(18793).sent[0].type, 'pair');
  assert.equal(socketFor(18793).sent[0].code, code);
  assert.equal(socketCount(18793), 1);
});

test('an encoded code rejects a different manual port before opening a socket', async t => {
  const { message, socketCount } = await fixture(t, {
    connections: [{ port: 18791, token: 'a'.repeat(64) }],
    enabled: false,
  });
  const code = encodePairingCode(18793, 8);
  const result = await message('connect', { port: 18791, code });
  assert.equal(result.ok, false);
  assert.match(result.error, /PAIRING_CODE_PORT_MISMATCH/);
  assert.equal(socketCount(18793), 0);
  assert.equal(socketCount(18791), 0);
});

test('a legacy numeric code defaults to 18791 unless an advanced port is supplied', async t => {
  const { message, socketFor, socketCount } = await fixture(t, {
    connections: [{ port: 18791, token: 'a'.repeat(64) }, { port: 18793, token: 'b'.repeat(64) }],
    enabled: false,
  });
  const result = await message('connect', { code: '12345678' });
  assert.equal(result.ok, true);
  assert.equal(socketFor(18791).url, 'ws://127.0.0.1:18791/bridge');
  assert.equal(socketCount(18791), 1);
  const advanced = await message('connect', { port: 18793, code: '22345678' });
  assert.equal(advanced.ok, true);
  assert.equal(socketFor(18793).sent[0].code, '22345678');
});

// --- Cross-Harness messaging ---

async function threeHarnesses(t) {
  const state = await fixture(t, {
    connections: [
      { port: 18791, token: 'a'.repeat(64) },
      { port: 18793, token: 'b'.repeat(64) },
      { port: 18795, token: 'c'.repeat(64) },
    ],
    enabled: true,
    foregroundMode: false,
  });
  await until(() => state.socketFor(18791) && state.socketFor(18793) && state.socketFor(18795));
  return state;
}
const inboxes = socket => socket.sent.filter(item => item.type === 'inbox');

test('a broadcast reaches other Harnesses as an unread hint and reading consumes it', async t => {
  const { commandOn, socketFor, stored } = await twoHarnesses(t);
  await commandOn(18791, 'a-send', 'send_message', { text: 'hello from A' });
  const sent = resultOf(socketFor(18791), 'a-send').result;
  assert.equal(sent.from, '18791');
  assert.equal(sent.to, 'all');
  assert.deepEqual(sent.delivered, ['18793']);
  assert.equal(stored.agentMessages.length, 1);

  const inbox = inboxes(socketFor(18793))[0];
  assert.equal(inbox.unread, 1);
  assert.deepEqual(inbox.senders, ['18791']);
  assert.equal(inboxes(socketFor(18791)).length, 0, 'a broadcast is not unread for its sender');

  await commandOn(18793, 'b-read', 'messages', {});
  const read = resultOf(socketFor(18793), 'b-read').result;
  assert.deepEqual(read.messages.map(message => message.text), ['hello from A']);
  assert.equal(read.cursor, sent.id);
  assert.equal(read.unread, 0);
  assert.equal(stored.agentCursors['18793'], sent.id);

  await commandOn(18793, 'b-read-again', 'messages', {});
  const again = resultOf(socketFor(18793), 'b-read-again').result;
  assert.deepEqual(again.messages, []);
  assert.equal(again.cursor, sent.id);
});

test('direct messages reach only the target port and broadcasts never echo to the sender', async t => {
  const { commandOn, socketFor } = await threeHarnesses(t);
  await commandOn(18791, 'a-broadcast', 'send_message', { text: 'hello-all' });
  await commandOn(18793, 'b-direct', 'send_message', { to: '18795', text: 'only-c' });
  assert.deepEqual(resultOf(socketFor(18793), 'b-direct').result.delivered, ['18795']);

  const lastInbox = socket => inboxes(socket).at(-1);
  assert.deepEqual({ unread: lastInbox(socketFor(18795)).unread, senders: lastInbox(socketFor(18795)).senders }, { unread: 2, senders: ['18791', '18793'] });
  assert.equal(inboxes(socketFor(18791)).length, 0, 'A gets no hint for its own broadcast or for a message to C');
  assert.equal(inboxes(socketFor(18793)).length, 1, 'B does not get an extra hint for its own direct message');
  assert.deepEqual(inboxes(socketFor(18793))[0].senders, ['18791'], 'B only has the earlier broadcast pending');

  await commandOn(18791, 'a-read', 'messages', {});
  assert.deepEqual(resultOf(socketFor(18791), 'a-read').result.messages, [], 'A cannot read its own broadcast');
  await commandOn(18793, 'b-read', 'messages', {});
  assert.deepEqual(resultOf(socketFor(18793), 'b-read').result.messages.map(message => message.text), ['hello-all']);
  await commandOn(18795, 'c-read', 'messages', {});
  assert.deepEqual(resultOf(socketFor(18795), 'c-read').result.messages.map(message => message.text), ['hello-all', 'only-c']);
});

test('after replays from an explicit id and limit caps each read', async t => {
  const { commandOn, socketFor } = await twoHarnesses(t);
  const ids = [];
  for (const text of ['first', 'second', 'third']) {
    await commandOn(18791, `send-${text}`, 'send_message', { text });
    ids.push(resultOf(socketFor(18791), `send-${text}`).result.id);
  }
  await commandOn(18793, 'replay', 'messages', { after: ids[0], limit: 1 });
  const replay = resultOf(socketFor(18793), 'replay').result;
  assert.deepEqual(replay.messages.map(message => message.text), ['second']);
  assert.equal(replay.cursor, ids[1]);

  await commandOn(18793, 'next', 'messages', {});
  assert.deepEqual(resultOf(socketFor(18793), 'next').result.messages.map(message => message.text), ['third']);
  await commandOn(18793, 'done', 'messages', {});
  assert.deepEqual(resultOf(socketFor(18793), 'done').result.messages, []);
});

test('expired messages are pruned on read and dropped from storage', async t => {
  const now = Date.now();
  const { commandOn, socketFor, stored } = await fixture(t, {
    connections: [{ port: 18791, token: 'a'.repeat(64) }],
    enabled: true,
    foregroundMode: false,
    agentMessages: [
      { id: 1, at: now - 11 * 60000, from: '18793', to: 'all', text: 'expired' },
      { id: 2, at: now, from: '18793', to: 'all', text: 'fresh' },
    ],
    agentSeq: 2,
  });
  await until(() => socketFor(18791));
  await commandOn(18791, 'read', 'messages', {});
  assert.deepEqual(resultOf(socketFor(18791), 'read').result.messages.map(message => message.text), ['fresh']);
  assert.deepEqual(stored.agentMessages.map(message => message.text), ['fresh']);
});

test('storage keeps only the newest 100 messages', async t => {
  const now = Date.now();
  const history = Array.from({ length: 99 }, (_, index) => ({ id: index + 1, at: now, from: '18795', to: 'all', text: `m${index + 1}` }));
  const { commandOn, socketFor, stored } = await fixture(t, {
    connections: [{ port: 18791, token: 'a'.repeat(64) }, { port: 18793, token: 'b'.repeat(64) }],
    enabled: true,
    foregroundMode: false,
    agentMessages: history,
    agentSeq: 99,
  });
  await until(() => socketFor(18791) && socketFor(18793));
  for (let index = 0; index < 6; index += 1) await commandOn(18791, `send-${index}`, 'send_message', { text: `new-${index}` });
  assert.equal(stored.agentMessages.length, 100);
  assert.equal(stored.agentMessages[0].id, 6);
  assert.equal(stored.agentMessages.at(-1).id, 105);
  assert.equal(stored.agentSeq, 105);
});

test('the twenty-first message in a minute is rate limited', async t => {
  const { commandOn, socketFor } = await twoHarnesses(t);
  for (let index = 0; index < 20; index += 1) {
    await commandOn(18791, `send-${index}`, 'send_message', { text: `m${index}` });
    assert.ok(resultOf(socketFor(18791), `send-${index}`).result, `message ${index + 1} should be accepted`);
  }
  await commandOn(18791, 'send-21', 'send_message', { text: 'too many' });
  assert.match(resultOf(socketFor(18791), 'send-21').error, /^MESSAGE_RATE_LIMITED: at most 20 messages per minute per Harness$/);
});

test('a fresh pairing starts at the current message head instead of replaying history', async t => {
  const now = Date.now();
  const { stored, message, commandOn, socketFor } = await fixture(t, {
    connections: [{ port: 18791, token: 'a'.repeat(64) }],
    enabled: true,
    foregroundMode: false,
    agentMessages: [
      { id: 1, at: now, from: '18793', to: 'all', text: 'old one' },
      { id: 2, at: now, from: '18793', to: 'all', text: 'old two' },
    ],
    agentSeq: 2,
  });
  await until(() => socketFor(18791));
  await message('connect', { port: 18793, code: '12345678' });
  assert.equal(stored.agentCursors['18793'], 2);
  await commandOn(18793, 'new-read', 'messages', {});
  assert.deepEqual(resultOf(socketFor(18793), 'new-read').result.messages, []);
  assert.equal(resultOf(socketFor(18793), 'new-read').result.cursor, 2);
});

test('a reconnect keeps its saved cursor so messages sent while offline are read', async t => {
  const now = Date.now();
  const { commandOn, socketFor } = await fixture(t, {
    connections: [{ port: 18791, token: 'a'.repeat(64) }],
    enabled: true,
    foregroundMode: false,
    agentMessages: [{ id: 6, at: now, from: '18793', to: 'all', text: 'while away' }],
    agentSeq: 6,
    agentCursors: { 18791: 5, 18793: 5 },
  });
  await until(() => socketFor(18791));
  await commandOn(18791, 'offline-read', 'messages', {});
  const result = resultOf(socketFor(18791), 'offline-read').result;
  assert.deepEqual(result.messages.map(message => message.text), ['while away']);
  assert.equal(result.cursor, 6);
  assert.equal(result.unread, 0);
});

test('invalid targets and blank text are rejected without storing anything', async t => {
  const { commandOn, socketFor, stored } = await twoHarnesses(t);
  for (const [index, to] of ['abc', '80', '1023', '65536'].entries()) {
    await commandOn(18791, `bad-${index}`, 'send_message', { to, text: 'hi' });
    assert.match(resultOf(socketFor(18791), `bad-${index}`).error, /^MESSAGE_TARGET: to must be a port between 1024 and 65535$/);
  }
  await commandOn(18791, 'blank', 'send_message', { text: '   ' });
  assert.match(resultOf(socketFor(18791), 'blank').error, /^MESSAGE_TEXT: text must not be blank$/);
  assert.equal(stored.agentMessages, undefined);
});

test('message text drops control characters but keeps newlines', async t => {
  const { commandOn, socketFor, stored } = await twoHarnesses(t);
  await commandOn(18791, 'controls', 'send_message', { text: 'line1\u001b[31mred\u0000x\nline2\tend' });
  assert.equal(resultOf(socketFor(18791), 'controls').result.text, 'line1[31mredx\nline2\tend');
  assert.equal(stored.agentMessages.at(-1).text, 'line1[31mredx\nline2\tend');
});

test('an inbox over the unread cap returns only the newest fifty messages', async t => {
  const now = Date.now();
  const messages = Array.from({ length: 60 }, (_, index) => ({ id: index + 1, at: now, from: '18793', to: 'all', text: `m${index + 1}` }));
  const { commandOn, socketFor, stored } = await fixture(t, {
    connections: [{ port: 18791, token: 'a'.repeat(64) }],
    enabled: true,
    foregroundMode: false,
    agentMessages: messages,
    agentSeq: 60,
  });
  await until(() => socketFor(18791));
  await commandOn(18791, 'read', 'messages', {});
  const result = resultOf(socketFor(18791), 'read').result;
  assert.equal(result.messages.length, 50);
  assert.equal(result.messages[0].id, 11);
  assert.equal(result.messages.at(-1).id, 60);
  assert.equal(result.cursor, 60);
  assert.equal(result.unread, 0);
  assert.equal(stored.agentCursors['18791'], 60);
});

test('an unread hint above the cap reports the cap instead of a count the bridge rejects', async t => {
  const now = Date.now();
  const messages = Array.from({ length: 60 }, (_, index) => ({ id: index + 1, at: now, from: '18795', to: 'all', text: `m${index + 1}` }));
  const { commandOn, socketFor } = await fixture(t, {
    connections: [{ port: 18791, token: 'a'.repeat(64) }, { port: 18793, token: 'b'.repeat(64) }],
    enabled: true,
    foregroundMode: false,
    agentMessages: messages,
    agentSeq: 60,
  });
  await until(() => socketFor(18791) && socketFor(18793));
  await commandOn(18793, 'ping', 'send_message', { text: 'ping' });
  const inbox = inboxes(socketFor(18791)).at(-1);
  assert.equal(inbox.unread, 50);
  assert.deepEqual(inbox.senders, ['18795', '18793']);
});

test('cleanup previews and closes only tabs this harness opened', async t => {
  const { commandOn, socketFor, tabUrls } = await twoHarnesses(t);
  await commandOn(18791, 'a-claim', 'claim', { tabId: 7 });
  await commandOn(18791, 'a-open', 'open', { url: 'https://example.com/a', group: 'cleanup' });
  await commandOn(18793, 'b-open', 'open', { url: 'https://example.com/b', group: 'cleanup' });
  const opened = resultOf(socketFor(18791), 'a-open').result.tabId;
  const other = resultOf(socketFor(18793), 'b-open').result.tabId;
  assert.equal(opened, 9);
  assert.equal(other, 10);
  await commandOn(18791, 'a-release', 'release', { tabId: 9 });

  await commandOn(18791, 'a-dry', 'cleanup', { dryRun: true });
  const dry = resultOf(socketFor(18791), 'a-dry').result;
  assert.equal(dry.dryRun, true);
  assert.deepEqual(dry.wouldClose.map(item => item.tabId), [9]);
  assert.deepEqual(dry.closed, []);
  assert.ok(tabUrls.has(9) && tabUrls.has(10));

  await commandOn(18791, 'a-keep', 'cleanup', { keep: [9] });
  const kept = resultOf(socketFor(18791), 'a-keep').result;
  assert.deepEqual(kept.closed, []);
  assert.deepEqual(kept.kept.map(item => item.tabId), [9]);
  assert.ok(tabUrls.has(9));

  await commandOn(18791, 'a-clean', 'cleanup', {});
  const cleaned = resultOf(socketFor(18791), 'a-clean').result;
  assert.deepEqual(cleaned.closed.map(item => item.tabId), [9]);
  assert.deepEqual(cleaned.failed, []);
  assert.ok(!tabUrls.has(9));
  assert.ok(tabUrls.has(10), 'another harness tab must stay open');
  assert.ok(!cleaned.closed.some(item => item.tabId === 7), 'a claimed user tab must not be in closed');
});

test('close follows the popup force-close setting unless the call overrides it', async t => {
  const { api, stored, commandOn, socketFor, listeners, settled } = await twoHarnesses(t);
  stored.forceCloseBeforeUnload = false;
  await commandOn(18791, 'a-claim', 'claim', { tabId: 7 });
  const dialogs = [];
  const send = api.debugger.sendCommand;
  api.debugger.sendCommand = async (target, method, params) => {
    if (method === 'Page.handleJavaScriptDialog') dialogs.push(params);
    return send(target, method, params);
  };
  const remove = api.tabs.remove;
  api.tabs.remove = async id => {
    listeners.debugEvent({ tabId: id }, 'Page.javascriptDialogOpening', { type: 'beforeunload', message: 'Leave?' });
    return remove(id);
  };

  await commandOn(18791, 'a-close-off', 'close', { tabId: 7 });
  assert.equal(resultOf(socketFor(18791), 'a-close-off').result.forcedBeforeUnload, false);
  assert.deepEqual(dialogs, []);

  await commandOn(18791, 'a-claim-again', 'claim', { tabId: 8 });
  await commandOn(18791, 'a-close-on', 'close', { tabId: 8, force: true });
  await settled();
  assert.equal(resultOf(socketFor(18791), 'a-close-on').result.forcedBeforeUnload, true);
  assert.deepEqual(dialogs, [{ accept: true }]);
});

test('disconnecting closes tabs this harness opened but keeps claimed user tabs', async t => {
  const { api, commandOn, socketFor, tabUrls } = await twoHarnesses(t);
  const removed = [];
  const remove = api.tabs.remove;
  api.tabs.remove = async id => { removed.push(id); return remove(id); };
  await commandOn(18791, 'a-claim', 'claim', { tabId: 7 });
  await commandOn(18791, 'a-open', 'open', { url: 'https://example.com/a', group: 'cleanup' });
  await commandOn(18793, 'b-open', 'open', { url: 'https://example.com/b', group: 'cleanup' });
  assert.equal(resultOf(socketFor(18791), 'a-open').result.tabId, 9);
  assert.equal(resultOf(socketFor(18793), 'b-open').result.tabId, 10);
  await commandOn(18791, 'a-release', 'release', { tabId: 9 });

  socketFor(18791).close();
  await until(() => !tabUrls.has(9));
  assert.ok(!removed.includes(7), 'a claimed user tab must stay open');
  assert.ok(tabUrls.has(10), 'another harness tab must stay open');
});

test('an idle released agent tab closes after thirty minutes and leaves user and other Harness tabs alone', async t => {
  const { api, commandOn, socketFor, listeners, session, tabUrls } = await twoHarnesses(t);
  const removed = [];
  const remove = api.tabs.remove;
  api.tabs.remove = async id => { removed.push(id); return remove(id); };
  await commandOn(18791, 'a-claim', 'claim', { tabId: 7 });
  await commandOn(18791, 'a-open', 'open', { url: 'https://example.com/a', group: 'idle' });
  await commandOn(18793, 'b-open', 'open', { url: 'https://example.com/b', group: 'idle' });
  assert.equal(resultOf(socketFor(18791), 'a-open').result.tabId, 9);
  assert.equal(resultOf(socketFor(18793), 'b-open').result.tabId, 10);
  await until(() => session.openedTabActivity?.length === 2);
  await commandOn(18791, 'a-release', 'release', { tabId: 9 });

  const old = Date.now() - IDLE_CLOSE_MS - 1;
  await api.storage.session.set({ openedTabActivity: session.openedTabActivity.map(row => row.tabId === 9 ? { ...row, lastActivityAt: old } : row) });
  listeners.alarm({ name: 'idle-tabs' });
  await until(() => !tabUrls.has(9));
  assert.ok(removed.includes(9));
  assert.ok(!removed.includes(7), 'a claimed user tab must not be closed as idle');
  assert.ok(tabUrls.has(10), 'another Harness tab must stay open');
  assert.deepEqual((session.openedTabActivity ?? []).map(row => row.tabId), [10]);
  await commandOn(18791, 'a-cleanup', 'cleanup', {});
  assert.deepEqual(resultOf(socketFor(18791), 'a-cleanup').result.closed, [], 'the idle-closed tab is no longer in this session opened list');
});

test('a tab still under the debugger is never closed as idle', async t => {
  const { api, commandOn, socketFor, listeners, session, tabUrls } = await twoHarnesses(t);
  await commandOn(18791, 'a-open', 'open', { url: 'https://example.com/a', group: 'idle' });
  assert.equal(resultOf(socketFor(18791), 'a-open').result.tabId, 9);
  await until(() => session.openedTabActivity?.length === 1);
  const old = Date.now() - IDLE_CLOSE_MS - 1;
  await api.storage.session.set({ openedTabActivity: [{ tabId: 9, port: 18791, lastActivityAt: old }] });
  listeners.alarm({ name: 'idle-tabs' });
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(tabUrls.has(9), 'attached tab must not be closed');

  await commandOn(18791, 'a-release', 'release', { tabId: 9 });
  await api.storage.session.set({ openedTabActivity: [{ tabId: 9, port: 18791, lastActivityAt: old }] });
  listeners.alarm({ name: 'idle-tabs' });
  await until(() => !tabUrls.has(9));
});

test('idle closing is on by default and only a stored false turns it off', async t => {
  const { api, commandOn, socketFor, listeners, session, stored, tabUrls, alarms } = await fixture(t, {
    connections: [{ port: 18791, token: 'a'.repeat(64) }],
    enabled: true,
    foregroundMode: false,
  });
  await until(() => socketFor(18791));
  await commandOn(18791, 'a-open', 'open', { url: 'https://example.com/a', group: 'idle' });
  assert.equal(resultOf(socketFor(18791), 'a-open').result.tabId, 9);
  await until(() => session.openedTabActivity?.length === 1);
  await commandOn(18791, 'a-release', 'release', { tabId: 9 });
  await until(() => alarms.has('idle-tabs'));

  const old = Date.now() - IDLE_CLOSE_MS - 1;
  await api.storage.session.set({ openedTabActivity: [{ tabId: 9, port: 18791, lastActivityAt: old }] });
  stored.autoCloseIdleTabs = false;
  listeners.storageChanged({ autoCloseIdleTabs: { newValue: false } }, 'local');
  await until(() => !alarms.has('idle-tabs'));
  listeners.alarm({ name: 'idle-tabs' });
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(tabUrls.has(9), 'an explicit false must keep overdue tabs open');

  stored.autoCloseIdleTabs = true;
  listeners.storageChanged({ autoCloseIdleTabs: { newValue: true } }, 'local');
  await until(() => alarms.has('idle-tabs'));
  listeners.alarm({ name: 'idle-tabs' });
  await until(() => !tabUrls.has(9));
});

test('a pinned agent tab is never closed as idle and drops out of tracking', async t => {
  const { api, commandOn, socketFor, listeners, session, tabUrls } = await twoHarnesses(t);
  const get = api.tabs.get;
  api.tabs.get = async id => {
    const tab = await get(id);
    return id === 9 ? { ...tab, pinned: true } : tab;
  };
  await commandOn(18791, 'a-open', 'open', { url: 'https://example.com/a', group: 'idle' });
  assert.equal(resultOf(socketFor(18791), 'a-open').result.tabId, 9);
  await until(() => session.openedTabActivity?.length === 1);
  await commandOn(18791, 'a-release', 'release', { tabId: 9 });

  const old = Date.now() - IDLE_CLOSE_MS - 1;
  await api.storage.session.set({ openedTabActivity: [{ tabId: 9, port: 18791, lastActivityAt: old }] });
  listeners.alarm({ name: 'idle-tabs' });
  await until(() => (session.openedTabActivity ?? []).length === 0);
  assert.ok(tabUrls.has(9), 'a pinned tab must stay open');
});

test('a tracked tab that no longer exists is forgotten without an error', async t => {
  const { api, commandOn, socketFor, listeners, session, tabUrls } = await twoHarnesses(t);
  await commandOn(18791, 'a-open', 'open', { url: 'https://example.com/a', group: 'idle' });
  assert.equal(resultOf(socketFor(18791), 'a-open').result.tabId, 9);
  await until(() => session.openedTabActivity?.length === 1);
  await commandOn(18791, 'a-release', 'release', { tabId: 9 });

  const get = api.tabs.get;
  api.tabs.get = async id => {
    if (id === 9) throw new Error('No tab with id: 9.');
    return get(id);
  };
  const old = Date.now() - IDLE_CLOSE_MS - 1;
  await api.storage.session.set({ openedTabActivity: [{ tabId: 9, port: 18791, lastActivityAt: old }] });
  listeners.alarm({ name: 'idle-tabs' });
  await until(() => (session.openedTabActivity ?? []).length === 0);
  assert.ok(tabUrls.has(9), 'the fake removal must not touch other tabs');
});

test('chrome_status reports how many tabs are tracked and when the next one closes', async t => {
  const { api, commandOn, socketFor, listeners, session } = await twoHarnesses(t);
  await commandOn(18791, 'a-open', 'open', { url: 'https://example.com/a', group: 'idle' });
  assert.equal(resultOf(socketFor(18791), 'a-open').result.tabId, 9);
  await until(() => session.openedTabActivity?.length === 1);
  await commandOn(18791, 'a-release', 'release', { tabId: 9 });
  const old = Date.now() - 60_000;
  await api.storage.session.set({ openedTabActivity: [{ tabId: 9, port: 18791, lastActivityAt: old }] });

  const status = await new Promise(resolve => {
    listeners.message({ action: 'status' }, { id: chrome.runtime.id, url: chrome.runtime.getURL('popup.html') }, resolve);
  });
  assert.equal(status.ok, true);
  assert.equal(status.idle.enabled, true);
  assert.equal(status.idle.tracked, 1);
  assert.equal(status.idle.timeoutSeconds, 1800);
  assert.equal(status.idle.nextDueAt, new Date(old + 30 * 60 * 1000).toISOString());
});

test('idle closing honors the configured timeout in seconds', async t => {
  const { api, commandOn, socketFor, listeners, session, stored, tabUrls } = await twoHarnesses(t);
  stored.idleCloseSeconds = 1;
  await commandOn(18791, 'a-open', 'open', { url: 'https://example.com/a', group: 'idle' });
  const tabId = resultOf(socketFor(18791), 'a-open').result.tabId;
  await until(() => session.openedTabActivity?.length === 1);
  await commandOn(18791, 'a-release', 'release', { tabId });
  await api.storage.session.set({ openedTabActivity: [{ tabId, port: 18791, lastActivityAt: Date.now() - 2000 }] });
  listeners.alarm({ name: 'idle-tabs' });
  await until(() => !tabUrls.has(tabId));
});

test('an invalid stored idle timeout falls back to thirty minutes', async t => {
  const { api, commandOn, socketFor, listeners, session, stored, tabUrls } = await twoHarnesses(t);
  stored.idleCloseSeconds = 0;
  await commandOn(18791, 'a-open', 'open', { url: 'https://example.com/a', group: 'idle' });
  const tabId = resultOf(socketFor(18791), 'a-open').result.tabId;
  await until(() => session.openedTabActivity?.length === 1);
  await commandOn(18791, 'a-release', 'release', { tabId });
  await api.storage.session.set({ openedTabActivity: [{ tabId, port: 18791, lastActivityAt: Date.now() - IDLE_CLOSE_MS + 1000 }] });
  listeners.alarm({ name: 'idle-tabs' });
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(tabUrls.has(tabId), 'must not treat an invalid timeout as zero');
});

test('turning off idle closing clears the alarm and keeps old tabs open', async t => {
  const { api, commandOn, socketFor, listeners, session, stored, tabUrls, alarms } = await twoHarnesses(t);
  await commandOn(18791, 'a-open', 'open', { url: 'https://example.com/a', group: 'idle' });
  assert.equal(resultOf(socketFor(18791), 'a-open').result.tabId, 9);
  await until(() => session.openedTabActivity?.length === 1 && alarms.has('idle-tabs'));
  stored.autoCloseIdleTabs = false;
  listeners.storageChanged({ autoCloseIdleTabs: { newValue: false } }, 'local');
  await until(() => !alarms.has('idle-tabs'));

  const old = Date.now() - IDLE_CLOSE_MS - 1;
  await api.storage.session.set({ openedTabActivity: [{ tabId: 9, port: 18791, lastActivityAt: old }] });
  listeners.alarm({ name: 'idle-tabs' });
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(tabUrls.has(9));
});

test('idle closing fails closed when Chrome cannot report debugger targets', async t => {
  const { api, commandOn, socketFor, listeners, session, tabUrls } = await twoHarnesses(t);
  await commandOn(18791, 'a-open', 'open', { url: 'https://example.com/a', group: 'idle' });
  assert.equal(resultOf(socketFor(18791), 'a-open').result.tabId, 9);
  await until(() => session.openedTabActivity?.length === 1);
  await api.storage.session.set({ openedTabActivity: [{ tabId: 9, port: 18791, lastActivityAt: Date.now() - IDLE_CLOSE_MS - 1 }] });
  api.debugger.getTargets = async () => { throw new Error('debugger targets unavailable'); };
  listeners.alarm({ name: 'idle-tabs' });
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(tabUrls.has(9), 'must not close when attachment state cannot be verified');
});

test('the tab context menu copies the same reference the @ source sends', async t => {
  const { listeners, contextMenus, offscreenDocs, runtimeMessages } = await fixture(t, {});
  const menu = [...contextMenus.values()][0];
  assert.equal(menu.title, '复制 DSH Chrome Use 引用');
  assert.deepEqual(menu.contexts, ['tab']);

  listeners.contextMenuClicked({ menuItemId: menu.id }, { id: 7, title: '订单列表', url: 'https://shop.test/orders' });
  await until(() => runtimeMessages.length === 1);
  assert.equal(offscreenDocs.length, 1);
  assert.deepEqual(offscreenDocs[0].reasons, ['CLIPBOARD']);
  assert.equal(runtimeMessages[0].type, 'dsh-chrome-use:clipboard-write');
  assert.equal(runtimeMessages[0].text, '[Chrome 标签页 #7] 《订单列表》 https://shop.test/orders\n\n---\n\n');

  // The offscreen document is reused for the next copy.
  listeners.contextMenuClicked({ menuItemId: menu.id }, { id: 8, title: 'Inbox', url: 'https://mail.test/inbox' });
  await until(() => runtimeMessages.length === 2);
  assert.equal(offscreenDocs.length, 1);
  assert.match(runtimeMessages[1].text, /Chrome 标签页 #8/);
});

test('unrelated menu clicks are ignored and clipboard failures are reported', async t => {
  const { listeners, contextMenus, runtimeMessages, setSendMessageResult, message } = await fixture(t, {});
  const menu = [...contextMenus.values()][0];
  listeners.contextMenuClicked({ menuItemId: 'another-item' }, { id: 7, title: 'A', url: 'https://a.test/' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(runtimeMessages.length, 0);

  setSendMessageResult({ ok: false, error: 'CLIPBOARD_WRITE_FAILED: denied' });
  listeners.contextMenuClicked({ menuItemId: menu.id }, { id: 7, title: 'A', url: 'https://a.test/' });
  await until(() => runtimeMessages.length === 1);
  await new Promise(resolve => setImmediate(resolve));
  const status = await message('status');
  assert.match(status.error, /COPY_REFERENCE_FAILED: CLIPBOARD_WRITE_FAILED: denied/);
});


test('the copy retries while the offscreen page is still registering its listener', async t => {
  const { listeners, contextMenus, runtimeMessages, setSendMessageFailures } = await fixture(t, {});
  setSendMessageFailures(2);
  const menu = [...contextMenus.values()][0];
  listeners.contextMenuClicked({ menuItemId: menu.id }, { id: 7, title: '订单列表', url: 'https://shop.test/orders' });
  await until(() => runtimeMessages.length === 1);
  assert.match(runtimeMessages[0].text, /Chrome 标签页 #7/);
});

test('re-creating the menu and firing install keeps exactly one item', async t => {
  const { api, listeners, contextMenus } = await fixture(t, {});
  assert.equal(contextMenus.size, 1);
  listeners.installed();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(contextMenus.size, 1);
  api.contextMenus.create({ id: 'dsh-chrome-use-copy-reference', title: 'duplicate', contexts: ['tab'] }, () => {});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(contextMenus.size, 1);
  assert.equal(contextMenus.get('dsh-chrome-use-copy-reference').title, '复制 DSH Chrome Use 引用');
});

test('the extension accepts a handoff deadline matching its timeoutSec but rejects over-long ones', async t => {
  const { socketFor } = await fixture(t, {
    connections: [{ port: 18791, token: 'a'.repeat(64) }], enabled: true, foregroundMode: false,
  });
  const socket = socketFor(18791);
  await socket.onmessage({ data: JSON.stringify({ type: 'command', id: 'long-handoff', action: 'handoff', args: { tabId: 7, reason: 'scan', timeoutSec: 600 }, deadline: Date.now() + 600_000 }) });
  await until(() => socket.sent.some(message => message.type === 'result' && message.id === 'long-handoff'));
  const accepted = socket.sent.find(message => message.type === 'result' && message.id === 'long-handoff');
  assert.doesNotMatch(accepted.error, /Invalid command deadline/, 'a valid long handoff deadline is accepted');
  // Over the 600s handoff bound the command is rejected before it runs; the
  // worker closes the misbehaving connection instead of acknowledging it.
  await socket.onmessage({ data: JSON.stringify({ type: 'command', id: 'long-handoff-2', action: 'handoff', args: { tabId: 7, reason: 'scan', timeoutSec: 600 }, deadline: Date.now() + 700_000 }) });
  assert.equal(socket.readyState, 3);
  assert.equal(socket.sent.some(message => message.type === 'result' && message.id === 'long-handoff-2'), false);
});
