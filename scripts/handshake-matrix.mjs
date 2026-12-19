// node scripts/handshake-matrix.mjs <trusted 0.29.6 checkout with dependencies> [rounds]
// Run real bridge and worker modules over loopback; Chrome APIs are in-memory.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay, setImmediate as yieldTurn } from 'node:timers/promises';
import { WebSocket } from 'ws';

if (!process.argv[2]) throw new Error('Pass the path of a trusted legacy checkout');
const roots = { legacy: pathToFileURL(resolve(process.argv[2]) + '/'), current: new URL('../', import.meta.url) };
const id = 'a'.repeat(32);
const origin = `chrome-extension://${id}`;
const event = { addListener() {} };
const rounds = Number(process.argv[3] ?? 10);
if (!Number.isSafeInteger(rounds) || rounds < 1 || rounds > 100000) throw new Error('Expected 1..100000 measured rounds');
const warmup = 10;
const tabs = [7, 8, 9, 10];
function percentiles(values) {
  values.sort((a, b) => a - b);
  return [0.5, 0.95, 0.99].map(q => Number(values[Math.ceil(values.length * q) - 1].toFixed(3)));
}

function browser() {
  const attached = new Set();
  const keys = new Map(tabs.map(id => [id, 0]));
  let active, readers = 0, peak = 0, reads = 0;
  const api = {
    onEvent: event, onDetach: event,
    async attach({ tabId }) { assert.ok(!attached.has(tabId)); attached.add(tabId); },
    async detach({ tabId }) { attached.delete(tabId); },
    async sendCommand({ tabId }, method, params) {
      assert.ok(attached.has(tabId), 'command reached a detached tab');
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: `main-${tabId}` } } };
      if (method === 'Runtime.evaluate') return { result: { value: params.expression === 'document.visibilityState' ? 'visible' : null } };
      if (method === 'Accessibility.getFullAXTree') {
        reads++;
        peak = Math.max(peak, ++readers);
        await yieldTurn();
        readers--;
        return { nodes: Array.from({ length: 16 }, (_, i) => ({ role: { value: 'button' },
          name: { value: i ? `control-${i}` : `tab-${tabId}` }, backendDOMNodeId: 42 + i })) };
      }
      if (method === 'Input.dispatchKeyEvent') {
        assert.equal(params.key, 'Enter');
        if (params.type === 'keyUp') {
          assert.equal(active, tabId, 'interleaved input');
          active = undefined;
        } else {
          assert.equal(params.type, 'keyDown');
          assert.equal(active, undefined, 'two tabs held the input lock');
          active = tabId;
          keys.set(tabId, keys.get(tabId) + 1);
          await yieldTurn();
        }
      }
      return {};
    },
  };
  return { api, attached, keys, get peak() { return peak; }, get reads() { return reads; }, get active() { return active; } };
}

async function exercise(bridge, sim, host, worker, wire) {
  const owner = tabId => `fixture-${tabId}`;
  const call = (action, tabId, args = {}) => bridge.call(action, { tabId, ...args }, owner(tabId));
  const parallel = fn => Promise.all(tabs.map(fn));
  await parallel(id => call('claim', id));
  assert.equal(sim.attached.size, tabs.length);
  const before = wire.commands;
  await assert.rejects(bridge.call('key', { tabId: 7, key: 'Enter' }, owner(8)), /TAB_NOT_OWNED/);
  if (host === 'current' && worker === 'legacy') {
    const steps = [{ action: 'key', args: { key: 'Enter' } }, { action: 'paste', args: { ref: 'old' } }];
    await assert.rejects(call('batch', 7, { steps }), /ACTION_NOT_ALLOWED/);
    await assert.rejects(call('fill', 7, { ref: 'old', text: 'fixture' }), /ACTION_NOT_ALLOWED/);
    await assert.rejects(call('content', 7, { contentId: 'new' }), /ACTION_NOT_ALLOWED/);
    await assert.rejects(call('screenshot', 7, { preview: true }), /ACTION_NOT_ALLOWED/);
  }
  // A completed round trip fences the asynchronous command counter.
  await bridge.call('tabs', {}, 'fixture');
  assert.equal(wire.commands, before + 1, 'rejected work reached the extension');
  const first = call('snapshot', 7, host === 'current' ? { baselineId: 'new' } : {});
  await assert.rejects(call('key', 7, { key: 'Enter' }), /TAB_BUSY/);
  const snap = await first;
  assert.equal(Boolean(snap.baselineId), host === 'current' && worker === 'current');
  if (snap.baselineId) {
    const delta = await call('snapshot', 7, { baselineId: snap.baselineId });
    assert.deepEqual(delta.delta, { from: snap.baselineId, count: 16, splices: [] });
  }
  const readMs = [], inputMs = [];
  const initialReads = sim.reads;
  for (let round = -warmup; round < rounds; round++) {
    const start = performance.now();
    const results = await parallel(id => call('snapshot', id, { includeFrames: false }));
    const mid = performance.now();
    assert.equal(new Set(results.map(row => row.elements[0].ref)).size, tabs.length);
    for (const [index, row] of results.entries()) assert.equal(row.elements[0].name, `tab-${tabs[index]}`);
    const write = performance.now();
    const replies = await parallel(id => call('key', id, { key: 'Enter' }));
    const end = performance.now();
    assert.ok(replies.every(row => row.pressed === 'Enter'));
    assert.equal(sim.active, undefined);
    assert.equal(bridge.pending.size + bridge.busyTabs.size, 0);
    if (round >= 0) { readMs.push(mid - start); inputMs.push(end - write); }
  }
  assert.equal(sim.reads - initialReads, (rounds + warmup) * tabs.length);
  assert.ok(sim.peak > 1, 'different tabs did not overlap reads');
  assert.ok([...sim.keys.values()].every(count => count === rounds + warmup));
  await parallel(id => call('release', id));
  assert.equal(sim.attached.size + bridge.claims.size, 0);
  console.log(JSON.stringify({ host, worker, rounds, warmup, tabs: tabs.length, peakReads: sim.peak,
    ...(rounds < 100 ? { smokeOnly: true } : { quantiles: ['p50', 'p95', 'p99'],
      snapshotGroupMs: percentiles(readMs), keyGroupMs: percentiles(inputMs) }) }));
}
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
  const sim = browser();
  const wire = { get commands() { return commands; } };
  const gate = Promise.withResolvers();
  globalThis.WebSocket = class extends WebSocket {
    constructor(url) {
      assert.equal(url, `ws://127.0.0.1:${bridge.port}/bridge`);
      super(url, { origin });
      this.on('message', bytes => {
        const frame = JSON.parse(bytes);
        if (frame.type !== 'command') return;
        commands++;
        if (wire.drop && frame.action === 'key' && frame.args.tabId === 7) {
          wire.source = this;
          wire.lostId = frame.id;
        }
      });
    }
    send(bytes, ...args) {
      const message = JSON.parse(bytes);
      if (message.type === 'result' && wire.drop && wire.source === this && message.id === wire.lostId && message.result?.pressed === 'Enter') {
        wire.drop = false;
        wire.late = bytes;
        return;
      }
      if (message.type === 'result' && wire.inject) {
        wire.inject = false;
        assert.notEqual(this, wire.source);
        assert.notEqual(message.id, wire.lostId);
        wire.newId = message.id;
        super.send(wire.late);
      }
      return super.send(bytes, ...args);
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
    tabs: { onRemoved: event, query: async () => [], get: async id => ({ id, active: true, url: `https://fixture.invalid/${id}` }) },
    debugger: sim.api,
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
    await exercise(bridge, sim, host, worker, wire);
    await bridge.call('claim', { tabId: 7 }, 'fault');
    const oldPeer = bridge.peer;
    const prior = sim.keys.get(7);
    const count = commands;
    wire.drop = true;
    const lost = assert.rejects(bridge.call('key', { tabId: 7, key: 'Enter' }, 'fault'), /BROWSER_DISCONNECTED.*unknown/);
    await until(() => wire.late);
    assert.equal(sim.keys.get(7), prior + 1);
    assert.equal(sim.active, undefined);
    const start = performance.now();
    oldPeer.terminate();
    await lost;
    await until(() => !sim.attached.size);
    if (worker === 'legacy') assert.equal((await message({ action: 'connect', port: bridge.port })).ok, true);
    await until(() => bridge.peer !== oldPeer && bridge.status().connected);
    const recoveredMs = Math.round(performance.now() - start);
    assert.equal(bridge.claims.size + bridge.busyTabs.size + bridge.pending.size, 0);
    await assert.rejects(bridge.call('key', { tabId: 7, key: 'Enter' }, 'fault'), /TAB_NOT_OWNED/);
    wire.inject = true;
    // Observe after the bridge handler, before the real claim result.
    let ignored = false;
    bridge.peer.once('message', bytes => {
      const packet = JSON.parse(bytes);
      ignored = packet.type === 'result' && packet.id === wire.lostId &&
        !bridge.pending.has(wire.lostId) && bridge.pending.has(wire.newId);
    });
    assert.equal((await bridge.call('claim', { tabId: 7 }, 'new-owner')).attached, true);
    assert.equal(ignored, true, 'late result must leave the new claim pending');
    assert.equal(wire.inject, false);
    await bridge.call('release', { tabId: 7 }, 'new-owner');
    assert.equal(commands, count + 3, 'unexpected command after reconnect');
    assert.equal(sim.keys.get(7), prior + 1, 'unconfirmed input was replayed');
    assert.equal(sim.attached.size + bridge.claims.size + bridge.pending.size, 0);
    assert.equal((await message({ action: 'disconnect' })).ok, true);
    await until(() => !bridge.peer);
    console.log(`host=${host} worker=${worker} ack=${negotiated} lost write reply: one dispatch, stale result ignored, ${worker === 'legacy' ? 'manual' : 'auto'} recovery=${recoveredMs}ms`);
  } finally {
    gate.resolve();
    await bridge.stop();
  }
}
for (const host of Object.keys(roots)) for (const worker of Object.keys(roots)) await run(host, worker);
