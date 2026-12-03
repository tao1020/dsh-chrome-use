#!/usr/bin/env node
// Compares the version npm serves as `latest` with the version the Chrome Web
// Store actually hands out, so a fix that ships to npm but never reaches the
// store (or vice versa) shows up as a failing check instead of a user report.
//
// The store side is read from Chrome's own update service, which is what a
// user's browser asks when it looks for an update. It answers with a redirect
// to the CRX itself and encodes the deployed version in that filename
// (`..._0_20_0_0.crx`), which is the only publicly readable signal; the
// developer API cannot report review state for an upload-scoped token.
//
// `--local` only prints the two versions and always succeeds; use it on a
// network that cannot reach Google, and keep the exiting form in CI.
import { fileURLToPath } from 'node:url';
import { basename, resolve as resolvePath } from 'node:path';
import { realpathSync } from 'node:fs';

const STORE_ID = process.env.DSH_CHROME_USE_STORE_ID ?? 'anobmlnjdeahldefeikjdmmnckphpdhc';
const UPDATE_URL = 'https://clients2.google.com/service/update2/crx';
const PROD_VERSION = process.env.DSH_CHROME_USE_PROD_VERSION ?? '148.0.0.0';
const TIMEOUT_MS = 30000;

export function parseVersion(text) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(text ?? '').trim());
  if (!match) return null;
  return match.slice(1).map(Number);
}

export function compareVersions(a, b) {
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const left = a[index] ?? 0;
    const right = b[index] ?? 0;
    if (left !== right) return left < right ? -1 : 1;
  }
  return 0;
}

// Releases between two versions when only the two numbers are known: a major
// bump counts 1000, a minor bump 1, and patches within one minor 1 each. A minor
// bump used to count 100, so 0.20.1 -> 0.21.0 read as 99 releases behind and
// failed the check on exactly the case it exists for: a fresh minor in review.
export function lagFrom(store, latest) {
  if (latest[0] !== store[0]) return (latest[0] - store[0]) * 1000;
  if (latest[1] !== store[1]) return latest[1] - store[1];
  return latest[2] - store[2];
}

// With npm's full version list, count the releases published after the one the
// store serves: that is what the threshold is about, and it stays right when a
// release skips several patches or numbers a minor bump without a release.
export function versionsAfter(published, store) {
  return (published ?? []).filter(version => {
    const parts = parseVersion(version);
    return parts !== null && compareVersions(parts, store) > 0;
  }).length;
}

// The update service names the CRX after the extension id and the deployed
// version, with each version part joined by `_` (`..._0_20_0_0.crx`).
export function versionFromCrxUrl(url) {
  const match = /_(\d+(?:_\d+)*)\.crx(?:[?#]|$)/i.exec(String(url ?? ''));
  if (!match) return null;
  const parts = match[1].split('_').map(Number);
  if (parts.length < 3 || parts.some(part => !Number.isSafeInteger(part))) return null;
  return parts.slice(0, 3).join('.');
}

// A mis-typed threshold must not silently disable the check: `lag > NaN` is
// always false, which would report success for any gap. Anything that is not a
// non-negative integer falls back to the default and says so on stderr.
export function parseMaxLag(raw) {
  if (raw === undefined || raw === '') return { maxLag: 1, invalid: null };
  const trimmed = String(raw).trim();
  if (/^\d+$/.test(trimmed)) return { maxLag: Number(trimmed), invalid: null };
  return { maxLag: 1, invalid: trimmed };
}

export function evaluate({ latest, store, maxLag, published }) {
  const latestParts = parseVersion(latest);
  const storeParts = parseVersion(store);
  if (!latestParts || !storeParts) return { status: 'error', message: `unparseable version: npm ${latest}, store ${store}` };
  if (!Number.isSafeInteger(maxLag) || maxLag < 0) return { status: 'error', message: `unusable maxLag ${maxLag}` };
  const order = compareVersions(storeParts, latestParts);
  if (order > 0) return { status: 'ahead', message: `store ${store} is ahead of npm latest ${latest}; publish npm first` };
  if (order === 0) return { status: 'ok', message: `store and npm are both ${latest}` };
  const lag = Array.isArray(published) ? versionsAfter(published, storeParts) : lagFrom(storeParts, latestParts);
  if (lag > maxLag) return { status: 'reviewing', message: `store ${store} is ${lag} release(s) behind npm latest ${latest} (allowed ${maxLag}); the submission is probably still in review or the store upload was never run` };
  return { status: 'ok', message: `store is ${lag} release(s) behind npm latest ${latest}, within the allowed ${maxLag}` };
}

// The registry answers the whole packument anyway, so read the published list
// from it: it is what turns "how far behind" into a count of real releases.
export async function npmReleases() {
  let response;
  try {
    response = await fetch('https://registry.npmjs.org/dsh-chrome-use', { signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (error) {
    error.step = 'npm';
    throw error;
  }
  if (!response.ok) throw new Error(`registry.npmjs.org answered ${response.status}`);
  const body = await response.json();
  const latest = body['dist-tags']?.latest;
  if (!latest) throw new Error('registry.npmjs.org returned no dist-tags.latest');
  return { latest, published: Object.keys(body.versions ?? {}) };
}

// Ask the update service the way a browser does, then read the version out of
// the Location header without downloading the CRX body.
export async function storeVersion() {
  const query = new URLSearchParams({
    response: 'redirect',
    prodversion: PROD_VERSION,
    acceptformat: 'crx2,crx3',
    x: `id=${STORE_ID}&uc`,
  });
  let response;
  try {
    response = await fetch(`${UPDATE_URL}?${query}`, { signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'manual' });
  } catch (error) {
    error.step = 'store';
    throw error;
  }
  const location = response.headers.get('location') ?? '';
  const version = location ? versionFromCrxUrl(location) : null;
  if (version) return version;
  // A non-redirect answer means the item is unknown to the store, which the
  // XML body states as `status="error"`; anything else is a real failure.
  if (response.status === 200) {
    const xml = await response.text();
    if (/status="error"/.test(xml)) throw new Error(`the store does not know ${STORE_ID}: ${xml.slice(0, 200)}`);
    // Not every answer is a redirect; the XML carries the same two facts in
    // `codebase` and `version`, so read it rather than fail on a format change.
    const declared = /<updatecheck[^>]*\bversion="(\d+(?:\.\d+)*)"/.exec(xml);
    const fromCodebase = versionFromCrxUrl(/<updatecheck[^>]*\bcodebase="([^"]*)"/.exec(xml)?.[1]);
    if (declared && parseVersion(declared[1])) return declared[1];
    if (fromCodebase) return fromCodebase;
    throw new Error(`the update service answered without a CRX redirect: ${xml.slice(0, 200)}`);
  }
  throw new Error(`the update service answered ${response.status}${location ? ` with an unusable Location: ${location.slice(0, 160)}` : ''}`);
}

async function localVersion() {
  const { readFile } = await import('node:fs/promises');
  return JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version;
}

// Node's fetch ignores HTTP(S)_PROXY on its own. A laptop that reaches Google
// only through a proxy would otherwise fail here with UND_ERR_CONNECT_TIMEOUT,
// which looks the same as "Google is down". CI has direct access and no proxy
// variable, so this only changes behaviour where someone asked for a proxy.
async function useProxyFromEnvironment() {
  const proxy = process.env.HTTPS_PROXY ?? process.env.https_proxy ?? process.env.HTTP_PROXY ?? process.env.http_proxy;
  if (!proxy || typeof process.env.UNDICI_NO_PROXY === 'string') return;
  try {
    const { ProxyAgent, setGlobalDispatcher } = await import('undici');
    setGlobalDispatcher(new ProxyAgent(proxy));
  } catch {
    // Direct access still works on CI. On a laptop behind a proxy this is the
    // difference between "Google is down" and "we never used the proxy", so say
    // it out loud instead of failing later with a bare `fetch failed`.
    console.error(`check-store-version: HTTPS_PROXY is set but undici is unavailable; ignoring the proxy`);
  }
}

// Run only when executed directly, not when a test imports the helpers. Windows
// needs fileURLToPath here because URL#pathname keeps a leading slash
// (`/D:/repo/...`), so comparing it with import.meta.url never matches.
// Ninja-generated build directories symlink this file, so compare real paths
// too; a bare false would skip every check below and still exit 0.
function isEntryPoint() {
  const invoked = process.argv[1];
  if (!invoked) return false;
  const here = fileURLToPath(import.meta.url);
  if (here === resolvePath(invoked)) return true;
  try {
    return realpathSync(here) === realpathSync(invoked);
  } catch {
    return false;
  }
}
const isMain = isEntryPoint();
// `node --test` puts the test file in argv[1] while importing us, so only a run
// aimed at this very file can indicate a broken guard. Report that instead of
// exiting 0 and letting a release step believe the check ran.
if (!isMain && process.argv[1] && basename(process.argv[1]) === basename(fileURLToPath(import.meta.url))) {
  console.error(`check-store-version: ${process.argv[1]} was invoked but is not this script; refusing to report success`);
  process.exit(1);
}
if (isMain) {
  try {
    if (process.argv.includes('--local')) {
      console.log(`local ${await localVersion()}`);
      process.exit(0);
    }
    await useProxyFromEnvironment();
    const [releases, store, local] = await Promise.all([npmReleases(), storeVersion(), localVersion()]);
    const { latest, published } = releases;
    console.log(`npm latest ${latest} · store deployed ${store} · local ${local}`);
    const { maxLag, invalid } = parseMaxLag(process.env.DSH_CHROME_USE_STORE_MAX_LAG);
    if (invalid !== null) console.error(`check-store-version: DSH_CHROME_USE_STORE_MAX_LAG=${JSON.stringify(invalid)} is not a non-negative integer; using ${maxLag}`);
    const result = evaluate({ latest, store, maxLag, published });
    if (result.status === 'ok') console.log(result.message);
    else {
      console.error(result.message);
      process.exit(1);
    }
  } catch (error) {
    // `fetch failed` alone hides whether npm or Google was the unreachable one
    // and whether the cause was a timeout, DNS or the proxy.
    const cause = error.cause?.code ?? error.cause?.message;
    const label = error.step ? `${error.step}: ` : '';
    console.error(`check-store-version: ${label}${error.message}${cause ? ` (${cause})` : ''}`);
    process.exit(1);
  }
}
