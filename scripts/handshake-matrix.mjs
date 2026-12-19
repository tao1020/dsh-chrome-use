// node scripts/handshake-matrix.mjs <trusted 0.29.6 checkout with dependencies>
// Run real bridge and worker modules over loopback; Chrome APIs are in-memory.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocket } from 'ws';

if (!process.argv[2]) throw new Error('Pass the path of a trusted legacy checkout');
const roots = { legacy: pathToFileURL(resolve(process.argv[2]) + '/'), current: new URL('../', import.meta.url) };
const id = 'a'.repeat(32);
const origin = `chrome-extension://${id}`;
const event = { addListener() {} };
async function until(check) {
  const deadline = Date.now() + 2500;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('connection state timed out');
    await delay(2);
  }
}

async function run(host, worker) {
  const { Bridge } = await import(new URL('src/bridge.js', roots[host]));
  const bridge = new Bridge({ port: 0, deadlineMs: 3000 });
  await bridge.start();
  const stored = {};
  let popup, writing = false, commands = 0;
  const gate = Promise.withResolvers();
  globalThis.WebSocket = class extends WebSocket {
    constructor(url) {
      assert.equal(url, `ws://127.0.0.1:${bridge.port}/bridge`);
      super(url, { origin });
      this.on('message', bytes => { if (JSON.parse(bytes).type === 'command') commands++; });
    }
  };
  globalThis.chrome = {
    runtime: { id, getURL: name => `${origin}/${name}`, getManifest: () => ({ version: '0.29.6' }),
      onMessage: { addListener(fn) { popup = fn; } }, onStartup: event, onInstalled: event },
    storage: { onChanged: event, session: { get: async () => ({}), set: async () => {} }, local: {
      get: async () => ({ ...stored }), remove: async key => { delete stored[key]; },
      set: async patch => {
        if (patch.connections) { writing = true; await gate.promise; }
        Object.assign(stored, patch);
      },
    } },
    contextMenus: { create: (_, callback) => callback(), onClicked: event },
    action: { setBadgeText() {}, setBadgeBackgroundColor() {} },
    alarms: { onAlarm: event, create: async () => {}, clear: async () => true },
    tabs: { onRemoved: event, query: async () => [] },
    debugger: { onEvent: event, onDetach: event },
  };
  const message = action => new Promise(resolve => popup(action, { id, url: `${origin}/popup.html` }, resolve));
  try {
    await import(new URL(`extension/background.js?host=${host}`, roots[worker]));
    const pairing = message({ action: 'connect', code: bridge.pair().pairingCode, port: bridge.port });
    await until(() => writing);
    const negotiated = host === 'current' && worker === 'current';
    assert.equal(bridge.status().connected, !negotiated);
    assert.equal(bridge.status().features.includes('ready-ack'), worker === 'current');
    let first;
    if (host === 'legacy' && worker === 'current') {
      first = bridge.call('tabs', {}, 'fixture');
      await until(() => commands === 1);
    }
    gate.resolve();
    const paired = await pairing;
    assert.equal(paired.ok, true, paired.error?.replace(/[a-f0-9]{64}/gi, '[redacted]'));
    await until(() => bridge.status().connected);
    assert.deepEqual((await (first ?? bridge.call('tabs', {}, 'fixture'))).tabs, []);
    assert.equal(commands, 1);
    assert.equal((await message({ action: 'disconnect' })).ok, true);
    await until(() => !bridge.peer);
    assert.equal((await message({ action: 'connect', port: bridge.port })).ok, true);
    await until(() => bridge.status().connected);
    assert.deepEqual((await bridge.call('tabs', {}, 'fixture')).tabs, []);
    assert.equal(commands, 2);
    assert.equal(bridge.pending.size, 0);
    if (worker === 'current') {
      // Drop the transport after Chrome has received a command but before
      // its response. A fresh socket must never resubmit that command.
      const reply = Promise.withResolvers();
      let queries = 0;
      chrome.tabs.query = () => { queries++; return reply.promise; };
      const old = bridge.peer;
      const interrupted = assert.rejects(bridge.call('tabs', {}, 'fixture'), /BROWSER_DISCONNECTED.*unknown/);
      await until(() => queries === 1);
      const start = performance.now();
      old.terminate();
      await interrupted;
      reply.resolve([]);
      await until(() => bridge.peer !== old && bridge.status().connected);
      const recovered = Math.round(performance.now() - start);
      assert.equal(queries, 1);
      assert.equal(commands, 3);
      assert.equal(bridge.pending.size, 0);
      assert.deepEqual((await bridge.call('tabs', {}, 'fixture')).tabs, []);
      assert.equal(commands, 4);
      assert.equal(queries, 2);
      console.log(`host=${host} transport recovery=${recovered}ms, no replay`);
    }
    assert.equal((await message({ action: 'disconnect' })).ok, true);
    await until(() => !bridge.peer);
    console.log(`host=${host} worker=${worker} ack=${negotiated} pair + reauth ok`);
  } finally {
    gate.resolve();
    await bridge.stop();
  }
}
for (const host of Object.keys(roots)) for (const worker of Object.keys(roots)) await run(host, worker);
