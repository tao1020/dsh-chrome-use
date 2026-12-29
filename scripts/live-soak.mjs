// Only run inside integration.mjs's disposable browser profile and local fixture.
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { Bridge } from '../src/bridge.js';

export async function runLiveSoak({ readyTab, workerEval, pageUrl, expectedId, debugPort, readJson, connect, rounds }) {
  assert.ok(Number.isSafeInteger(rounds) && rounds >= 100 && rounds <= 10000, 'Expected 100..10000 live rounds');
  assert.equal(new URL(pageUrl).hostname, '127.0.0.1');
  const bridge = new Bridge({ port: 0 });
  const created = [];
  const open = async url => {
    const id = await readyTab(url, false);
    assert.ok(Number.isSafeInteger(id) && !created.includes(id));
    created.push(id);
    return id;
  };
  let popup;
  const message = async payload => {
    const reply = await popup.send('Runtime.evaluate', {
      expression: `chrome.runtime.sendMessage(${JSON.stringify(payload)}).then(reply => reply?.ok === true)`,
      awaitPromise: true, returnByValue: true,
    });
    assert.equal(reply.result?.value, true, `live bridge ${payload.action} failed`);
  };
  await bridge.start();
  try {
    const url = `chrome-extension://${expectedId}/popup.html`;
    await open(url);
    const targets = await readJson(`http://127.0.0.1:${debugPort}/json/list`);
    const target = targets.find(item => item.type === 'page' && item.url === url);
    assert.ok(target, 'missing isolated popup');
    popup = await connect(target.webSocketDebuggerUrl);
    await message({ action: 'connect', port: bridge.port, code: bridge.pair().pairingCode });
    assert.ok(bridge.status().features.includes('rust-wasm-v1'), 'MV3 worker did not load the bundled Rust module');
    if (process.env.DSH_CHROME_USE_REQUIRE_RUST === '1') assert.equal(bridge.status().hostCore, 'rust-napi-v1');
    const tabs = [await open(`${pageUrl}?live=0`), await open(`${pageUrl}?live=1`)];
    const call = (index, action, args = {}) => bridge.call(action, { tabId: tabs[index], ...args }, `live-${index}`);
    const both = fn => Promise.all([fn(0), fn(1)]);
    await both(i => call(i, 'claim'));
    await assert.rejects(bridge.call('snapshot', { tabId: tabs[0] }, 'live-1'), /TAB_NOT_OWNED/);
    await both(i => call(i, 'evaluate', { expression: `(() => {
      const button = document.createElement('button');
      button.textContent = document.title = 'live-marker-${i}';
      document.body.replaceChildren(button);
      return true;
    })()` }));
    const read = i => call(i, 'snapshot', { includeFrames: false });
    await Promise.all([read(0), assert.rejects(read(0), /TAB_BUSY/)]);
    const samples = [];
    const warmup = 10;
    for (let n = -warmup; n < rounds; n++) {
      const start = performance.now();
      const rows = await both(read);
      const elapsed = performance.now() - start;
      const refs = rows.map(({ elements }, i) => {
        const buttons = elements.filter(e => e.role === 'button');
        assert.deepEqual(buttons.map(e => e.name), [`live-marker-${i}`]);
        assert.ok(buttons[0].ref);
        return buttons[0].ref;
      });
      assert.notEqual(refs[0], refs[1]);
      assert.equal(bridge.pending.size + bridge.busyTabs.size, 0);
      if (n >= 0) samples.push(elapsed);
    }
    // Hold the result on the receive side. Observe the effect independently
    // through chrome.tabs, never by retrying the uncertain write.
    const peer = bridge.peer;
    peer.pause();
    const lost = call(0, 'evaluate', { expression:
      `document.title = 'written-' + (window.liveCount = (window.liveCount ?? 0) + 1)` })
      .then(() => 'unexpected success', error => String(error.message));
    const title = () => workerEval(`chrome.tabs.get(${tabs[0]}).then(tab => tab.title)`);
    const deadline = Date.now() + 3000;
    while (await title() !== 'written-1') {
      assert.ok(Date.now() < deadline, 'missing write before disconnect');
      await delay(20);
    }
    assert.equal(bridge.pending.size, 1);
    const disconnected = performance.now();
    peer.terminate();
    assert.match(await lost, /BROWSER_DISCONNECTED.*unknown/);
    while (bridge.peer === peer || !bridge.status().connected) {
      assert.ok(performance.now() - disconnected < 6000, 'live reauthentication timed out');
      await delay(20);
    }
    const recoveryMs = Math.round(performance.now() - disconnected);
    assert.equal(bridge.claims.size, 0);
    await assert.rejects(read(0), /TAB_NOT_OWNED/);
    await both(i => call(i, 'claim'));
    await call(0, 'assert', { predicate: 'window.liveCount === 1' });
    assert.equal(await title(), 'written-1');
    await both(i => call(i, 'release'));
    assert.equal(bridge.claims.size + bridge.pending.size + bridge.busyTabs.size, 0);
    samples.sort((a, b) => a - b);
    const ms = [0.5, 0.95, 0.99].map(q => Number(samples[Math.ceil(q * samples.length) - 1].toFixed(3)));
    console.log('live bridge: two concurrent snapshots', JSON.stringify({ rounds, warmup, p50p95p99Ms: ms, recoveryMs, writes: 1 }));
  } finally {
    try {
      if (popup) await message({ action: 'forget', port: bridge.port });
    } finally {
      popup?.close();
      await bridge.stop();
      if (created.length) await workerEval(`chrome.tabs.remove(${JSON.stringify(created)})`);
    }
  }
}
