#!/usr/bin/env node
import { previewInfo } from '../src/preview-info.js';
import { checkWorkbench } from './check-workbench.mjs';
// Exercises the whole action chain claim -> fill -> click -> wait -> assert
// against a real headless Chrome, the real unpacked extension and the fixture
// server, with no network access.
//
// Which layer this test covers, and why:
// The extension's live controller is a module-scope instance inside the
// background service worker (extension/background.js), so it is not a global
// and Runtime.evaluate in the worker cannot reference it. The worker also may
// not import() its own module (the HTML spec forbids import() on
// ServiceWorkerGlobalScope), so the test loads extension/controller.js from one
// of the extension's own pages instead: offscreen.html, which only registers a
// clipboard listener and is therefore side-effect free. There it drives a
// second BrowserController with that page's chrome object. Every step below
// therefore runs the extension's own code: attach, activation when needed,
// focus + select, Input.insertText, Input.dispatchMouseEvent, chrome_wait and
// chrome_assert. Page state is read through that same controller's debugger
// session, so no second debugger client touches the tab under test.
//
// It does not speak the bridge's native-messaging protocol, so the transport,
// lease table and pairing code are out of scope; scripts/smoke-extension.mjs
// covers "the worker starts", and test/*.test.js covers the bridge logic.
//
// Why this catches the rich-text regression: test/fixtures/editors.html keeps a
// framework model and restores it for any input whose isTrusted is false, the
// way ProseMirror, Lexical and React-controlled inputs ignore a programmatic
// value write. A fill built from element.value / textContent plus a synthetic
// event is reverted; chrome_fill's real Input.insertText is not.
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { start as startFixture, log as logFixture, FIXTURE_PORT } from './fixture.mjs';

const execFileAsync = promisify(execFile);

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const extension = join(root, 'extension');
const packageVersion = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).version;

// The last Chrome that still honours --load-extension in branded builds.
const LAST_LEGACY_MAJOR = 136;

// Values typed into the three targets on /editors; expectedText below builds the
// exact summary the page writes after the submit button is clicked.
const TEXT = { plain: '普通输入已填写', controlled: '受控输入已填写', rich: '富文本已填写', refused: '这段文字应该被拒绝', frame: '子框架已填写' };
const expectedResult = `结果：plain=${TEXT.plain}|controlled=${TEXT.controlled}|rich=${TEXT.rich}`;

// Chrome derives an unpacked extension's id from its absolute path: the first
// 32 hex digits of the SHA-256, each hex digit shifted into a-p.
const expectedId = createHash('sha256').update(extension).digest('hex').slice(0, 32)
  .split('')
  .map(digit => String.fromCharCode(97 + parseInt(digit, 16)))
  .join('');

const sleep = ms => new Promise(done => setTimeout(done, ms));

function check(condition, reason) {
  if (!condition) throw new Error(reason);
}

async function findChrome() {
  const candidates = [
    process.env.CHROME_BIN,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      await readFile(candidate);
      return candidate;
    } catch {
      // try the next well-known location
    }
  }
  throw new Error('no Chrome binary found; set CHROME_BIN');
}

async function freePort() {
  const server = createServer();
  await new Promise((done, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', done);
  });
  const { port } = server.address();
  await new Promise(done => server.close(done));
  return port;
}

// One websocket to a CDP endpoint, with the same small request/response shape
// scripts/smoke-extension.mjs uses.
function connect(url) {
  return new Promise((done, fail) => {
    const socket = new WebSocket(url);
    const opening = setTimeout(() => {
      fail(new Error('debugger connection timed out'));
      socket.close();
    }, 30000);
    const pending = new Map();
    let nextId = 0;
    socket.onmessage = event => {
      const message = JSON.parse(event.data);
      const waiter = pending.get(message.id);
      if (!waiter) return;
      if (message.error) waiter.reject(new Error(`${message.error.message} (${message.error.code})`));
      else waiter.resolve(message.result);
    };
    socket.onerror = () => {
      clearTimeout(opening);
      fail(new Error('debugger connection failed'));
    };
    // A target that goes away must reject its waiters instead of leaving the
    // call pending forever, which would only surface as a job timeout.
    socket.onclose = () => {
      clearTimeout(opening);
      fail(new Error('debugger closed before opening'));
      for (const waiter of pending.values()) waiter.reject(new Error('the debugger target closed'));
      pending.clear();
    };
    socket.onopen = () => {
      clearTimeout(opening);
      const send = (method, params = {}) => new Promise((res, rej) => {
        const id = ++nextId;
        const finish = settle => value => {
          clearTimeout(timer);
          pending.delete(id);
          settle(value);
        };
        const reject = finish(rej);
        const timer = setTimeout(() => reject(new Error(`debugger ${method} timed out`)), 30000);
        pending.set(id, { resolve: finish(res), reject });
        try { socket.send(JSON.stringify({ id, method, params })); }
        catch (error) { reject(error); }
      });
      done({ send, close: () => socket.close() });
    };
  });
}

async function readJson(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
  return response.json();
}

let fixture;
let chrome;
let profile;
let browser;
let worker;
let driver;
let exited = null;
const chromeLog = [];

async function integration() {
  fixture = await startFixture(Number(process.env.FIXTURE_PORT) || FIXTURE_PORT).catch(error => {
    // A second run on the same machine must not turn into a false failure, and
    // the assertions never depend on the port, so take whatever one is free.
    if (error?.code !== 'EADDRINUSE') throw error;
    return startFixture(0);
  });
  logFixture(fixture.origin);
  const pageUrl = `${fixture.origin}/editors`;

  const binary = await findChrome();
  let major;
  try {
    const { stdout } = await execFileAsync(binary, ['--version'], { timeout: 20000 });
    major = Number(/(\d+)\.\d+\.\d+\.\d+/.exec(stdout)?.[1]);
  } catch (error) {
    throw new Error(`could not run \`${binary} --version\`: ${error.message}`);
  }
  check(Number.isInteger(major), `could not parse a version number out of \`${binary} --version\``);
  const legacy = major <= LAST_LEGACY_MAJOR;
  console.log(`integration: Chrome ${major} -> ${legacy ? '--load-extension' : 'Extensions domain'}`);

  profile = await mkdtemp(join(tmpdir(), 'dsh-chrome-integration-'));
  const debugPort = await freePort();
  chrome = spawn(binary, [
    '--headless=new',
    // On a display-sleeping Mac the OS vsync clock can stop even for a
    // visible headless tab, starving both screenshots and scroll events.
    ...(process.platform === 'darwin' ? ['--disable-frame-rate-limit', '--disable-gpu-vsync',
      '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding'] : []),
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${profile}`,
    ...(legacy ? [`--load-extension=${extension}`] : ['--enable-unsafe-extension-debugging']),
    '--no-first-run',
    '--no-default-browser-check',
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });

  // Chrome reports startup failures and refused manifests on stderr; keeping the
  // tail lets a failed run name the stage that broke instead of only timing out.
  let stderrBuffer = '';
  chrome.stderr.setEncoding('utf8');
  chrome.stderr.on('data', chunk => {
    const lines = (stderrBuffer + chunk).split('\n');
    stderrBuffer = lines.pop();
    for (const line of lines) if (line.trim()) chromeLog.push(line.trim());
    if (chromeLog.length > 40) chromeLog.splice(0, chromeLog.length - 40);
  });
  chrome.on('exit', (code, signal) => { exited = { code, signal }; });
  const stderrTail = () => (chromeLog.length ? `\nChrome wrote:\n${chromeLog.slice(-12).join('\n')}` : '');

  // A slow CI runner can take a while to open the debugger endpoint; fail on a
  // real hang rather than on a slow start.
  let browserSocket = null;
  const browserDeadline = Date.now() + 60000;
  while (Date.now() < browserDeadline) {
    if (exited) throw new Error(`Chrome exited before opening a debugger endpoint (code ${exited.code}, signal ${exited.signal})${stderrTail()}`);
    try {
      const info = await readJson(`http://127.0.0.1:${debugPort}/json/version`);
      if (info.webSocketDebuggerUrl) { browserSocket = info.webSocketDebuggerUrl; break; }
    } catch {
      // Chrome is still starting
    }
    await sleep(200);
  }
  check(browserSocket, `Chrome did not expose a debugger endpoint on port ${debugPort}${stderrTail()}`);
  browser = await connect(browserSocket);

  if (!legacy) {
    let loaded;
    try {
      loaded = await browser.send('Extensions.loadUnpacked', { path: extension });
    } catch (error) {
      throw new Error(`the extension failed to install: ${error.message}${stderrTail()}`);
    }
    check(loaded.id === expectedId, `Chrome reports extension id ${loaded.id}, but the path implies ${expectedId}`);
  }

  // The worker registers a moment after install and its context can restart, so
  // poll instead of trusting the first target listing.
  const workerDeadline = Date.now() + 30000;
  let workerTarget = null;
  while (Date.now() < workerDeadline && !workerTarget) {
    await sleep(250);
    if (exited) throw new Error(`Chrome exited before the service worker started (code ${exited.code}, signal ${exited.signal})${stderrTail()}`);
    let targets;
    try {
      targets = await readJson(`http://127.0.0.1:${debugPort}/json/list`);
    } catch {
      continue;
    }
    workerTarget = targets.find(target => target.type === 'service_worker' && String(target.url).startsWith(`chrome-extension://${expectedId}/`)) ?? null;
  }
  check(workerTarget, `the background service worker of ${expectedId} never started${stderrTail()}`);
  worker = await connect(workerTarget.webSocketDebuggerUrl);

  // A lost evaluation reply can hide a completed tabs.create or tabs.remove.
  // Only the read-only startup probe below may be repeated.
  const workerEval = async expression => {
    const answer = await worker.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (!answer.exceptionDetails) return answer.result?.value;
    const description = answer.exceptionDetails.exception?.description ?? answer.exceptionDetails.text ?? 'evaluate failed';
    throw new Error(`service worker evaluation failed: ${String(description).split('\n')[0]}`);
  };

  // Chrome 120 can expose the target before chrome.runtime exists.
  let reportedVersion;
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      reportedVersion = await workerEval('globalThis.chrome?.runtime?.getManifest?.()?.version');
      if (reportedVersion !== undefined) break;
    } catch (error) {
      if (!/Cannot find context|Execution context was destroyed/i.test(error.message)) throw error;
    }
    await sleep(250);
  }
  check(reportedVersion !== undefined, 'service worker runtime did not initialize');
  check(reportedVersion === packageVersion, `the running extension reports version ${reportedVersion}, but package.json says ${packageVersion}`);

  const readyTab = (targetUrl, active) => workerEval(`(async () => {
    const url = ${JSON.stringify(targetUrl)};
    const [existing] = await chrome.tabs.query({ url });
    const tab = existing ?? await chrome.tabs.create({ url, active: ${active} });
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const current = await chrome.tabs.get(tab.id);
      if (current.status === 'complete' && current.url === url) return current.id;
      await new Promise(done => setTimeout(done, 100));
    }
    throw new Error('the page did not finish loading: ' + url);
  })()`);
  const tabId = await readyTab(pageUrl, true);
  check(Number.isSafeInteger(tabId), 'the service worker did not return a usable tab id');
  if (process.env.DSH_LIVE_SOAK_ROUNDS !== undefined) {
    const { runLiveSoak } = await import('./live-soak.mjs');
    await runLiveSoak({ readyTab, workerEval, pageUrl, expectedId, debugPort, readJson, connect,
      rounds: Number(process.env.DSH_LIVE_SOAK_ROUNDS) });
  }

  // offscreen.html is shipped with the extension and importing it only adds a
  // clipboard message listener, so it is a safe host for the controller module.
  const driverUrl = await workerEval(`(async () => {
    const url = chrome.runtime.getURL('offscreen.html');
    const [existing] = await chrome.tabs.query({ url });
    if (!existing) await chrome.tabs.create({ url, active: false });
    return url;
  })()`);
  let driverTarget = null;
  const driverDeadline = Date.now() + 15000;
  while (Date.now() < driverDeadline && !driverTarget) {
    await sleep(100);
    const targets = await readJson(`http://127.0.0.1:${debugPort}/json/list`).catch(() => []);
    driverTarget = targets.find(target => target.type === 'page' && target.url === driverUrl) ?? null;
  }
  check(driverTarget, `the extension page ${driverUrl} never appeared as a debuggable target`);
  driver = await connect(driverTarget.webSocketDebuggerUrl);

  const driverEval = async expression => {
    const answer = await driver.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (answer.exceptionDetails) {
      const description = answer.exceptionDetails.exception?.description ?? answer.exceptionDetails.text ?? 'evaluate failed';
      throw new Error(`extension page evaluation failed: ${String(description).split('\n')[0]}`);
    }
    return answer.result?.value;
  };

  // Drive actions exactly as the bridge does: execute(action, args) validates
  // the same argument schema the chrome_* tools advertise.
  let actionNumber = 0;
  const action = async (name, args) => {
    const step = ++actionNumber;
    const start = performance.now();
    try {
      return await driverEval(`globalThis.__dshIntegration.execute(${JSON.stringify(name)}, ${JSON.stringify(args)})`);
    } catch (error) {
      throw new Error(`step ${step} chrome_${name} (tab ${args.tabId}): ${error.message}`, { cause: error });
    } finally {
      if (process.env.DSH_INTEGRATION_TIMINGS === '1') console.log(JSON.stringify({ step, name, ms: Math.round(performance.now() - start) }));
    }
  };
  const pageEval = async expression => {
    const answer = await driverEval(`globalThis.__dshIntegration.command(${tabId}, 'Runtime.evaluate', {
      expression: ${JSON.stringify(expression)},
      returnByValue: true,
    }, new AbortController().signal)`);
    if (answer?.exceptionDetails) {
      throw new Error(`reading the page failed: ${String(answer.exceptionDetails.exception?.description ?? answer.exceptionDetails.text).split('\n')[0]}`);
    }
    return answer?.result?.value;
  };

  await driverEval(`(async () => {
    const { BrowserController } = await import('./controller.js');
    if (!globalThis.__dshIntegration) globalThis.__dshIntegration = new BrowserController(chrome);
    return true;
  })()`);

  const rustReady = await driverEval(`(async () => {
    const { initRust, withScratch } = await import('./rust-core.js');
    const { maskText } = await import('./mask-text.js');
    if (!await initRust()) return false;
    const scratch = withScratch(24000, (_, ptr, buffer) => new Uint8Array(buffer, ptr, 24000).fill(1));
    if (maskText('demo,'.repeat(2000), ['demo']) !== '••••,'.repeat(2000) || scratch[0] !== 0) return false;
    const rows = Array.from({ length: 100 }, (_, i) => ({ role: 'button', name: String(i) }));
    const diff = globalThis.__dshIntegration.diffEntries(rows, rows.toReversed());
    return !diff.lines.length && scratch[2] !== 0;
  })()`);
  check(rustReady, 'packaged Wasm did not execute observation and masking kernels inside Chrome');
  console.log('integration ok: packaged Wasm executed both observation and masking in Chrome');
  await action('claim', { tabId });
  if (process.argv.includes('--workbench')) {
    return checkWorkbench({ action, pageEval, driverEval, tabId, stateDir: profile });
  }
  await action('emulate', { tabId, width: 1200, height: 800, deviceScaleFactor: 2 });
  try {
    await pageEval(`(() => {
      const probe = document.createElement('button');
      probe.id = 'preview-probe';
      probe.setAttribute('aria-label', 'Preview probe');
      probe.style.cssText = 'position:absolute;left:30px;top:1700px;width:300px;height:150px;background:rgb(17,187,51);border:0;margin:0;border-radius:0;z-index:99999';
      document.body.append(probe);
      scrollTo({top:1500,behavior:'instant'});
      return true;
    })()`);
    const scroll = await pageEval('scrollY');
    const probeY = await pageEval(`document.getElementById('preview-probe').getBoundingClientRect().top + scrollY`);
    check(scroll > 0, 'preview fixture did not scroll');
    const raw = await action('screenshot', { tabId });
    const viewport = await action('screenshot', { tabId, preview: true });
    const ref = (await action('find', { tabId, role: 'button', name: 'Preview probe' })).elements[0]?.ref;
    check(ref, 'preview target absent');
    const target = await action('screenshot', { tabId, ref, preview: true, maxWidth: 240 });
    const info = previewInfo(Buffer.from(target.data, 'base64'), target, 240);
    const view = previewInfo(Buffer.from(viewport.data, 'base64'), viewport);
    check(view.pageRect.y === scroll && info.pageRect.y === probeY && info.pixelWidth === 240 && info.pixelHeight === 120 && !info.partial,
      'unexpected scrolled DPR=2 capture: ' + JSON.stringify({ scroll, info, view }));
    const pixel = await driverEval(`(async () => {
      const data = Uint8Array.from(atob(${JSON.stringify(target.data)}), c => c.charCodeAt(0));
      const image = await createImageBitmap(new Blob([data], {type:'image/png'}));
      const ctx = new OffscreenCanvas(1,1).getContext('2d');
      ctx.drawImage(image, -120, -60);
      image.close();
      return Array.from(ctx.getImageData(0,0,1,1).data);
    })()`);
    check(pixel.join(',') === '17,187,51,255' && await pageEval('scrollY') === scroll, `wrong preview pixel or scroll: ${pixel}`);
    const stats = [raw, viewport, target].map(({ data }) => {
      const bytes = Buffer.from(data, 'base64');
      return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), png: bytes.length, base64: data.length };
    });
    console.log('integration: PNG original, preview, local', JSON.stringify(stats));
    await pageEval(`(() => {
      const parent = document.createElement('div');
      parent.id = 'preview-parent';
      parent.style.cssText = 'position:fixed;top:40px;left:30px;width:110px;height:75px;overflow:hidden;z-index:99999';
      parent.innerHTML = '<div id="preview-child" style="height:125px;width:300px;background:blue"></div>';
      document.body.append(parent);
      return true;
    })()`);
    const local = () => action('screenshot', { tabId, selector: '#preview-child', preview: true });
    const clipped = await local();
    const clippedInfo = previewInfo(Buffer.from(clipped.data, 'base64'), clipped);
    check(clippedInfo.partial && clippedInfo.pixelWidth === 220 && clippedInfo.pixelHeight === 150, 'ancestor clip ignored');
    await pageEval(`document.getElementById('preview-parent').insertAdjacentHTML('beforeend', '<div style="position:absolute;inset:0;background:red"></div>')`);
    check(await local().then(() => false, e => /SCREENSHOT_OBSCURED/.test(e.message)), 'obscured element was captured');
    await pageEval(`document.getElementById('preview-parent').insertAdjacentHTML('beforeend', '<div id="preview-child"></div>')`);
    check(await local().then(() => false, e => /SCREENSHOT_TARGET/.test(e.message)), 'duplicate selector was captured');
  } finally {
    await pageEval(`document.querySelector('#preview-parent')?.remove()`);
    await pageEval(`document.querySelector('#preview-probe')?.remove(); scrollTo(0,0)`);
    await action('emulate', { tabId, reset: true });
  }
  const agentProbe = await driverEval(`(async () => {
    const driver = globalThis.__dshIntegration;
    const state = driver.attached.get(${tabId});
    const ids = [];
    for (let i = 0; i < 2; i++) {
      const signal = AbortSignal.timeout(3000);
      const agent = await driver.observeDom(${tabId}, state, signal);
      if (!agent) throw new Error('observer unavailable');
      try {
        ids.push(agent.target.uniqueContextId);
        await driver.command(${tabId}, 'Runtime.evaluate', { expression: 'document.body.toggleAttribute("data-wake-probe")' }, signal);
        await driver.pauseCondition(state, agent, 0, Date.now() + 1000, signal);
        if (!agent.generation) throw new Error('missing isolated DOM notification');
      } finally { await driver.stopObservingDom(${tabId}, state, agent); }
    }
    return Boolean(ids[0] && ids[0] === ids[1] && !state.domObserver);
  })()`);
  check(agentProbe && await pageEval(`typeof globalThis.__dshChromeDomChanged === 'undefined'`), 'DOM agent was not isolated or reusable');
  // Synthetic data in the throwaway profile only. Exercise the real renderer
  // and CDP serialization rather than relying on the controller's unit doubles.
  await pageEval(`(() => {
    localStorage.setItem('__proto__', '本机测试😀');
    const section = document.createElement('div');
    section.id = 'read-probe';
    for (let i = 0; i < 1200; i++) {
      const p = document.createElement('p');
      p.textContent = '段落😀' + i;
      section.append(p);
    }
    document.body.append(section);
    return true;
  })()`);
  const keys = await action('storage', { tabId, kind: 'local' });
  const values = await action('storage', { tabId, kind: 'local', includeValues: true });
  check(keys.entries.__proto__ === '[redacted]' && values.entries.__proto__ === '本机测试😀', 'storage key was lost or exposed');
  const paragraphs = Array.from({ length: 1200 }, (_, i) => `段落😀${i}`);
  const markdown = await action('content', { tabId, selector: '#read-probe', format: 'markdown' });
  check(!markdown.truncated && markdown.content === paragraphs.join('\n\n'), 'long Markdown changed paragraph boundaries');
  const outline = await action('content', { tabId, selector: '#read-probe', format: 'json', maxChars: 101 });
  check(outline.truncated && outline.charsExact === false && outline.content === JSON.stringify(paragraphs.map(text => ({ tag: 'p', text }))).slice(0, 101),
    'limited JSON changed the requested prefix');
  await pageEval(`document.getElementById('read-probe').remove(); localStorage.removeItem('__proto__'); true`);
  const invalidGone = await action('assert', { tabId, selector: '[', gone: true }).then(() => false, error => /WAIT_SELECTOR_ERROR/.test(error.message));
  check(invalidGone && (await action('assert', { tabId, selector: '#read-probe', gone: true })).passed,
    'negative assertion did not distinguish an invalid selector from a missing node');
  console.log('integration: 1200 paragraphs, JSON prefix, redacted storage and negative assertions ok');
  // Never touch the OS clipboard. Real AX resolution and isolated focus,
  // synthetic clipboard source and an input sink that cannot send a key.
  await pageEval(`(() => {
    const field = document.createElement('input'), other = document.createElement('input');
    field.id = 'paste-probe'; other.id = 'focus-thief';
    field.setAttribute('aria-label', 'Focus probe');
    field.value = 'selected sample';
    field.addEventListener('focus', () => other.focus(), { once: true });
    document.body.prepend(field, other);
    return true;
  })()`);
  const probeRef = (await action('find', { tabId, role: 'textbox', name: 'Focus probe' })).elements[0]?.ref;
  check(probeRef, 'missing paste focus probe');
  const pasteProbe = await driverEval(`(async () => {
    const { pasteOnce } = await import('./paste-once.js');
    const driver = globalThis.__dshIntegration;
    const sink = Object.create(driver);
    const events = [];
    let reads = 0;
    sink.command = (id, method, params, signal) => {
      if (method === 'Runtime.callFunctionOn' && params.objectId) reads++;
      if (!method.startsWith('Input.')) return driver.command(id, method, params, signal);
      events.push(params.commands?.[0] ?? params.type ?? method);
      return Promise.resolve({});
    };
    const run = () => pasteOnce(sink, ${tabId}, ${JSON.stringify(probeRef)}, AbortSignal.timeout(5000), async () => 'different sample');
    const stolen = await run().then(() => false, e => e.message.startsWith('STALE_ELEMENT'));
    const before = events.length;
    const start = performance.now();
    const failure = await run().then(() => null, e => e.failure);
    const rejected = failure?.code === 'CLIPBOARD_PASTE_REJECTED' && failure.actionSent === true && failure.retry === 'inspect';
    return { stolen, before, rejected, events, reads, code: failure?.code, ms: Math.round(performance.now() - start) };
  })()`);
  check(pasteProbe.stolen && !pasteProbe.before && pasteProbe.rejected && pasteProbe.reads > 0 && pasteProbe.reads <= 12 && pasteProbe.events.join() === 'paste,keyUp',
    'paste focus/dispatch regression: ' + JSON.stringify(pasteProbe));
  console.log(`integration: synthetic paste, stolen focus sent zero keys; one unconfirmed paste, ${pasteProbe.reads} reads in ${pasteProbe.ms}ms`);
  check(await pageEval(`(() => { const n = document.getElementById('paste-probe'); return n.selectionStart === 0 && n.selectionEnd === n.value.length; })()`), 'paste did not select the field');
  await pageEval(`(() => {
    const n = document.getElementById('paste-probe');
    n.setAttribute('aria-label', 'echo different sample');
    console.log('echo different sample');
    return true;
  })()`);
  const echoSnapshot = await action('snapshot', { tabId });
  const echoScrape = await action('scrape', { tabId, fields: ['label: #paste-probe@aria-label'] });
  const echoLogs = await action('logs', { tabId });
  for (const output of [echoSnapshot, echoScrape, echoLogs]) {
    const rendered = JSON.stringify(output);
    check(rendered.includes('echo ••••') && !rendered.includes('different sample'), 'unconfirmed synthetic input echoed in a page read');
  }
  await pageEval(`document.getElementById('paste-probe').remove(); document.getElementById('focus-thief').remove()`);
  await pageEval(`(() => {
    const table = document.createElement('table');
    table.id = 'content-probe';
    for (let i = 0; i < 601; i++) {
      const row = table.insertRow();
      for (const value of [String(i), '', '合计😀', '合计😀']) row.insertCell().textContent = value;
    }
    document.body.append(table);
    return true;
  })()`);
  let chunk = await action('content', { tabId, contentId: 'new', selector: '#content-probe', format: 'table', maxChars: 100 });
  check(chunk.truncated && chunk.contentId, 'missing table cursor');
  await pageEval(`document.querySelector('#content-probe').remove()`);
  let tableJson = chunk.content;
  while (chunk.truncated) {
    check(chunk.nextOffset === tableJson.length && chunk.nextOffset > chunk.offset, 'invalid table offset');
    chunk = await action('content', { tabId, contentId: chunk.contentId, offset: chunk.nextOffset, maxChars: 4096 });
    tableJson += chunk.content;
  }
  check(tableJson === JSON.stringify(Array.from({ length: 601 }, (_, i) => [String(i), '', '合计😀', '合计😀'])), 'incomplete table continuation');
  const region = await action('snapshot', { tabId, region: 'section', maxElements: 2 });
  check(region.elements.length === 2 && region.snapshotId, 'the scoped accessibility tree did not return a reusable first page');
  const regionTail = await action('snapshot', { tabId, snapshotId: region.snapshotId, offset: region.nextOffset });
  const regionNames = [...region.elements, ...regionTail.elements].map(item => item.name);
  check(regionNames.includes('普通输入框'), 'the scoped accessibility snapshot missed the plain input');
  const incremental = baselineId => action('snapshot', { tabId, includeFrames: false, baselineId });
  const initial = await incremental('new');
  check(initial.baselineId && initial.elements?.length, 'no baseline for a complete AX read');
  const stable = await incremental(initial.baselineId);
  check(stable.delta?.from === initial.baselineId && stable.delta.splices.length === 0, 'unchanged AX rows were not reused');
  await pageEval(`document.body.insertAdjacentHTML('beforeend', '<button id="delta-fixture">AX delta fixture</button>'); true`);
  const changed = await incremental(stable.baselineId);
  const added = changed.delta?.splices.flatMap(edit => edit.insert);
  check(added?.length === 1 && added[0].name === 'AX delta fixture' && added[0].ref, 'AX delta did not isolate the inserted control');
  await pageEval(`window.batchClicks = 0; document.querySelector('#delta-fixture').onclick = event => { event.currentTarget.textContent = 'Batch clicks: ' + ++window.batchClicks; }; true`);
  const { renderOutput } = await import('../src/index.js');
  const full = await action('snapshot', { tabId, includeFrames: false });
  const table = JSON.parse(renderOutput('chrome_snapshot', full, 'compact')[0].text.split('\n')[1]).elements;
  const row = table.rows.find(cells => cells[table.columns.indexOf('name')] === 'AX delta fixture');
  const restoredRef = table.refPrefix + row[table.columns.indexOf('refSuffix')];
  check(restoredRef === added[0].ref, 'snapshot table did not restore the exact incremental ref');
  const counted = { action: 'click', args: { ref: restoredRef, expect: { change: { selector: '#delta-fixture' } } } };
  let rejected = false;
  try { await action('batch', { tabId, steps: [counted, { action: 'key', args: { tabId, key: 'Tab' } }] }); }
  catch (error) { rejected = error.message.includes('batch step 1'); }
  check(rejected && await pageEval('window.batchClicks') === 0, 'invalid batch dispatched earlier input');
  const verified = await action('batch', { tabId, steps: [counted, { action: 'assert', args: { text: 'Batch clicks: 1' } }] });
  check(verified.completed && verified.results[0].expectation?.matched && await pageEval('window.batchClicks') === 1, 'batch did not verify exactly one click');
  const resetCount = () => pageEval(`window.batchClicks = 0; document.querySelector('#delta-fixture').textContent = 'Plan counter'; true`);
  const target = { role: 'button', name: 'Plan counter' };
  const when = { selector: '#delta-fixture' };
  const checks = [{ text: 'Batch clicks: 1' }, when];
  const samePage = process.env.DSH_TASK_SAME_PAGE === '1' ? { waitForNewTab: false } : undefined;
  const tasks = {
    async individual(run) {
      await run('assert', { tabId, ...when });
      const counter = await run('find', { tabId, ...target });
      check(counter.matched === 1, 'ambiguous fixture counter');
      await run('click', { tabId, ref: counter.elements[0].ref, ...samePage });
      for (const condition of checks) await run('assert', { tabId, ...condition });
    },
    async plan(run) {
      const planned = await run('batch', { tabId, plan: true, steps: [
        { action: 'click', target, when, ...(samePage && { args: samePage }) }, { action: 'assert', checks },
      ] });
      check(planned.completed && planned.results[1].checks === 2, 'plan did not verify both conditions');
    },
  };
  const verify = async () => check(await pageEval('window.batchClicks') === 1, 'counter did not click exactly once');
  if (process.env.DSH_TASK_ROUNDS !== undefined) {
    const { measureTasks } = await import('./task-cost.mjs');
    await measureTasks({ tasks, action, driverEval, resetCount, verify, rounds: Number(process.env.DSH_TASK_ROUNDS) });
  } else {
    const times = [];
    for (const task of Object.values(tasks)) {
      await resetCount();
      const start = performance.now();
      await task(action);
      times.push((performance.now() - start).toFixed(1));
      await verify();
    }
    console.log(`integration: isolated counter, 5 individual calls ${times[0]}ms, 1 plan ${times[1]}ms; each clicked once`);
  }
  await resetCount();
  const sameRead = { action: 'assert', args: when };
  const stalled = await action('batch', { tabId, plan: true, budget: { noProgress: 2, operations: 4, outputBytes: 4096 },
    steps: [sameRead, sameRead, { action: 'click', target }] });
  check(stalled.stopped === 'no-progress' && stalled.steps === 2 && await pageEval('window.batchClicks') === 0,
    'repeated identical checks must stop the plan before input');
  await pageEval(`document.querySelector('#delta-fixture').remove(); true`);
  const snapshot = await action('snapshot', { tabId, maxElements: 200 });
  const refFor = name => {
    const found = (snapshot.elements ?? []).find(item => item.name === name && item.ref);
    if (!found) {
      const listed = (snapshot.elements ?? []).map(item => `${item.role}:${item.name}`).join(', ');
      throw new Error(`the snapshot has no element named "${name}" (it listed: ${listed})`);
    }
    return found.ref;
  };

  const fill = async (name, text) => {
    const ref = refFor(name);
    try {
      await action('fill', { tabId, ref, text });
    } catch (error) {
      throw new Error(`chrome_fill on ${name} failed: ${error.message}`);
    }
  };

  await pageEval(`(() => {
    const section = document.createElement('section');
    section.id = 'batch-fixture';
    document.body.append(section);
    for (let i = 0; i < 20; i++) {
      const field = document.createElement('input');
      field.setAttribute('aria-label', 'Batch field ' + i);
      section.append(field);
    }
    section.addEventListener('input', event => {
      event.target.dataset.inputCount = String(Number(event.target.dataset.inputCount || '0') + 1);
    });
  })()`);
  const batchTargets = await action('find', { tabId, role: 'textbox', name: 'Batch field', maxResults: 20 });
  check(batchTargets.elements.length === 20, 'the batch fixture did not expose 20 fields');
  const batchStarted = performance.now();
  const batch = await action('fill_many', {
    tabId, mode: 'independent',
    fields: batchTargets.elements.map(({ ref, name }) => ({ ref, text: name })),
  });
  const batchMs = Math.round(performance.now() - batchStarted);
  check(batch.completed && batch.mode === 'independent' && batch.fields.length === 20, 'the independent fill did not complete all 20 fields');
  check(await pageEval(`Array.from(document.querySelectorAll('#batch-fixture input')).every(el =>
    el.value === el.getAttribute('aria-label') && el.dataset.inputCount === '1')`), 'independent fill lost a value or replayed an input event');
  await pageEval(`document.querySelectorAll('#batch-fixture input').forEach(el => { el.value = ''; })`);
  const sequentialStarted = performance.now();
  for (const { ref, name } of batchTargets.elements) await action('fill', { tabId, ref, text: name });
  const sequentialMs = Math.round(performance.now() - sequentialStarted);
  check(await pageEval(`Array.from(document.querySelectorAll('#batch-fixture input')).every(el =>
    el.value === el.getAttribute('aria-label'))`), 'the comparison fill did not set every field');
  console.log(`integration: 20 text fields filled in ${batchMs}ms as one DOM batch and ${sequentialMs}ms as 20 browser input calls`);
  await pageEval(`document.querySelector('#batch-fixture').remove()`);

  await fill('普通输入框', TEXT.plain);
  const plain = await pageEval(`document.querySelector('#plain').value`);
  check(plain === TEXT.plain, `the plain input holds ${JSON.stringify(plain)} instead of ${JSON.stringify(TEXT.plain)}`);

  await fill('受控输入框', TEXT.controlled);
  const controlled = await pageEval(`(() => {
    const node = document.querySelector('#controlled');
    const out = document.querySelector('#controlled-out');
    return { value: node.value, trusted: out.dataset.trusted ?? '', rejected: out.dataset.rejected ?? '0' };
  })()`);
  check(controlled.rejected === '0', `the controlled input rejected ${controlled.rejected} untrusted input event(s): the fill was not delivered as real browser input`);
  check(controlled.value === TEXT.controlled,
    `the controlled input reverted to ${JSON.stringify(controlled.value)} instead of keeping ${JSON.stringify(TEXT.controlled)}: its trusted-value marker is ${JSON.stringify(controlled.trusted)}, so the change did not arrive as a trusted input event`);

  await fill('富文本编辑器', TEXT.rich);
  const rich = await pageEval(`(() => {
    const node = document.querySelector('#rich');
    return { text: node.textContent, rejected: node.dataset.rejected ?? '0' };
  })()`);
  check(rich.rejected === '0', `the rich-text editor rejected ${rich.rejected} untrusted input event(s): it re-rendered from its own model instead of keeping the typed text`);
  check(rich.text === TEXT.rich, `the rich-text editor holds ${JSON.stringify(rich.text)} instead of ${JSON.stringify(TEXT.rich)}`);

  // A date input cannot take typing at all; fill has to keep the native setter.
  await fill('日期', '2026-12-03');
  const due = await pageEval(`document.querySelector('#due').value`);
  check(due === '2026-12-03', `the date input holds ${JSON.stringify(due)} instead of "2026-12-03"`);

  // Already-filled field that cancels typing: the old "is it non-empty" check
  // reported this as success, so the refusal is part of the contract now.
  let refused = null;
  try { await fill('锁定输入框', TEXT.refused); } catch (error) { refused = error.message; }
  check(/INPUT_SYNTHETIC_REJECTED/.test(String(refused)),
    `filling a field that cancels typing reported ${JSON.stringify(refused ?? 'success')} instead of INPUT_SYNTHETIC_REJECTED`);
  const lockedValue = await pageEval(`document.querySelector('#locked').value`);
  check(lockedValue === 'fixed', `the locked input changed to ${JSON.stringify(lockedValue)} even though it cancels typing`);
  await pageEval(`(() => {
    const n = document.querySelector('#plain'); n.maxLength = 3;
    n.dataset.inputs = '0'; n.dataset.enters = '0';
    n.addEventListener('input', () => n.dataset.inputs++);
    n.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); n.dataset.enters++; } });
    return true;
  })()`);
  const truncated = await action('batch', { tabId, steps: [
    { action: 'fill', args: { ref: refFor('普通输入框'), text: 'abcdef' } }, { action: 'key', args: { key: 'Enter' } },
  ] }).then(() => false, e => e.message.includes('INPUT_SYNTHETIC_REJECTED'));
  check(truncated && await pageEval(`(() => {
    const n = document.querySelector('#plain'); n.removeAttribute('maxlength');
    return n.value === 'abc' && n.dataset.inputs === '1' && n.dataset.enters === '0';
  })()`), 'truncated input replayed or allowed submission');
  await fill('普通输入框', TEXT.plain);

  const rejectedBatch = await action('fill_many', { tabId, mode: 'independent', fields: [
    { ref: refFor('受控输入框'), text: '页面应该拒绝这次写入' },
  ] });
  check(!rejectedBatch.completed && rejectedBatch.fields[0]?.status === 'unverified', 'the batch reported an ignored input as successful');
  const orderedBatch = await action('fill_many', { tabId, mode: 'independent', fields: [
    { ref: refFor('富文本编辑器'), text: TEXT.rich },
    { ref: refFor('锁定输入框'), text: TEXT.refused },
    { ref: refFor('普通输入框'), text: '这一步不应该执行' },
  ] });
  check(orderedBatch.mode === 'ordered' && !orderedBatch.completed && orderedBatch.stoppedAt === 1
    && orderedBatch.fields[0]?.status === 'filled' && orderedBatch.fields[1]?.status === 'failed'
    && await pageEval(`document.querySelector('#plain').value`) === TEXT.plain, 'ordered fallback did not stop at the failed field');

  // Same-site subframe: its fill goes through the browser too, and the frame
  // path has its own read-back, so exercise it live instead of only in mocks.
  await pageEval(`(() => {
    document.body.insertAdjacentHTML('beforeend', '<iframe id="inner" src="/editors" width="900" height="1400" title="inner editors"></iframe>');
    return true;
  })()`);
  await driverEval(`(async () => {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const answer = await globalThis.__dshIntegration.command(${JSON.stringify(tabId)}, 'Runtime.evaluate', {
        expression: "(doc => doc?.URL === location.origin + '/editors' && doc.readyState === 'complete' && !!doc.querySelector('#plain'))(document.querySelector('#inner')?.contentDocument)",
        returnByValue: true,
      }, new AbortController().signal);
      if (answer?.result?.value) return true;
      await new Promise(done => setTimeout(done, 100));
    }
    throw new Error('the inner frame did not load');
  })()`);
  await pageEval(`(() => {
    const doc = document.querySelector('#inner').contentDocument;
    doc.body.insertAdjacentHTML('beforeend', '<button id="one">Twin</button><button id="two">Twin</button><input type="password" aria-label="Fixture password" value="frame-test-sentinel">');
    doc.body.dataset.clicks = '0';
    for (const button of doc.querySelectorAll('#one,#two')) button.onclick = () => doc.body.dataset.clicks++;
    return true;
  })()`);
  const framedSnapshot = await action('snapshot', { tabId, maxElements: 400 });
  check(!JSON.stringify(framedSnapshot).includes('frame-test-sentinel'), 'subframe snapshot exposed an input value');
  const twins = framedSnapshot.elements.filter(item => item.frame && item.name === 'Twin' && item.ref);
  check(twins.length === 2, 'missing duplicate-label controls in subframe');
  const framed = (framedSnapshot.elements ?? []).find(item => item.name === '普通输入框' && item.frame && item.ref);
  check(framed, 'the snapshot did not list the same-site subframe input');
  await pageEval(`(() => {
    const n = document.querySelector('#inner').contentDocument.querySelector('#plain');
    n.dataset.inputs = '0';
    n.addEventListener('input', () => {
      n.dataset.inputs++;
      const text = n.value; n.value = '';
      setTimeout(() => { n.value = text; }, 45);
    });
    return true;
  })()`);
  await action('fill', { tabId, ref: framed.ref, text: TEXT.frame });
  check(await pageEval(`document.querySelector('#inner').contentDocument.querySelector('#plain').dataset.inputs`) === '1', 'delayed frame input was replayed');
  const frameValue = await pageEval(`document.querySelector('#inner').contentDocument.querySelector('#plain').value`);
  check(frameValue === TEXT.frame, `the subframe input holds ${JSON.stringify(frameValue)} instead of ${JSON.stringify(TEXT.frame)}`);

  // A plain input would also accept the old direct-assignment path, so fill the
  // frame's controlled input too: it reverts anything that did not come from
  // the browser, and its counter proves the text arrived as real input.
  const framedControlled = (framedSnapshot.elements ?? []).find(item => item.name === '受控输入框' && item.frame && item.ref);
  check(framedControlled, 'the snapshot did not list the controlled input inside the subframe');
  await action('fill', { tabId, ref: framedControlled.ref, text: TEXT.controlled });
  const frameControlled = await pageEval(`(() => {
    const doc = document.querySelector('#inner').contentDocument;
    return { value: doc.querySelector('#controlled').value, rejected: doc.querySelector('#controlled-out').dataset.rejected };
  })()`);
  check(frameControlled.value === TEXT.controlled,
    `the subframe controlled input holds ${JSON.stringify(frameControlled.value)} instead of ${JSON.stringify(TEXT.controlled)}`);
  check(frameControlled.rejected === '0',
    `the subframe controlled input reverted ${JSON.stringify(frameControlled.rejected)} non-browser input event(s)`);

  await pageEval(`(() => {
    const doc = document.querySelector('#inner').contentDocument;
    doc.querySelector('#one').before(doc.querySelector('#two'));
    return true;
  })()`);
  const stale = await action('click', { tabId, ref: twins[0].ref }).then(() => false, error => /STALE_ELEMENT/.test(error.message));
  check(stale && await pageEval(`document.querySelector('#inner').contentDocument.body.dataset.clicks`) === '0', 'a reordered subframe button was not safely rejected');
  const before = await pageEval(`document.querySelector('#editors-result').textContent`);
  check(before === '结果：尚未提交', `the result element already changed before the click (${JSON.stringify(before)}), so the wait below would not prove anything`);

  // Canvas cells have no AX node. Verify dispatch, not just the CDP acknowledgment.
  await pageEval(`(() => {
    const canvas = document.createElement('canvas');
    canvas.id = 'xy-fixture';
    canvas.style.cssText = 'position:fixed;left:0;top:0;width:80px;height:50px;z-index:2147483647';
    canvas.dataset.hits = '';
    canvas.onclick = e => { canvas.dataset.hits += [e.isTrusted, e.clientX, e.clientY].join(':'); };
    document.body.append(canvas);
    return true;
  })()`);
  await action('click', { tabId, x: 17, y: 23, waitForNewTab: false });
  check(await pageEval(`document.querySelector('#xy-fixture').dataset.hits`) === 'true:17:23', 'missing, misplaced or repeated coordinate click');
  await pageEval(`document.querySelector('#xy-fixture').remove()`);

  // The framed snapshot above replaced every ref from the first one, so ask for
  // a fresh list before clicking instead of reusing a stale ref.
  const finalSnapshot = await action('snapshot', { tabId, maxElements: 400 });
  const submit = (finalSnapshot.elements ?? []).find(item => item.name === '提交' && !item.frame && item.ref);
  check(submit, 'the fresh snapshot did not list the submit button');
  let clicked;
  try {
    clicked = await action('click', { tabId, ref: submit.ref, expect: { change: { selector: '#editors-result', timeoutMs: 2000 } } });
  } catch (error) {
    throw new Error(`chrome_click on the submit button failed: ${error.message}`);
  }

  // The fixture writes its summary after 120ms. Capture the pre-click baseline
  // and the changed value through the same command.
  const waited = clicked.expectation;
  check(waited?.matched && waited.before === before && waited.after === expectedResult,
    'the click did not verify the transition from the old summary to the new one');
  check(waited.waitedMs <= 2000, `the click expectation took ${waited.waitedMs}ms, more than the 2000ms budget`);
  check((await action('wait', { tabId, text: expectedResult, timeoutMs: 2000 })).gone === false,
    'standalone wait missed the visible summary');

  await pageEval("document.addEventListener('click', async () => { await (await fetch('/json?case=click-expectation')).json(); }, { once: true })");
  let responseClick;
  try {
    responseClick = await action('click', { tabId, ref: submit.ref, expect: {
      response: { urlContains: '?case=click-expectation', status: 200, includeBody: true, timeoutMs: 2000 },
    } });
  } catch (error) {
    const observed = await action('network', { tabId, limit: 5 });
    throw new Error(`${error.message}; last local requests: ${JSON.stringify(observed)}`);
  }
  check(responseClick.expectation?.matched && responseClick.expectation.status === 200 &&
    responseClick.expectation.url === `${fixture.origin}/json` && JSON.parse(responseClick.expectation.text).source === 'fixture',
  'the click did not verify the fast local response and its complete body');
  const direct = await action('network', { tabId, requestId: responseClick.expectation.requestId });
  check(direct.text === responseClick.expectation.text && JSON.parse(direct.text).message === '本机测试😀' &&
    direct.bytes === Buffer.byteLength(direct.text), 'UTF-8 response body or byte count disagreed across reads');

  const predicate = `document.querySelector('#editors-result').textContent === ${JSON.stringify(expectedResult)}`;
  await action('assert', { tabId, predicate, timeoutMs: 2000 });

  const result = await pageEval(`document.querySelector('#editors-result').textContent`);
  check(result === expectedResult, `the submitted result is ${JSON.stringify(result)} instead of ${JSON.stringify(expectedResult)}`);

  const backgroundUrl = `${fixture.origin}/?integration=background-click`;
  // The harness owns its own BrowserController, so switch the mode on that
  // instance directly; it starts in the product default (foreground).
  const setForegroundMode = value => driverEval(`globalThis.__dshIntegration.foregroundMode = ${value}`);
  await setForegroundMode(false);
  const backgroundTab = await readyTab(backgroundUrl, false);
  const getActiveTab = () => workerEval(`(async () => {
    const target = await chrome.tabs.get(${tabId});
    return (await chrome.tabs.query({ active: true, windowId: target.windowId }))[0]?.id;
  })()`);
  await action('claim', { tabId: backgroundTab });
  await action('wait', { tabId: backgroundTab, selector: '#greet', timeoutMs: 3000 });
  await action('evaluate', {
    tabId: backgroundTab,
    expression: `(() => {
      window.focusRegressionClicks = [];
      document.querySelector('#greet').addEventListener('click', event => {
        window.focusRegressionClicks.push({ trusted: event.isTrusted, visibility: document.visibilityState });
      });
    })()`,
  });
  const inspectBackground = async () => (await action('evaluate', {
    tabId: backgroundTab,
    expression: '({ clicks: window.focusRegressionClicks, visibility: document.visibilityState })',
  })).value;
  const findBackgroundButton = async () => (await action('find', { tabId: backgroundTab, name: '显示问候', role: 'button' })).elements[0]?.ref;
  const backgroundRef = await findBackgroundButton();
  check(backgroundRef && await getActiveTab() === tabId, 'the new background fixture must leave the original tab active');
  const domClick = await action('click', { tabId: backgroundTab, ref: backgroundRef });
  const afterDom = await inspectBackground();
  check(domClick.inputMode === 'dom' && afterDom.visibility === 'hidden' && await getActiveTab() === tabId,
    'a normal button click must keep the original tab active');
  check(afterDom.clicks.length === 1 && !afterDom.clicks[0].trusted && afterDom.clicks[0].visibility === 'hidden',
    'exactly one DOM click must reach the hidden tab');
  const pickRef = async name => (await action('find', { tabId: backgroundTab, name })).elements[0]?.ref;
  const hiddenFill = await action('fill', { tabId: backgroundTab, ref: await pickRef('测试姓名'), text: '10:02' });
  const hiddenValue = (await action('evaluate', { tabId: backgroundTab,
    expression: `document.visibilityState === 'hidden' && document.querySelector('#name').value === '10:02' && document.activeElement !== document.querySelector('#name')`,
  })).value;
  check(hiddenFill.mode === 'background' && hiddenValue && await getActiveTab() === tabId,
    'default fill must leave a background text field unfocused and the original tab active');
  await action('select', { tabId: backgroundTab, ref: await pickRef('下拉选择'), value: 'b' });
  const scroll = await action('scroll_to', { tabId: backgroundTab, selector: '#scroll-target' });
  await action('upload', { tabId: backgroundTab, ref: await pickRef('普通文件选择'), path: join(root, 'test', 'fixtures', 'page.html') });
  const backgroundState = (await action('evaluate', {
    tabId: backgroundTab,
    expression: "({ choice: document.querySelector('#choice').value, files: document.querySelector('#file').files.length, visibility: document.visibilityState })",
  })).value;
  check(backgroundState.choice === 'b' && backgroundState.files === 1 && scroll.y > 0 &&
    backgroundState.visibility === 'hidden' && await getActiveTab() === tabId,
  'select, scroll_to and direct file selection must work while the original tab stays active');
  await action('click', { tabId: backgroundTab, ref: await findBackgroundButton(), mode: 'trusted' });
  const afterTrusted = await inspectBackground();
  check(await getActiveTab() === backgroundTab && afterTrusted.clicks.length === 2 && afterTrusted.clicks[1].trusted,
    'trusted input must activate the target and send exactly one trusted click');
  // Cross a real document boundary. Reject lookalike destinations on the
  // new document before allowing one fresh, business-scoped DOM action.
  await action('navigate', { tabId: backgroundTab, url: `${fixture.origin}/second` });
  await action('wait', { tabId: backgroundTab, text: '第二页', timeoutMs: 5000 });
  await action('wait', { tabId: backgroundTab, predicate: `document.readyState === 'complete' && location.pathname === '/second'`, timeoutMs: 5000 });
  const onDestination = async expression => (await action('evaluate', { tabId: backgroundTab, expression })).value;
  await onDestination(`document.body.innerHTML = '<section id="record" data-order="42"><button type="button">Continue order</button></section>';
    window.resumeClicks = 0; document.querySelector('button').onclick = () => ++window.resumeClicks; true`);
  const resume = { origin: fixture.origin, path: '/second', marker: '#record', attribute: 'data-order', value: '42' };
  const continueOrder = overrides => action('batch', { tabId: backgroundTab, plan: true, resume: { ...resume, ...overrides },
    steps: [{ action: 'click', target: { role: 'button', name: 'Continue order' } }] });
  await onDestination(`document.body.insertAdjacentHTML('beforeend', '<section data-order="42"></section>'); true`);
  for (const bad of [{ origin: 'https://example.org' }, { path: '/wrong' }, { marker: '#missing' }, { marker: 'section' }, { value: '43' }]) {
    let refused = false;
    try { await continueOrder(bad); } catch (error) { refused = error.message.includes('RESUME_MISMATCH'); if (!refused) throw error; }
    check(refused && await onDestination('window.resumeClicks') === 0, 'wrong destination received input');
  }
  const resumed = await continueOrder({});
  check(resumed.completed && resumed.results[0].verified && await onDestination('window.resumeClicks') === 1, 'resume must dispatch exactly once');
  await action('release', { tabId: backgroundTab });
  await setForegroundMode(true);

  const zone = () => pageEval('Intl.DateTimeFormat().resolvedOptions().timeZone');
  const originalZone = await zone();
  const overrideZone = originalZone === 'Asia/Tokyo' ? 'Europe/Paris' : 'Asia/Tokyo';
  try {
    await action('emulate', { tabId, timezone: overrideZone });
    check(await zone() === overrideZone, 'the timezone override did not reach Chrome');
  } catch (error) {
    if (!/EMULATION_FAILED: .*Timezone override is only available to trusted clients/.test(error.message)) throw error;
    check(await zone() === originalZone, 'a denied timezone override changed the page');
    console.log('integration: Chrome denied the timezone override; original zone verified');
  } finally {
    await action('emulate', { tabId, reset: true });
  }
  check(await zone() === originalZone, 'timezone reset did not restore the default');
  try {
    await action('emulate', { tabId, width: 640, height: 480, deviceScaleFactor: 2 });
    check(await pageEval('innerWidth === 640 && devicePixelRatio === 2'), 'viewport emulation failed after timezone probe');
  } finally {
    await action('emulate', { tabId, reset: true });
  }

  // A plain click that opens a tab must say so, and a jpeg screenshot must come
  // back as jpeg and actually be scaled down.
  await pageEval(`(() => {
    const link = document.createElement('a');
    link.id = 'new-tab-link';
    link.href = 'about:blank';
    link.target = '_blank';
    link.textContent = 'Open in a new tab';
    document.body.append(link);
    return true;
  })()`);
  const newTabLink = (await action('find', { tabId, role: 'link', name: 'Open in a new tab' })).elements[0]?.ref;
  check(newTabLink, 'the new-tab fixture link is missing from the snapshot');
  const opened = await action('click', { tabId, ref: newTabLink });
  check(Number.isSafeInteger(opened.openedTabId) && opened.openedTabId !== tabId,
    'a click that opened a tab did not report openedTabId');
  await workerEval(`chrome.tabs.remove(${JSON.stringify(opened.openedTabId)}).catch(() => {})`);
  const jpeg = await action('screenshot', { tabId, format: 'jpeg', maxWidth: 400 });
  check(jpeg.format === 'jpeg' && jpeg.scale < 1 && /^\/9j\//.test(String(jpeg.data)),
    'the jpeg screenshot did not return scaled jpeg data');
  console.log(`integration ok: a click that opened a tab reported openedTabId; a jpeg screenshot came back at scale ${jpeg.scale}`);
  await checkWorkbench({ action, pageEval, driverEval, tabId, stateDir: profile });

  console.log(`integration ok: extension ${expectedId} (v${packageVersion}) drove claim -> fill -> click -> wait -> assert through the extension page; plain, controlled, rich-text, date and subframe targets kept their text and a field that cancels typing was refused and the result appeared after ${waited.waitedMs}ms`);
  console.log('integration ok: a regular click stayed in the background; trusted input switched to the test tab');
}

try {
  await integration();
} catch (error) {
  // A test failure is a diagnosis, not a stack trace; exitCode keeps the
  // cleanup below running so no Chrome process or fixture socket is left behind.
  console.error(`integration: ${error.message}`);
  if (chromeLog.length && !/Chrome wrote/.test(error.message)) console.error(`integration: Chrome wrote:\n${chromeLog.slice(-12).join('\n')}`);
  process.exitCode = 1;
} finally {
  driver?.close();
  worker?.close();
  browser?.close();
  if (chrome) {
    await new Promise(done => {
      if (exited) return done();
      const timer = setTimeout(done, 5000);
      chrome.once('exit', () => { clearTimeout(timer); done(); });
      chrome.kill('SIGKILL');
    });
  }
  if (profile) await rm(profile, { recursive: true, force: true }).catch(() => {});
  await fixture?.close().catch(() => {});
}
