#!/usr/bin/env node
// Loads the unpacked extension in a real Chrome and checks that its background
// service worker starts and reports the version this package declares.
//
// How the extension gets installed depends on the browser version, and that
// choice changes the launch flags, so the version is read with `--version`
// before the browser starts (/json/version only exists once it is running):
//   - 136 and older: --load-extension, because 137 dropped that flag from
//     branded builds and old builds have no DevTools Extensions domain;
//   - 137 and newer: the Extensions domain behind
//     --enable-unsafe-extension-debugging.
// Nothing touches the user's profile: every run uses a throwaway --user-data-dir.
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const extension = join(root, 'extension');
const version = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).version;

// The last Chrome that still honours --load-extension in branded builds.
const LAST_LEGACY_MAJOR = 136;

// Chrome derives an unpacked extension's id from its absolute path: the first
// 32 hex digits of the SHA-256, each hex digit shifted into a-p.
const expectedId = createHash('sha256').update(extension).digest('hex').slice(0, 32)
  .split('')
  .map(digit => String.fromCharCode(97 + parseInt(digit, 16)))
  .join('');

const candidates = [
  process.env.CHROME_BIN,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
];
let binary = null;
for (const candidate of candidates) {
  if (!candidate) continue;
  try {
    await readFile(candidate);
    binary = candidate;
    break;
  } catch {
    // try the next well-known location
  }
}
if (!binary) {
  console.error('smoke: no Chrome binary found; set CHROME_BIN');
  process.exit(2);
}

let major;
try {
  const { stdout } = await execFileAsync(binary, ['--version'], { timeout: 20000 });
  major = Number(/(\d+)\.\d+\.\d+\.\d+/.exec(stdout)?.[1]);
} catch (error) {
  console.error(`smoke: could not run \`${binary} --version\`: ${error.message}`);
  process.exit(2);
}
if (!Number.isInteger(major)) {
  console.error(`smoke: could not parse a version number out of \`${binary} --version\``);
  process.exit(2);
}
const legacy = major <= LAST_LEGACY_MAJOR;
console.log(`smoke: Chrome ${major} -> ${legacy ? '--load-extension' : 'Extensions domain'}`);

const profile = await mkdtemp(join(tmpdir(), 'dsh-chrome-smoke-'));
const port = 9300 + Math.floor(Math.random() * 200);
const chrome = spawn(binary, [
  '--headless=new',
  `--remote-debugging-port=${port}`,
  `--user-data-dir=${profile}`,
  ...(legacy
    ? [`--load-extension=${extension}`]
    : ['--enable-unsafe-extension-debugging']),
  '--no-first-run',
  '--no-default-browser-check',
  'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] });

// Chrome reports startup failures and refused manifests on stderr. Keeping the
// tail lets a failed run say which stage broke instead of only timing out.
const chromeLog = [];
let stderrBuffer = '';
chrome.stderr.setEncoding('utf8');
chrome.stderr.on('data', chunk => {
  const lines = (stderrBuffer + chunk).split('\n');
  stderrBuffer = lines.pop();
  for (const line of lines) if (line.trim()) chromeLog.push(line.trim());
  if (chromeLog.length > 40) chromeLog.splice(0, chromeLog.length - 40);
});
let exited = null;
chrome.on('exit', (code, signal) => { exited = { code, signal }; });

function stderrTail() {
  return chromeLog.length ? `\nChrome wrote:\n${chromeLog.slice(-12).join('\n')}` : '';
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function browserSocket() {
  // A shared runner can take far longer than a laptop to open the endpoint: one
  // run lost this race by 4 ms at 20 s, so wait long enough for a slow start
  // while still failing on a real hang instead of blocking the job.
  const started = Date.now();
  const deadline = started + 60000;
  while (Date.now() < deadline) {
    if (exited) {
      throw new Error(`Chrome exited before opening a debugger endpoint (code ${exited.code}, signal ${exited.signal})${stderrTail()}`);
    }
    try {
      const info = await (await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(2000) })).json();
      if (info.webSocketDebuggerUrl) return info.webSocketDebuggerUrl;
    } catch {
      // Chrome is still starting
    }
    await sleep(200);
  }
  throw new Error(`Chrome did not expose a debugger endpoint on port ${port} after ${Date.now() - started}ms${stderrTail()}`);
}

function connect(url) {
  return new Promise((resolve, reject) => {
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
    socket.onerror = reject;
    socket.onopen = () => resolve({
      send: (method, params = {}) => new Promise((res, rej) => {
        const id = ++nextId;
        pending.set(id, { resolve: res, reject: rej });
        socket.send(JSON.stringify({ id, method, params }));
      }),
      close: () => socket.close(),
    });
  });
}

// --load-extension reports nothing back and Chrome keeps manifest rejections out
// of stderr, so its own diagnostics page is the only way to tell "never
// installed" apart from "installed, worker broke".
async function legacyInstalled(browser) {
  const { targetId } = await browser.send('Target.createTarget', { url: 'chrome://extensions-internals' });
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    await sleep(250);
    let page;
    try {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2000) })).json();
      page = targets.find(target => target.id === targetId);
    } catch {
      continue;
    }
    if (!page?.webSocketDebuggerUrl) continue;
    const view = await connect(page.webSocketDebuggerUrl).catch(() => null);
    if (!view) continue;
    try {
      const answer = await view.send('Runtime.evaluate', { expression: 'document.body ? document.body.innerText : ""', returnByValue: true });
      const body = String(answer?.result?.value ?? '');
      if (body.includes(`"id": "${expectedId}"`)) return true;
      // The page fills in asynchronously; a rendered list always carries the
      // component extensions, so their absence means "not rendered yet".
      if (body.includes('"manifest_version"')) return false;
    } catch {
      // page still loading
    } finally {
      view.close();
    }
  }
  throw new Error('could not read chrome://extensions-internals to tell whether the extension installed');
}

let service;
try {
  service = await connect(await browserSocket());

  if (!legacy) {
    let loaded;
    try {
      loaded = await service.send('Extensions.loadUnpacked', { path: extension });
    } catch (error) {
      throw new Error(`the extension failed to install: ${error.message}`);
    }
    if (loaded.id !== expectedId) {
      throw new Error(`Chrome reports extension id ${loaded.id}, but the path implies ${expectedId}`);
    }
  }

  // A freshly installed extension registers its worker a moment later, and the
  // worker's execution context can still be restarting when the target shows up,
  // so the version check is retried instead of trusting the first evaluate.
  let reported = null;
  let sawWorker = false;
  let lastError = 'the background service worker never started';
  for (let attempt = 0; attempt < 40 && reported !== version; attempt += 1) {
    await sleep(250);
    let targets;
    try {
      targets = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2000) })).json();
    } catch {
      continue;
    }
    const worker = targets.find(target => target.type === 'service_worker' && String(target.url).startsWith(`chrome-extension://${expectedId}/`));
    if (!worker) continue;
    sawWorker = true;
    const workerService = await connect(worker.webSocketDebuggerUrl).catch(() => null);
    if (!workerService) continue;
    try {
      const answer = await workerService.send('Runtime.evaluate', { expression: 'chrome.runtime.getManifest().version', returnByValue: true });
      if (answer?.exceptionDetails) lastError = String(answer.exceptionDetails.exception?.description ?? 'evaluate failed');
      else reported = answer?.result?.value ?? null;
      if (typeof reported === 'string' && reported !== version) {
        throw new Error(`the running extension reports version ${reported}, but package.json says ${version}`);
      }
    } catch (error) {
      if (/package\.json says/.test(error.message)) throw error;
      lastError = error.message;
    } finally {
      workerService.close();
    }
  }
  if (reported !== version) {
    if (legacy && !sawWorker) {
      const installed = await legacyInstalled(service);
      if (!installed) {
        throw new Error(`the extension failed to install: ${expectedId} is not listed in chrome://extensions-internals after --load-extension=${extension}`);
      }
      throw new Error(`the extension installed but its service worker never started (last: ${lastError})`);
    }
    throw new Error(`the background service worker did not report version ${version} (last: ${lastError})`);
  }
  console.log(`smoke ok: extension ${expectedId} loaded, service worker started, version ${version}`);
} catch (error) {
  // A smoke failure is a diagnosis, not a stack trace; exitCode keeps the
  // cleanup below running so no Chrome process is left behind.
  console.error(`smoke: ${error.message}`);
  process.exitCode = 1;
} finally {
  service?.close();
  chrome.kill('SIGKILL');
  await rm(profile, { recursive: true, force: true }).catch(() => {});
}
