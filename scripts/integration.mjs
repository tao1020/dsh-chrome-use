#!/usr/bin/env node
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
// therefore runs the extension's own code: attach, Page.bringToFront,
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
    const pending = new Map();
    let nextId = 0;
    socket.onmessage = event => {
      const message = JSON.parse(event.data);
      const waiter = pending.get(message.id);
      if (!waiter) return;
      pending.delete(message.id);
      if (message.error) waiter.reject(new Error(`${message.error.message} (${message.error.code})`));
      else waiter.resolve(message.result);
    };
    socket.onerror = fail;
    // A target that goes away must reject its waiters instead of leaving the
    // call pending forever, which would only surface as a job timeout.
    socket.onclose = () => {
      for (const waiter of pending.values()) waiter.reject(new Error('the debugger target closed'));
      pending.clear();
    };
    socket.onopen = () => done({
      send: (method, params = {}) => new Promise((res, rej) => {
        const id = ++nextId;
        pending.set(id, { resolve: res, reject: rej });
        socket.send(JSON.stringify({ id, method, params }));
      }),
      close: () => socket.close(),
    });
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

try {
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

  // The service worker is only used to verify the extension and to own the
  // tabs; import() is not available to it, so the controller lives in a page.
  // Chrome may hand back a context that the worker has already replaced, and
  // that context answers "chrome is not defined" until the new one is live.
  // Retry those, but report a real page error at once.
  const workerEval = async expression => {
    let lastError = null;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      let answer;
      try {
        answer = await worker.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      } catch (error) {
        lastError = new Error(`service worker evaluation failed: ${error.message}`);
        await sleep(250);
        continue;
      }
      if (!answer.exceptionDetails) return answer.result?.value;
      const description = answer.exceptionDetails.exception?.description ?? answer.exceptionDetails.text ?? 'evaluate failed';
      const firstLine = String(description).split('\n')[0];
      lastError = new Error(`service worker evaluation failed: ${firstLine}`);
      if (!/chrome is not defined|Cannot find context|Execution context was destroyed|Target closed/i.test(firstLine)) throw lastError;
      await sleep(250);
    }
    throw lastError ?? new Error('service worker evaluation failed');
  };

  const reportedVersion = await workerEval('chrome.runtime.getManifest().version');
  check(reportedVersion === packageVersion, `the running extension reports version ${reportedVersion}, but package.json says ${packageVersion}`);

  const tabId = await workerEval(`(async () => {
    const url = ${JSON.stringify(pageUrl)};
    const [existing] = await chrome.tabs.query({ url });
    const tab = existing ?? await chrome.tabs.create({ url, active: true });
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const current = await chrome.tabs.get(tab.id);
      if (current.status === 'complete' && current.url === url) return current.id;
      await new Promise(done => setTimeout(done, 100));
    }
    throw new Error('the page did not finish loading: ' + url);
  })()`);
  check(Number.isSafeInteger(tabId), 'the service worker did not return a usable tab id');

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
  const action = (name, args) => driverEval(`globalThis.__dshIntegration.execute(${JSON.stringify(name)}, ${JSON.stringify(args)})`);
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

  await action('claim', { tabId });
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

  // Same-site subframe: its fill goes through the browser too, and the frame
  // path has its own read-back, so exercise it live instead of only in mocks.
  await pageEval(`(() => {
    document.body.insertAdjacentHTML('beforeend', '<iframe id="inner" src="/editors" width="900" height="1400" title="inner editors"></iframe>');
    return true;
  })()`);
  await driverEval(`(async () => {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const answer = await globalThis.__dshIntegration.command(${JSON.stringify(tabId)}, 'Runtime.evaluate', {
        expression: "document.querySelector('#inner')?.contentDocument?.readyState === 'complete'",
        returnByValue: true,
      }, new AbortController().signal);
      if (answer?.result?.value) return true;
      await new Promise(done => setTimeout(done, 100));
    }
    throw new Error('the inner frame did not load');
  })()`);
  const framedSnapshot = await action('snapshot', { tabId, maxElements: 400 });
  const framed = (framedSnapshot.elements ?? []).find(item => item.name === '普通输入框' && item.frame && item.ref);
  check(framed, 'the snapshot did not list the same-site subframe input');
  await action('fill', { tabId, ref: framed.ref, text: TEXT.frame });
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

  const before = await pageEval(`document.querySelector('#editors-result').textContent`);
  check(before === '结果：尚未提交', `the result element already changed before the click (${JSON.stringify(before)}), so the wait below would not prove anything`);

  // The framed snapshot above replaced every ref from the first one, so ask for
  // a fresh list before clicking instead of reusing a stale ref.
  const finalSnapshot = await action('snapshot', { tabId, maxElements: 400 });
  const submit = (finalSnapshot.elements ?? []).find(item => item.name === '提交' && !item.frame && item.ref);
  check(submit, 'the fresh snapshot did not list the submit button');
  try {
    await action('click', { tabId, ref: submit.ref });
  } catch (error) {
    throw new Error(`chrome_click on the submit button failed: ${error.message}`);
  }

  // The page writes its summary 120ms after the click, so chrome_wait has to see
  // the change; a wait that already matched would have returned at once.
  const waited = await action('wait', { tabId, text: expectedResult, timeoutMs: 2000 });
  check(waited && waited.gone === false, `chrome_wait reported ${JSON.stringify(waited)} instead of a visible match`);
  check(waited.waitedMs <= 2000, `chrome_wait took ${waited.waitedMs}ms, more than the 2000ms budget`);

  const predicate = `document.querySelector('#editors-result').textContent === ${JSON.stringify(expectedResult)}`;
  await action('assert', { tabId, predicate, timeoutMs: 2000 });

  const result = await pageEval(`document.querySelector('#editors-result').textContent`);
  check(result === expectedResult, `the submitted result is ${JSON.stringify(result)} instead of ${JSON.stringify(expectedResult)}`);

  console.log(`integration ok: extension ${expectedId} (v${packageVersion}) drove claim -> fill -> click -> wait -> assert through the extension page; plain, controlled, rich-text, date and subframe targets kept their text and a field that cancels typing was refused and the result appeared after ${waited.waitedMs}ms`);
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
