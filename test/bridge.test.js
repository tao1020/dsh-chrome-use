import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { Bridge } from '../src/bridge.js';
import { decodePairingCode, encodePairingCode } from '../extension/pairing-code.js';
import { PARALLEL_TABS, HANDOFF_WAIT, FEISHU_DOCS, FEISHU_EDIT, WORKBENCH } from '../extension/protocol.js';

const origin = `chrome-extension://${'a'.repeat(32)}`;
async function fixture(t, options = {}) {
  const bridge = new Bridge({ port: 0, ...options });
  await bridge.start();
  t.after(() => bridge.stop());
  return bridge;
}
async function socket(bridge, auth, customOrigin = origin) {
  const ws = new WebSocket(`ws://127.0.0.1:${bridge.port}/bridge`, { origin: customOrigin });
  await once(ws, 'open');
  const result = once(ws, 'message');
  ws.send(JSON.stringify(auth));
  return { ws, response: JSON.parse((await result)[0].toString()) };
}
async function pair(bridge) { return socket(bridge, { type: 'pair', code: bridge.pair().code, features: [PARALLEL_TABS] }); }
function respond(ws, handler = command => ({ tabId: command.args.tabId ?? 7, ok: true })) {
  ws.on('message', bytes => {
    const request = JSON.parse(bytes);
    if (request.type === 'command') ws.send(JSON.stringify({ type: 'result', id: request.id, result: handler(request) }));
  });
}
async function until(predicate, timeout = 2000) {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeout) throw new Error('condition not reached in time');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}
function hold(ws, shouldHold = () => true) {
  const held = [];
  const sent = [];
  ws.on('message', bytes => {
    const message = JSON.parse(bytes);
    sent.push(message);
    if (message.type !== 'command') return;
    if (shouldHold(message)) { held.push(message); return; }
    ws.send(JSON.stringify({ type: 'result', id: message.id, result: { tabId: message.args.tabId ?? 7 } }));
  });
  return { held, sent };
}

for (const supported of [false, true]) {
  test(`AX delta dispatch negotiates before sending exactly once (supported=${supported})`, async t => {
    const bridge = await fixture(t);
    const features = ['ready-ack', ...(supported ? ['ax-delta-v1'] : [])];
    const { ws, response } = await socket(bridge, { type: 'pair', code: bridge.pair().code, features });
    assert.equal(response.features.includes('ax-delta-v1'), supported);
    ws.send(JSON.stringify({ type: 'ready-ack' }));
    await until(() => bridge.status().connected);
    const requests = [];
    respond(ws, command => {
      if (command.action === 'snapshot') requests.push(command.args);
      return { tabId: 7 };
    });
    await bridge.call('claim', { tabId: 7 }, 'chat');
    const args = Object.freeze({ tabId: 7, baselineId: 'new', includeFrames: false });
    await bridge.call('snapshot', args, 'chat');
    assert.deepEqual(requests, [supported ? args : { tabId: 7, includeFrames: false }]);
  });
}

test('paste and its entire batch require a single-dispatch worker', async t => {
  for (const supported of [false, true]) {
    const bridge = await fixture(t);
    const features = ['clipboard-paste', ...(supported ? ['paste-once-v1'] : [])];
    const { ws } = await socket(bridge, { type: 'pair', code: bridge.pair().code, features });
    const { sent } = hold(ws, () => false);
    await bridge.call('claim', { tabId: 7 }, 'a');
    const steps = [{ action: 'key', args: { key: 'Tab' } }, { action: 'paste', args: { ref: 'r' } }];
    for (const [action, args] of [['paste', { ref: 'r' }], ['batch', { steps }]]) {
      const call = bridge.call(action, { tabId: 7, ...args }, 'a');
      if (supported) await call;
      else await assert.rejects(call, /ACTION_NOT_ALLOWED: upgrade.*no steps sent/);
    }
    assert.deepEqual(sent.map(item => item.action), supported ? ['claim', 'paste', 'batch'] : ['claim']);
  }
});

test('legacy workers never receive a preview request as a full-resolution capture', async t => {
  const bridge = await fixture(t);
  const { ws } = await pair(bridge);
  const { sent } = hold(ws, () => false);
  await bridge.call('claim', { tabId: 7 }, 'a');
  await bridge.call('screenshot', { tabId: 7 }, 'a');
  await assert.rejects(bridge.call('screenshot', { tabId: 7, preview: true }, 'a'), /ACTION_NOT_ALLOWED/);
  assert.deepEqual(sent.map(item => item.action), ['claim', 'screenshot']);
});

test('content continuations never silently restart on a legacy peer', async t => {
  const bridge = await fixture(t);
  const { ws } = await pair(bridge);
  const { sent } = hold(ws, () => false);
  await bridge.call('claim', { tabId: 7 }, 'a');
  await bridge.call('content', { tabId: 7 }, 'a');
  await assert.rejects(bridge.call('content', { tabId: 7, contentId: 'new' }, 'a'), /ACTION_NOT_ALLOWED/);
  assert.deepEqual(sent.map(item => item.action), ['claim', 'content']);
});

test('a plan-only worker cannot silently ignore a budget', async t => {
  const bridge = await fixture(t);
  const { ws } = await socket(bridge, { type: 'pair', code: bridge.pair().code, features: [PARALLEL_TABS, 'local-plan-v1'] });
  const { sent } = hold(ws, () => false);
  await bridge.call('claim', { tabId: 7 }, 'a');
  const args = { tabId: 7, plan: true, steps: [{ action: 'key', args: { key: 'Tab' } }] };
  await bridge.call('batch', args, 'a');
  await assert.rejects(bridge.call('batch', { ...args, budget: { operations: 2 } }, 'a'), /plan budgets/);
  await assert.rejects(bridge.call('batch', { ...args, resume: { origin: 'https://example.org', path: '/', marker: '#record', attribute: 'data-id', value: '42' },
    steps: [{ action: 'click', target: { role: 'button', name: 'Continue' } }] }, 'a'), /verified resume/);
  assert.deepEqual(sent.map(item => item.action), ['claim', 'batch']);
});

test('legacy workers receive no fill or prefix of a batch containing fill', async t => {
  const bridge = await fixture(t);
  const { ws } = await pair(bridge);
  const { sent } = hold(ws, () => false);
  await bridge.call('claim', { tabId: 7 }, 'a');
  const field = { ref: 'a', text: 'sample' };
  for (const [action, args] of [['fill', field], ['fill_many', { mode: 'independent', fields: [field] }]]) {
    await assert.rejects(bridge.call(action, { tabId: 7, ...args }, 'a'), /verified fill; no steps sent/);
    const steps = [{ action: 'key', args: { key: 'Tab' } }, { action, args }];
    await assert.rejects(bridge.call('batch', { tabId: 7, steps }, 'a'), /verified fill; no steps sent/);
  }
  assert.deepEqual(sent.map(item => item.action), ['claim']);
});

test('legacy workers never receive a batch that depends on nested verification', async t => {
  const bridge = await fixture(t);
  const { ws } = await pair(bridge);
  const { sent } = hold(ws, () => false);
  await bridge.call('claim', { tabId: 7 }, 'a');
  for (const step of [{ action: 'click', args: { ref: 'a', expect: { change: { selector: '#x' } } } },
    { action: 'fill_many', args: { fields: [{ ref: 'a', text: 'x' }] } }]) {
    await assert.rejects(bridge.call('batch', { tabId: 7, steps: [step] }, 'a'), /ACTION_NOT_ALLOWED/);
  }
  await bridge.call('batch', { tabId: 7, steps: [{ action: 'assert', args: { text: 'ok' } }] }, 'a');
  await assert.rejects(bridge.call('batch', { tabId: 7, plan: true, steps: [{ action: 'key', args: { key: 'Tab' } }] }, 'a'), /ACTION_NOT_ALLOWED/);
  assert.deepEqual(sent.map(item => item.action), ['claim', 'batch']);
});

test('browser command metrics reach only the calling chat through the local report', async t => {
  const bridge = await fixture(t);
  const { ws } = await pair(bridge);
  ws.on('message', bytes => {
    const request = JSON.parse(bytes);
    if (request.type === 'command') ws.send(JSON.stringify({
      type: 'result', id: request.id, result: { tabs: [] },
      metrics: { browserMs: 5, inputQueueMs: 2, pageWaitMs: 1, tabSwitches: 0 },
    }));
  });
  assert.deepEqual(await bridge.call('tabs', {}, 'chat-a'), { tabs: [] });
  const report = await bridge.call('performance', {}, 'chat-a');
  assert.equal(report.browserMs, 5);
  assert.equal(report.inputQueueMs, 2);
  assert.equal(report.pageWaitMs, 1);
  assert.equal(report.tabSwitches, 0);
  assert.equal((await bridge.call('performance', {}, 'chat-b')).calls, 0);
  assert.equal((await bridge.call('performance', { reset: true }, 'chat-a')).calls, 0);
});

test('reports the occupied fixed port without switching ports', async t => {
  const blocker = createServer();
  await new Promise(resolve => blocker.listen(0, '127.0.0.1', resolve));
  const port = blocker.address().port;
  t.after(() => new Promise(resolve => blocker.close(resolve)));
  const bridge = new Bridge({ port });
  await assert.rejects(bridge.start(), new RegExp(`Port ${port} is fixed for this Harness`));
  assert.equal(bridge.port, port);
});

test('pair returns both the legacy numeric alias and an encoded port code', async t => {
  const bridge = await fixture(t);
  const pairing = bridge.pair();
  assert.match(pairing.code, /^\d{8}$/);
  assert.equal(pairing.code.length, 8);
  assert.equal(pairing.pairingCode.length, 8);
  assert.match(pairing.pairingCode, /^[0-9A-HJKMNP-TV-Z]{8}$/);
  assert.ok(/[A-Z]/.test(pairing.pairingCode));
  const decoded = decodePairingCode(pairing.pairingCode);
  assert.equal(decoded.port, bridge.port);
  assert.ok(Number.isSafeInteger(decoded.nonce));
  assert.equal(pairing.port, bridge.port);
  assert.equal(pairing.expiresInSeconds, 600);
});

test('encoded and legacy codes authenticate, and one success consumes both', async t => {
  const bridge = await fixture(t);
  const { pairingCode, code } = bridge.pair();
  const encoded = await socket(bridge, { type: 'pair', code: pairingCode });
  assert.equal(encoded.response.type, 'ready');
  assert.equal(bridge.status().connected, true);
  const closed = once(encoded.ws, 'close');
  encoded.ws.close();
  await closed;
  const legacy = await socket(bridge, { type: 'pair', code });
  assert.match(legacy.response.error, /AUTH_FAILED/);
});

test('a code encoded for another port is rejected', async t => {
  const bridge = await fixture(t);
  bridge.pair();
  const wrong = encodePairingCode(18793, 1);
  const result = await socket(bridge, { type: 'pair', code: wrong });
  assert.match(result.response.error, /AUTH_FAILED/);
  assert.equal(bridge.status().connected, false);
});

test('encoded and legacy forms share the five-attempt budget', async t => {
  const bridge = await fixture(t);
  const pairing = bridge.pair();
  const wrongEncoded = encodePairingCode(18793, 2);
  for (const code of [wrongEncoded, '00000000', wrongEncoded, '00000000', wrongEncoded]) {
    const result = await socket(bridge, { type: 'pair', code });
    assert.match(result.response.error, /AUTH_FAILED/);
  }
  const correct = await socket(bridge, { type: 'pair', code: pairing.pairingCode });
  assert.match(correct.response.error, /AUTH_FAILED/);
});

test('negotiated ready acknowledgement gates status and commands on this socket only', async t => {
  const bridge = await fixture(t);
  const flags = ['ready-ack', PARALLEL_TABS, 'future-feature'];
  const { ws, response } = await socket(bridge, { type: 'pair', code: bridge.pair().code, features: flags });
  assert.equal(bridge.status().connected, false);
  assert.deepEqual(response.features.sort(), [PARALLEL_TABS, 'ready-ack'].sort());
  let commands = 0;
  respond(ws, () => { commands++; return { tabs: [] }; });
  await assert.rejects(bridge.call('tabs', {}, 'chat'), /BROWSER_NOT_CONNECTED/);
  assert.equal(bridge.pending.size, 0);
  const old = bridge.peer;
  ws.send(JSON.stringify({ type: 'ready-ack' }));
  await until(() => bridge.status().connected);
  assert.deepEqual(await bridge.call('tabs', {}, 'chat'), { tabs: [] });
  assert.equal(commands, 1);
  ws.close();
  await until(() => !bridge.peer);
  const next = await socket(bridge, { type: 'auth', token: response.token, features: flags });
  old.emit('message', Buffer.from(JSON.stringify({ type: 'ready-ack' })), false);
  assert.equal(bridge.status().connected, false);
  next.ws.send(JSON.stringify({ type: 'ready-ack' }));
  await until(() => bridge.status().connected);
  bridge.claims.set(9, 'new-owner');
  old.emit('message', Buffer.from(JSON.stringify({ type: 'detached', tabId: 9 })), false);
  assert.equal(bridge.claims.get(9), 'new-owner');
  const { held } = hold(next.ws);
  const work = bridge.call('snapshot', { tabId: 9 }, 'new-owner');
  await until(() => held.length === 1);
  old.emit('message', Buffer.from(JSON.stringify({ type: 'result', id: held[0].id, error: 'TAB_NOT_LEASED', leaseReleased: true })), false);
  assert.equal(bridge.claims.get(9), 'new-owner');
  next.ws.send(JSON.stringify({ type: 'result', id: held[0].id, result: { ok: true } }));
  assert.equal((await work).ok, true);
});

test('negotiated ready timeout releases the peer reservation without dispatch', async t => {
  const bridge = await fixture(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { ws, response } = await socket(bridge, { type: 'pair', code: bridge.pair().code, features: ['ready-ack'] });
  const closed = once(ws, 'close', { signal: AbortSignal.timeout(2000) });
  t.mock.timers.tick(5000);
  t.mock.timers.reset();
  assert.equal((await closed)[0], 1008);
  await until(() => !bridge.peer);
  assert.equal(bridge.pending.size, 0);
  const next = await socket(bridge, { type: 'auth', token: response.token });
  assert.equal(next.response.type, 'ready');
  assert.equal(bridge.status().connected, true);
});

test('a non-ack message cannot complete the negotiated handshake; old peers need no ack', async t => {
  const bridge = await fixture(t);
  const { ws, response } = await socket(bridge, { type: 'pair', code: bridge.pair().code, features: ['ready-ack'] });
  const error = once(ws, 'message', { signal: AbortSignal.timeout(1500) });
  ws.send(JSON.stringify({ type: 'result', id: 'early', result: {} }));
  assert.match(JSON.parse((await error)[0]).error, /READY_ACK_REQUIRED/);
  await until(() => !bridge.peer);
  const legacy = await socket(bridge, { type: 'auth', token: response.token, features: [PARALLEL_TABS] });
  assert.equal(legacy.response.features, undefined);
  assert.equal(bridge.status().connected, true);
});

test('the configured harness name travels in the ready message and is cleaned', async t => {
  const bridge = await fixture(t, { name: ' Codex\u001b ' });
  const { ws, response } = await pair(bridge);
  assert.equal(response.name, 'Codex');
  ws.close();
  const unnamed = await fixture(t);
  const other = await pair(unnamed);
  assert.equal(other.response.name, undefined);
  other.ws.close();
});

test('binds loopback and rejects ordinary website origins and HTTP access', async t => {
  const bridge = await fixture(t);
  assert.equal(bridge.http.address().address, '127.0.0.1');
  const res = await fetch(`http://127.0.0.1:${bridge.port}/`, { signal: AbortSignal.timeout(2000) });
  assert.equal(res.status, 404);
  await assert.rejects(socket(bridge, { type: 'pair', code: bridge.pair().code }, 'https://example.com'), /403/);
});
test('requires authentication and consumes the pairing code once', async t => {
  const bridge = await fixture(t);
  const bad = await socket(bridge, { type: 'pair', code: '00000000' });
  assert.match(bad.response.error, /AUTH_FAILED/);
  const { ws, response } = await pair(bridge);
  assert.equal(response.type, 'ready');
  assert.equal(response.token.length, 64);
  assert.throws(() => bridge.pair(), /ALREADY_CONNECTED/);
  const denied = await socket(bridge, { type: 'auth', token: response.token });
  assert.match(denied.response.error, /ALREADY_CONNECTED/);
  assert.equal(bridge.status().connected, true);
  ws.close();
});
test('reports the connected extension version and clears old authentication errors', async t => {
  const bridge = await fixture(t);
  await socket(bridge, { type: 'pair', code: '00000000' });
  assert.match(bridge.status().lastError, /AUTH_FAILED/);
  await socket(bridge, { type: 'pair', code: bridge.pair().code, version: '0.1.1' });
  assert.equal(bridge.status().extensionVersion, '0.1.1');
  assert.equal(bridge.status().lastError, undefined);
});
test('limits incorrect codes and rejects expired pairing', async t => {
  const bridge = await fixture(t);
  const { code } = bridge.pair();
  bridge.pairing.expires = Date.now() - 1;
  assert.match((await socket(bridge, { type: 'pair', code })).response.error, /AUTH_FAILED/);
  bridge.pair();
  for (let i = 0; i < 5; i++) assert.match((await socket(bridge, { type: 'pair', code: '00000000' })).response.error, /AUTH_FAILED/);
  assert.match((await socket(bridge, { type: 'pair', code: bridge.pairing.code })).response.error, /AUTH_FAILED/);
});
test('persists exact extension identity and rejects a different extension', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-chrome-use-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const bridge = await fixture(t, { stateDir: directory });
  const { ws, response } = await pair(bridge);
  const saved = JSON.parse(await readFile(join(directory, 'pairing.json')));
  assert.equal(saved.token, response.token);
  const serverClosed = once(bridge.peer, 'close');
  ws.close();
  await Promise.all([once(ws, 'close'), serverClosed]);
  const denied = await socket(bridge, { type: 'auth', token: response.token }, `chrome-extension://${'b'.repeat(32)}`);
  assert.match(denied.response.error, /AUTH_FAILED/);
  const accepted = await socket(bridge, { type: 'auth', token: response.token });
  assert.equal(accepted.response.type, 'ready');
});
test('saved pairing reconnects after the Harness bridge is restarted without a new code', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-chrome-use-restart-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const first = await fixture(t, { stateDir: directory });
  const { ws, response } = await pair(first);
  const closed = once(ws, 'close');
  await first.stop();
  await closed;
  const restarted = await fixture(t, { stateDir: directory });
  assert.equal(restarted.pairing, undefined);
  const reconnected = await socket(restarted, { type: 'auth', token: response.token });
  assert.equal(reconnected.response.type, 'ready');
  assert.equal(restarted.status().connected, true);
  assert.equal(restarted.pairing, undefined);
});
test('claims are chat scoped, release does not permit another chat to act without claim', async t => {
  const bridge = await fixture(t, { claimWaitMs: 30 });
  const { ws } = await pair(bridge);
  respond(ws);
  await assert.rejects(bridge.call('snapshot', { tabId: 7 }, 'a'), /TAB_NOT_OWNED/);
  await bridge.call('claim', { tabId: 7 }, 'a');
  await assert.rejects(bridge.call('claim', { tabId: 7 }, 'b'), /TAB_IN_USE/);
  await assert.rejects(bridge.call('click', { tabId: 7 }, 'b'), /TAB_NOT_OWNED/);
  await bridge.call('snapshot', { tabId: 7 }, 'a');
  await bridge.call('release', { tabId: 7 }, 'a');
  await assert.rejects(bridge.call('snapshot', { tabId: 7 }, 'b'), /TAB_NOT_OWNED/);
});
test('release hands ownership to queued chats in FIFO order without a detach event', async t => {
  const bridge = await fixture(t, { claimWaitMs: 100 });
  const { ws } = await pair(bridge);
  respond(ws);
  await bridge.call('claim', { tabId: 7 }, 'a');
  const b = bridge.call('claim', { tabId: 7 }, 'b');
  const c = bridge.call('claim', { tabId: 7 }, 'c');
  const results = Promise.allSettled([b, c]);
  await bridge.call('release', { tabId: 7 }, 'a');
  await b;
  assert.equal(bridge.claims.get(7), 'b');
  await bridge.call('release', { tabId: 7 }, 'b');
  await c;
  assert.equal(bridge.claims.get(7), 'c');
  assert.equal(bridge.claimWaiters.size, 0);
  await results;
});

test('a confirmed lease loss on re-claim hands off in FIFO order, not on attach or busy errors alone', async t => {
  const bridge = await fixture(t, { claimWaitMs: 2000 });
  const { ws } = await pair(bridge);
  let intercept = false;
  const { held } = hold(ws, () => intercept);
  await bridge.call('claim', { tabId: 7 }, 'a');
  ws.send(JSON.stringify({ type: 'detached', tabId: 7, reason: 'target_closed', tabExists: true }));
  await until(() => bridge.lastDetach.has(7));
  intercept = true;
  const failClaim = async (error, extra = {}) => {
    const claim = bridge.call('claim', { tabId: 7 }, 'a');
    await until(() => held.length === 1);
    if (extra.leaseReleased) intercept = false;
    ws.send(JSON.stringify({ type: 'result', id: held.shift().id, error, ...extra }));
    await assert.rejects(claim, new RegExp(error));
  };
  await failClaim('ATTACH_FAILED');
  await failClaim('TAB_BUSY');
  const release = bridge.call('release', { tabId: 7 }, 'a');
  await until(() => held.length === 1);
  ws.send(JSON.stringify({ type: 'result', id: held.shift().id, error: 'TAB_NOT_ATTACHED' }));
  await assert.rejects(release, /TAB_NOT_ATTACHED/);
  assert.equal(bridge.claims.get(7), 'a');
  const b = bridge.call('claim', { tabId: 7 }, 'b');
  const c = bridge.call('claim', { tabId: 7 }, 'c');
  const claims = Promise.allSettled([b, c]);
  await failClaim('ATTACH_FAILED', { leaseReleased: true });
  assert.equal(bridge.claims.get(7), 'b');
  await b;
  await bridge.call('release', { tabId: 7 }, 'b');
  await c;
  assert.equal(bridge.claims.get(7), 'c');
  await claims;
});

test('TAB_NOT_LEASED clears only the affected claim and ignores canceled results', async t => {
  const bridge = await fixture(t);
  const { ws } = await pair(bridge);
  const { held } = hold(ws, command => command.action === 'snapshot');
  await bridge.call('claim', { tabId: 7 }, 'a');
  await bridge.call('claim', { tabId: 8 }, 'b');
  const abort = new AbortController();
  const canceled = bridge.call('snapshot', { tabId: 7 }, 'a', abort.signal);
  await until(() => held.length === 1);
  abort.abort();
  await assert.rejects(canceled, /CANCELED/);
  ws.send(JSON.stringify({ type: 'result', id: held.shift().id, error: 'TAB_NOT_LEASED', leaseReleased: true }));
  await until(() => !bridge.busyTabs.has(7));
  assert.equal(bridge.claims.get(7), 'a');
  const work = bridge.call('snapshot', { tabId: 7 }, 'a');
  await until(() => held.length === 1);
  ws.send(JSON.stringify({ type: 'result', id: held.shift().id, error: 'TAB_NOT_LEASED: claim the tab first' }));
  await assert.rejects(work, /TAB_NOT_LEASED/);
  assert.deepEqual(bridge.status().claimedTabs, [8]);
  await assert.rejects(bridge.call('snapshot', { tabId: 7 }, 'a'), /TAB_NOT_OWNED/);
});

test('canceled tab stays locked until extension cleanup acknowledges completion', async t => {
  const bridge = await fixture(t, { claimWaitMs: 300 });
  const { ws } = await pair(bridge);
  const { held } = hold(ws, command => command.action === 'snapshot');
  await bridge.call('claim', { tabId: 7 }, 'a');
  const abort = new AbortController();
  const work = bridge.call('snapshot', { tabId: 7 }, 'a', abort.signal);
  await until(() => held.length === 1);
  abort.abort();
  await assert.rejects(work, /CANCELED/);
  await assert.rejects(bridge.call('snapshot', { tabId: 7 }, 'a'), /TAB_BUSY/);
  ws.send(JSON.stringify({ type: 'detached', tabId: 7 }));
  await until(() => !bridge.claims.has(7));
  const next = bridge.call('claim', { tabId: 7 }, 'b');
  const result = Promise.allSettled([next]);
  assert.equal(bridge.claims.has(7), false);
  ws.send(JSON.stringify({ type: 'result', id: held[0].id, error: 'COMMAND_CANCELED' }));
  await next;
  assert.equal(bridge.claims.get(7), 'b');
  await result;
});

test('duplicate queued claims cannot reacquire a tab after their chat releases it', async t => {
  const bridge = await fixture(t);
  const { ws } = await pair(bridge);
  respond(ws);
  await bridge.call('claim', { tabId: 7 }, 'a');
  const b = bridge.call('claim', { tabId: 7 }, 'b');
  await assert.rejects(bridge.call('claim', { tabId: 7 }, 'b'), /TAB_CLAIM_PENDING/);
  const c = bridge.call('claim', { tabId: 7 }, 'c');
  await bridge.call('release', { tabId: 7 }, 'a');
  await b;
  await bridge.call('release', { tabId: 7 }, 'b');
  await c;
  assert.equal(bridge.claims.get(7), 'c');
  assert.equal(bridge.claimWaiters.size, 0);
});

test('canceling a queued claim removes it without blocking the next waiter', async t => {
  const bridge = await fixture(t);
  const { ws } = await pair(bridge);
  respond(ws);
  await bridge.call('claim', { tabId: 7 }, 'a');
  const abort = new AbortController();
  const canceled = bridge.call('claim', { tabId: 7 }, 'b', abort.signal);
  const next = bridge.call('claim', { tabId: 7 }, 'c');
  abort.abort();
  await assert.rejects(canceled, /CANCELED/);
  await bridge.call('release', { tabId: 7 }, 'a');
  await next;
  assert.equal(bridge.claims.get(7), 'c');
  assert.equal(bridge.claimWaiters.size, 0);
});

test('claim timeout and shutdown remove queued waiters', async t => {
  const bridge = await fixture(t, { claimWaitMs: 20 });
  const { ws } = await pair(bridge);
  respond(ws);
  await bridge.call('claim', { tabId: 7 }, 'a');
  await assert.rejects(bridge.call('claim', { tabId: 7 }, 'b'), /TAB_IN_USE/);
  assert.equal(bridge.claimWaiters.size, 0);
  const queued = bridge.call('claim', { tabId: 7 }, 'c');
  const rejected = assert.rejects(queued, /BRIDGE_STOPPED/);
  await bridge.stop();
  await rejected;
  assert.equal(bridge.claimWaiters.size, 0);
});

test('missing cancellation acknowledgment disconnects rather than unlocking unsafe work', async t => {
  const bridge = await fixture(t);
  const { ws } = await pair(bridge);
  hold(ws);
  const abort = new AbortController();
  const received = once(ws, 'message');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const work = bridge.call('tabs', {}, 'a', abort.signal);
  await received;
  abort.abort();
  await assert.rejects(work, /CANCELED/);
  // The tab stays locked while extension cleanup is unknown.
  assert.equal(bridge.pending.size, 1);
  const closed = once(ws, 'close');
  t.mock.timers.tick(8000);
  t.mock.timers.reset();
  await closed;
  assert.match(bridge.lastError, /BROWSER_CLEANUP_TIMEOUT/);
  // The close event can reach the client before the server clears its map.
  await until(() => bridge.pending.size === 0);
});

test('late successful open after cancellation disconnects to clean its unowned attachment', async t => {
  const bridge = await fixture(t);
  const { ws } = await pair(bridge);
  const { held } = hold(ws);
  const abort = new AbortController();
  const work = bridge.call('open', { url: 'https://example.com', group: 'test' }, 'a', abort.signal);
  await until(() => held.length === 1);
  abort.abort();
  await assert.rejects(work, /CANCELED/);
  const closed = once(ws, 'close', { signal: AbortSignal.timeout(500) });
  ws.send(JSON.stringify({ type: 'result', id: held[0].id, result: { tabId: 99 } }));
  await closed;
  assert.match(bridge.lastError, /CANCELED_OPEN/);
  await until(() => bridge.pending.size === 0);
});

test('a successful open result wins cancellation before its caller resumes', async t => {
  const bridge = await fixture(t);
  const { ws } = await pair(bridge);
  respond(ws);
  const abort = new AbortController();
  // The bridge listener resolves first; this listener aborts before promise continuations.
  bridge.peer.on('message', () => abort.abort());
  const result = await bridge.call('open', { url: 'https://example.com', group: 'test' }, 'a', abort.signal);
  assert.equal(result.tabId, 7);
  assert.equal(bridge.claims.get(7), 'a');
});

test('a failed close does not tell queued chats that the tab definitely closed', async t => {
  const bridge = await fixture(t);
  const { ws } = await pair(bridge);
  const { held } = hold(ws, message => message.action === 'close');
  await bridge.call('claim', { tabId: 7 }, 'a');
  const queued = assert.rejects(bridge.call('claim', { tabId: 7 }, 'b'), /CLOSE_OUTCOME_UNKNOWN/);
  const close = assert.rejects(bridge.call('close', { tabId: 7 }, 'a'), /reply lost/);
  await until(() => held.length === 1);
  ws.send(JSON.stringify({ type: 'result', id: held[0].id, error: 'reply lost' }));
  await Promise.all([queued, close]);
});

test('closing a tab drops its claim', async t => {
  const bridge = await fixture(t);
  const { ws } = await pair(bridge);
  respond(ws);
  await bridge.call('claim', { tabId: 7 }, 'a');
  assert.equal(bridge.claims.has(7), true);
  await bridge.call('close', { tabId: 7 }, 'a');
  assert.equal(bridge.claims.has(7), false);
});
test('tabs coalesces two synchronous reads from one chat only within that batch', async t => {
  const bridge = await fixture(t);
  const { ws } = await pair(bridge);
  let reads = 0;
  respond(ws, () => ({ tabs: [{ id: ++reads }] }));
  const results = await Promise.all([bridge.call('tabs', {}, 'a'), bridge.call('tabs', {}, 'a')]);
  assert.equal(reads, 1);
  assert.deepEqual(results, [{ tabs: [{ id: 1 }] }, { tabs: [{ id: 1 }] }]);
  results[0].tabs[0].id = 8;
  assert.equal(results[1].tabs[0].id, 1);
  assert.deepEqual(await bridge.call('tabs', {}, 'a'), { tabs: [{ id: 2 }] });
});

test('tabs lets one chat cancel its first read without canceling the shared command', async t => {
  const bridge = await fixture(t);
  const { ws } = await pair(bridge);
  const { held, sent } = hold(ws);
  const controller = new AbortController();
  const first = bridge.call('tabs', {}, 'a', controller.signal);
  const second = bridge.call('tabs', {}, 'a');
  await until(() => held.length > 0);
  controller.abort();
  for (const { id } of held) ws.send(JSON.stringify({ type: 'result', id, result: { tabs: [] } }));
  await assert.rejects(first, /CANCELED|AbortError/);
  assert.deepEqual(await second, { tabs: [] });
  assert.deepEqual(sent.map(message => message.type), ['command']);
});

test('tabs cancels the wire command only when its last reader leaves', async t => {
  const bridge = await fixture(t);
  const { ws } = await pair(bridge);
  const { held, sent } = hold(ws);
  const readers = [new AbortController(), new AbortController()];
  const canceled = readers.map(reader => assert.rejects(bridge.call('tabs', {}, 'a', reader.signal), /CANCELED/));
  await until(() => held.length === 1);
  for (const reader of readers) reader.abort();
  await Promise.all(canceled);
  await until(() => sent.length === 2);
  assert.deepEqual(sent[1], { type: 'cancel', id: held[0].id });
  assert.equal(bridge.pending.size, 1);
  ws.send(JSON.stringify({ type: 'result', id: held[0].id, error: 'COMMAND_CANCELED' }));
  await until(() => !bridge.pending.size);
});

test('tabs canceled before flush sends nothing and refuses to migrate to another peer', async t => {
  const bridge = await fixture(t);
  const { ws } = await pair(bridge);
  const { sent } = hold(ws, () => false);
  const cancel = new AbortController();
  const canceled = bridge.call('tabs', {}, 'a', cancel.signal);
  cancel.abort();
  await assert.rejects(canceled, /CANCELED/);
  const peer = bridge.peer;
  const stale = bridge.call('tabs', {}, 'a');
  bridge.peer = undefined;
  try { await assert.rejects(stale, /BROWSER_DISCONNECTED/); }
  finally { bridge.peer = peer; }
  await bridge.call('tabs', {}, 'a');
  assert.equal(sent.length, 1);
});

test('tabs rejects every reader on a copy failure without wedging the next batch', async t => {
  const bridge = await fixture(t);
  const { ws } = await pair(bridge);
  respond(ws, () => ({ tabs: [] }));
  const clone = t.mock.method(globalThis, 'structuredClone', () => { throw new RangeError('too deep'); });
  const results = await Promise.allSettled([bridge.call('tabs', {}, 'a'), bridge.call('tabs', {}, 'a')]);
  clone.mock.restore();
  for (const result of results) assert.match(result.reason.message, /INVALID_BROWSER_RESPONSE/);
  assert.equal(bridge.pending.size, 0);
  assert.deepEqual(await bridge.call('tabs', {}, 'a'), { tabs: [] });
});

test('tabs caps shared readers and accounts for one physical measurement', async t => {
  const bridge = await fixture(t);
  const { ws } = await pair(bridge);
  let sends = 0;
  ws.on('message', bytes => {
    const request = JSON.parse(bytes);
    sends++;
    ws.send(JSON.stringify({ type: 'result', id: request.id, result: { tabs: [] }, metrics: { browserMs: 7 } }));
  });
  const batch = Array.from({ length: 16 }, () => bridge.call('tabs', {}, 'a'));
  await assert.rejects(bridge.call('tabs', {}, 'a'), /BROWSER_BUSY/);
  await Promise.all(batch);
  const report = await bridge.call('performance', {}, 'a');
  assert.equal(sends, 1);
  assert.equal(report.calls, 17);
  assert.equal(report.failures, 1);
  assert.equal(report.browserMs, 7);
  assert.equal(report.measuredCalls, 1);
});

test('saturated transport refuses a write before sending and resumes after drain', async t => {
  const bridge = await fixture(t);
  const { ws } = await pair(bridge);
  const { held, sent } = hold(ws, request => request.action === 'tabs');
  const reads = Array.from({ length: 64 }, (_, i) => bridge.call('tabs', {}, `chat-${i}`));
  await assert.rejects(bridge.call('open', { url: 'https://example.com/', group: 'test' }, 'a'), /BROWSER_BUSY/);
  await until(() => held.length === 64);
  for (const { id } of held) ws.send(JSON.stringify({ type: 'result', id, result: { tabs: [] } }));
  await Promise.all(reads);
  assert.equal(sent.length, 64);
  await bridge.call('claim', { tabId: 7 }, 'a');
  assert.equal(bridge.claims.get(7), 'a');
});

test('claim queue is bounded and cancellation frees capacity', async t => {
  const bridge = await fixture(t);
  const { ws } = await pair(bridge);
  respond(ws);
  await bridge.call('claim', { tabId: 7 }, 'owner');
  const queue = i => {
    const cancel = new AbortController();
    const done = assert.rejects(bridge.call('claim', { tabId: 7 }, `wait-${i}`, cancel.signal), /CANCELED/);
    return { cancel, done };
  };
  const waiting = Array.from({ length: 16 }, (_, i) => queue(i));
  await assert.rejects(bridge.call('claim', { tabId: 7 }, 'extra'), /BROWSER_BUSY/);
  waiting[0].cancel.abort();
  waiting.push(queue(16));
  assert.equal(bridge.claimWaiters.get(7).length, 16);
  for (const reader of waiting) reader.cancel.abort();
  await Promise.all(waiting.map(reader => reader.done));
  assert.equal(bridge.claimWaiters.size, 0);
});

test('tabs keeps synchronous reads from different chats separate', async t => {
  const bridge = await fixture(t);
  const { ws } = await pair(bridge);
  let reads = 0;
  respond(ws, () => ({ tabs: [{ id: ++reads }] }));
  const [a, b] = await Promise.all([bridge.call('tabs', {}, 'a'), bridge.call('tabs', {}, 'b')]);
  assert.equal(reads, 2);
  assert.notDeepEqual(a, b);
});

test('tabs preserves read order across an intervening open', async t => {
  const bridge = await fixture(t);
  const { ws } = await pair(bridge);
  const actions = [];
  respond(ws, ({ action }) => {
    actions.push(action);
    if (action === 'open') return { tabId: 7 };
    return { tabs: actions.includes('open') ? [{ id: 7 }] : [] };
  });
  const [before, , after] = await Promise.all([
    bridge.call('tabs', {}, 'a'),
    bridge.call('open', { url: 'http://127.0.0.1/', group: 'test' }, 'a'),
    bridge.call('tabs', {}, 'a'),
  ]);
  assert.deepEqual(actions, ['tabs', 'open', 'tabs']);
  assert.deepEqual(before, { tabs: [] });
  assert.deepEqual(after, { tabs: [{ id: 7 }] });
});

test('runs commands on different tabs together and keeps each tab exclusive', async t => {
  const bridge = await fixture(t);
  const { ws } = await pair(bridge);
  const { held, sent } = hold(ws, command => command.action === 'snapshot');
  await bridge.call('claim', { tabId: 7 }, 'a');
  await bridge.call('claim', { tabId: 8 }, 'b');
  const first = bridge.call('snapshot', { tabId: 7 }, 'a');
  const second = bridge.call('snapshot', { tabId: 8 }, 'b');
  await until(() => held.length === 2);
  assert.deepEqual(held.map(command => command.args.tabId).sort(), [7, 8]);
  await assert.rejects(bridge.call('snapshot', { tabId: 7 }, 'a'), /TAB_BUSY/);
  assert.equal(sent.filter(message => message.type === 'command' && message.action === 'snapshot').length, 2);
  for (const command of held) ws.send(JSON.stringify({ type: 'result', id: command.id, result: { tabId: command.args.tabId } }));
  assert.deepEqual(await Promise.all([first, second]), [{ tabId: 7 }, { tabId: 8 }]);
});
test('an extension without the parallel capability keeps one command at a time', async t => {
  const bridge = await fixture(t, { deadlineMs: 100 });
  const { ws } = await socket(bridge, { type: 'pair', code: bridge.pair().code });
  const { held } = hold(ws);
  const first = bridge.call('snapshot', {}, 'a');
  await until(() => held.length === 1);
  await assert.rejects(bridge.call('snapshot', {}, 'b'), /BROWSER_BUSY/);
  const closed = once(ws, 'close');
  await assert.rejects(first, /BROWSER_TIMEOUT: the connection was closed/);
  await closed;
  assert.equal(bridge.status().connected, false);
});
test('a timeout stops only that command and leaves the connection usable', async t => {
  const bridge = await fixture(t, { deadlineMs: 100 });
  const { ws } = await pair(bridge);
  const { held, sent } = hold(ws, command => command.action === 'snapshot' && command.args.tabId === 7);
  await bridge.call('claim', { tabId: 7 }, 'a');
  await bridge.call('claim', { tabId: 8 }, 'b');
  const slow = bridge.call('snapshot', { tabId: 7 }, 'a');
  const fast = bridge.call('snapshot', { tabId: 8 }, 'b');
  assert.deepEqual(await fast, { tabId: 8 });
  await assert.rejects(slow, /BROWSER_TIMEOUT/);
  await until(() => sent.some(message => message.type === 'cancel' && message.id === held[0].id));
  assert.equal(bridge.status().connected, true);
  // The claim stays until the extension confirms that the tab was detached.
  assert.equal(bridge.claims.get(7), 'a');
  ws.send(JSON.stringify({ type: 'detached', tabId: 7 }));
  await until(() => !bridge.claims.has(7));
  ws.removeAllListeners('message');
  respond(ws);
  assert.deepEqual(await bridge.call('snapshot', { tabId: 8 }, 'b'), { tabId: 8, ok: true });
});
test('canceling one command does not disconnect another session', async t => {
  const bridge = await fixture(t);
  const { ws } = await pair(bridge);
  const { held, sent } = hold(ws, command => command.action === 'snapshot');
  await bridge.call('claim', { tabId: 7 }, 'a');
  await bridge.call('claim', { tabId: 8 }, 'b');
  const controller = new AbortController();
  const canceled = bridge.call('snapshot', { tabId: 7 }, 'a', controller.signal);
  const other = bridge.call('snapshot', { tabId: 8 }, 'b');
  await until(() => held.length === 2);
  controller.abort();
  await assert.rejects(canceled, /CANCELED/);
  await until(() => sent.some(message => message.type === 'cancel'));
  assert.equal(sent.find(message => message.type === 'cancel').id, held.find(command => command.args.tabId === 7).id);
  ws.send(JSON.stringify({ type: 'result', id: held.find(command => command.args.tabId === 8).id, result: { tabId: 8 } }));
  assert.deepEqual(await other, { tabId: 8 });
  assert.equal(bridge.status().connected, true);
});
test('shutdown rejects pending work and releases ownership', async t => {
  const bridge = await fixture(t);
  await pair(bridge);
  const pending = bridge.call('tabs', {}, 'a');
  const rejected = assert.rejects(pending, /BRIDGE_STOPPED/);
  await bridge.stop();
  await rejected;
});
test('disconnect rejects in-flight work, detached event removes ownership', async t => {
  const bridge = await fixture(t);
  const { ws } = await pair(bridge);
  respond(ws);
  await bridge.call('claim', { tabId: 7 }, 'a');
  ws.send(JSON.stringify({ type: 'detached', tabId: 7 }));
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(bridge.claims.size, 0);
  ws.removeAllListeners('message');
  const pending = bridge.call('tabs', {}, 'a');
  ws.close();
  await assert.rejects(pending, /BROWSER_DISCONNECTED/);
});

test('a Chrome detach explains a later claim requirement with its reason', async t => {
  const bridge = await fixture(t);
  const { ws } = await pair(bridge);
  respond(ws);
  await bridge.call('claim', { tabId: 7 }, 'a');
  ws.send(JSON.stringify({ type: 'detached', tabId: 7, reason: 'replaced_with_devtools' }));
  await until(() => bridge.claims.size === 0);
  await assert.rejects(
    bridge.call('snapshot', { tabId: 7 }, 'a'),
    /TAB_NOT_OWNED: claim the tab first \(Chrome detached this tab \d+s ago: DevTools opened on this tab and took the debugger session\)/,
  );
});

test('a detach of a still-open tab keeps ownership for the same chat', async t => {
  const bridge = await fixture(t, { claimWaitMs: 30 });
  const { ws } = await pair(bridge);
  respond(ws);
  await bridge.call('claim', { tabId: 7 }, 'a');
  ws.send(JSON.stringify({ type: 'detached', tabId: 7, reason: 'target_closed', tabExists: true }));
  await until(() => bridge.lastDetach.has(7));
  assert.equal(bridge.claims.get(7), 'a');
  await assert.rejects(bridge.call('claim', { tabId: 7 }, 'b'), /TAB_IN_USE/);
});

test('a closed tab reports who closed it', async t => {
  const bridge = await fixture(t);
  const { ws } = await pair(bridge);
  respond(ws);
  await bridge.call('claim', { tabId: 7 }, 'a');
  ws.send(JSON.stringify({ type: 'detached', tabId: 7, reason: 'target_closed', tabExists: false, closeSource: 'idle' }));
  await until(() => bridge.claims.size === 0);
  await assert.rejects(
    bridge.call('snapshot', { tabId: 7 }, 'a'),
    /Chrome detached this tab \d+s ago: the tab was closed by idle/,
  );
});

test('a fresh claim clears the remembered detach reason', async t => {
  const bridge = await fixture(t);
  const { ws } = await pair(bridge);
  respond(ws);
  await bridge.call('claim', { tabId: 7 }, 'a');
  ws.send(JSON.stringify({ type: 'detached', tabId: 7, reason: 'target_closed' }));
  await until(() => bridge.claims.size === 0);
  await bridge.call('claim', { tabId: 7 }, 'a');
  await bridge.call('release', { tabId: 7 }, 'a');
  await assert.rejects(bridge.call('snapshot', { tabId: 7 }, 'a'), error => /TAB_NOT_OWNED: claim the tab first$/.test(error.message));
});

test('two bridges with separate state dirs keep independent pairing identities', async t => {
  const roots = await Promise.all([
    mkdtemp(join(tmpdir(), 'dsh-chrome-use-bridge-a-')),
    mkdtemp(join(tmpdir(), 'dsh-chrome-use-bridge-b-')),
  ]);
  t.after(() => Promise.all(roots.map(root => rm(root, { recursive: true, force: true }))));
  const first = new Bridge({ port: 0, stateDir: roots[0] });
  const second = new Bridge({ port: 0, stateDir: roots[1] });
  await Promise.all([first.start(), second.start()]);
  t.after(() => Promise.all([first.stop(), second.stop()]));
  const pairedFirst = await pair(first);
  const pairedSecond = await pair(second);
  const firstToken = pairedFirst.response.token;
  const secondToken = pairedSecond.response.token;
  assert.notEqual(firstToken, secondToken);
  assert.equal(JSON.parse(await readFile(join(roots[0], 'pairing.json'))).token, firstToken);
  assert.equal(JSON.parse(await readFile(join(roots[1], 'pairing.json'))).token, secondToken);
  const wrongOnSecond = await socket(second, { type: 'auth', token: firstToken });
  assert.match(wrongOnSecond.response.error, /AUTH_FAILED/);
  const wrongOnFirst = await socket(first, { type: 'auth', token: secondToken });
  assert.match(wrongOnFirst.response.error, /AUTH_FAILED/);
});

test('an inbox push shows the unread hint in status and on the next tool result', async t => {
  const bridge = await fixture(t);
  const { ws } = await pair(bridge);
  respond(ws, request => request.action === 'messages'
    ? { messages: [{ id: 3, at: Date.now(), from: '18791', to: 'all', text: 'hi' }], cursor: 3, unread: 0 }
    : { tabs: [] });
  ws.send(JSON.stringify({ type: 'inbox', unread: 2, senders: ['18791', '18793'] }));
  await until(() => bridge.status().messages?.unread === 2);
  assert.deepEqual(bridge.status().messages, { unread: 2, senders: ['18791', '18793'] });

  const tabs = await bridge.call('tabs', {}, 'owner-a');
  assert.deepEqual(tabs.tabs, []);
  assert.deepEqual(tabs.messages, { unread: 2, senders: ['18791', '18793'] });

  const read = await bridge.call('messages', {}, 'owner-a');
  assert.deepEqual(read.messages.map(message => message.id), [3]);
  assert.equal(bridge.status().messages, undefined);
  const after = await bridge.call('tabs', {}, 'owner-a');
  assert.equal(after.messages, undefined);
});

test('a read that still leaves unread messages keeps a smaller hint', async t => {
  const bridge = await fixture(t);
  const { ws } = await pair(bridge);
  respond(ws, () => ({ messages: [], cursor: 5, unread: 1 }));
  ws.send(JSON.stringify({ type: 'inbox', unread: 3, senders: ['18791'] }));
  await until(() => bridge.status().messages?.unread === 3);
  const read = await bridge.call('messages', {}, 'owner-a');
  assert.equal(read.unread, 1);
  assert.deepEqual(bridge.status().messages, { unread: 1, senders: ['18791'] });
});

test('malformed inbox pushes are ignored and the hint clears when the extension disconnects', async t => {
  const bridge = await fixture(t);
  const { ws } = await pair(bridge);
  ws.send(JSON.stringify({ type: 'inbox', unread: 0, senders: ['18791'] }));
  ws.send(JSON.stringify({ type: 'inbox', unread: 2, senders: ['not-a-port'] }));
  ws.send(JSON.stringify({ type: 'inbox', unread: 51, senders: ['18791'] }));
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(bridge.status().connected, true);
  assert.equal(bridge.status().messages, undefined);

  ws.send(JSON.stringify({ type: 'inbox', unread: 1, senders: ['18791'] }));
  await until(() => bridge.status().messages?.unread === 1);
  const closed = once(ws, 'close');
  ws.close();
  await closed;
  await until(() => bridge.status().messages === undefined);
  assert.equal(bridge.status().connected, false);
});

test('only an extension advertising handoff-wait gets a handoff deadline from timeoutSec', async t => {
  const bridge = await fixture(t, { deadlineMs: 120 });
  const { ws } = await socket(bridge, { type: 'pair', code: bridge.pair().code, features: [PARALLEL_TABS, HANDOFF_WAIT] });
  const { held, sent } = hold(ws, command => command.action === 'handoff');
  await bridge.call('claim', { tabId: 7 }, 'a');
  const waiting = bridge.call('handoff', { tabId: 7, reason: 'scan the QR code', timeoutSec: 10 }, 'a');
  await until(() => held.length === 1);
  assert.ok(held[0].deadline - Date.now() > 9000, 'handoff deadline follows timeoutSec, not the generic bound');
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(sent.filter(message => message.type === 'cancel').length, 0, 'the handoff is not cut off at the generic deadline');
  ws.send(JSON.stringify({ type: 'result', id: held[0].id, result: { tabId: 7, done: true } }));
  assert.deepEqual(await waiting, { tabId: 7, done: true });
});

test('an old extension that cannot honour a handoff deadline keeps the generic timeout', async t => {
  const bridge = await fixture(t, { deadlineMs: 100 });
  const { ws } = await pair(bridge);
  const { held } = hold(ws, command => command.action === 'handoff');
  await bridge.call('claim', { tabId: 7 }, 'a');
  const waiting = bridge.call('handoff', { tabId: 7, reason: 'scan the QR code', timeoutSec: 10 }, 'a');
  await until(() => held.length === 1);
  assert.ok(held[0].deadline - Date.now() <= 200);
  await assert.rejects(waiting, /BROWSER_TIMEOUT/);
});

test('workbench requires a current extension and an owned tab before dispatch', async t => {
  for (const supported of [false, true]) {
    const bridge = await fixture(t);
    const features = [PARALLEL_TABS, ...(supported ? [WORKBENCH] : [])];
    const { ws } = await socket(bridge, { type: 'pair', code: bridge.pair().code, features });
    const { sent } = hold(ws, () => false);
    await bridge.call('claim', { tabId: 7 }, 'a');
    for (const action of ['workflow_page', 'table_page']) {
      await assert.rejects(bridge.call(action, { tabId: 7 }, 'b'), /TAB_NOT_OWNED/);
      const call = bridge.call(action, { tabId: 7 }, 'a');
      if (supported) await call;
      else await assert.rejects(call, /upgrade the extension for workbench commands; nothing sent/);
    }
    assert.deepEqual(sent.map(item => item.action), supported ? ['claim', 'workflow_page', 'table_page'] : ['claim']);
  }
});

test('Feishu actions are refused before dispatch to an old extension', async t => {
  for (const supported of [false, true]) {
    const bridge = await fixture(t);
    const features = [PARALLEL_TABS, ...(supported ? [FEISHU_DOCS] : [])];
    const { ws } = await socket(bridge, { type: 'pair', code: bridge.pair().code, features });
    const { sent } = hold(ws, () => false);
    await bridge.call('claim', { tabId: 7 }, 'a');
    for (const [action, args] of [['feishu_read', { op: 'inspect' }], ['feishu_export', { op: 'markdown' }]]) {
      const call = bridge.call(action, { tabId: 7, ...args }, 'a');
      if (supported) await call;
      else await assert.rejects(call, /ACTION_NOT_ALLOWED: upgrade the extension for Feishu document access; no request sent/);
    }
    await assert.rejects(bridge.call('feishu_edit', { tabId: 7, op: 'append', markdown: 'private' }, 'a'), /upgrade the extension for Feishu edits/);
    await assert.rejects(bridge.call('feishu_workflow', { tabId: 7, op: 'inspect' }, 'a'), /upgrade the extension for Feishu workflows/);
    await assert.rejects(bridge.call('wait', { tabId: 7, readySelector: 'input' }, 'a'), /upgrade the extension for interaction modes/);
    await assert.rejects(bridge.call('batch', { tabId: 7, steps: [{ action: 'fill', args: { mode: 'background' } }] }, 'a'), /ACTION_NOT_ALLOWED/);
    assert.deepEqual(sent.map(item => item.action), supported ? ['claim', 'feishu_read', 'feishu_export'] : ['claim']);
  }
});

test('Feishu editing requires the claimed chat even with edit support', async t => {
  const bridge = await fixture(t);
  const { ws } = await socket(bridge, { type: 'pair', code: bridge.pair().code, features: [PARALLEL_TABS, FEISHU_EDIT] });
  const { sent } = hold(ws, () => false);
  await bridge.call('claim', { tabId: 7 }, 'a');
  const args = { tabId: 7, op: 'append', markdown: 'first' };
  await assert.rejects(bridge.call('feishu_edit', args, 'b'), /TAB_NOT_OWNED/);
  await bridge.call('feishu_edit', args, 'a');
  assert.deepEqual(sent.map(item => item.action), ['claim', 'feishu_edit']);
});
