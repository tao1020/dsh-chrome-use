import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  compareVersions,
  evaluate,
  lagFrom,
  npmReleases,
  parseMaxLag,
  parseVersion,
  storeVersion,
  versionFromCrxUrl,
  versionsAfter,
} from '../scripts/store-version.mjs';

// Windows needs the file-system path here: URL#pathname keeps the leading slash
// (`/D:/...`), and joining that with a drive letter yields `D:\D:\...`.
const scriptPath = fileURLToPath(new URL('../scripts/store-version.mjs', import.meta.url));

test('parseVersion reads three-part versions and rejects anything else', () => {
  assert.deepEqual(parseVersion('0.20.1'), [0, 20, 1]);
  assert.deepEqual(parseVersion(' 1.2.3 '), [1, 2, 3]);
  assert.equal(parseVersion('0.20'), null);
  assert.equal(parseVersion('1.2.3-beta'), null);
  assert.equal(parseVersion(undefined), null);
});

test('compareVersions orders by major, minor, then patch', () => {
  assert.equal(compareVersions([0, 20, 1], [0, 20, 0]), 1);
  assert.equal(compareVersions([0, 19, 0], [0, 20, 0]), -1);
  assert.equal(compareVersions([1, 0, 0], [0, 99, 99]), 1);
  assert.equal(compareVersions([0, 20, 0], [0, 20, 0]), 0);
});

test('versionFromCrxUrl reads the deployed version out of the update redirect', () => {
  // The shape Chrome's update service actually returns, captured 2026-12-02.
  assert.equal(
    versionFromCrxUrl('https://clients2.googleusercontent.com/crx/blobs/ARGaeZLY/ANOBMLNJDEAHLDEFEIKJDMMNCKPHPDHC_0_20_0_0.crx'),
    '0.20.0',
  );
  assert.equal(versionFromCrxUrl('https://example.test/X_1_2_3.crx?foo=bar'), '1.2.3');
  assert.equal(versionFromCrxUrl('https://example.test/X_1_2_3.crx'), '1.2.3');
  assert.equal(versionFromCrxUrl('https://example.test/X_1_2.crx'), null);
  assert.equal(versionFromCrxUrl('https://example.test/no-version-here'), null);
  assert.equal(versionFromCrxUrl(''), null);
  assert.equal(versionFromCrxUrl(undefined), null);
});

test('evaluate passes when the store matches npm and within one release', () => {
  assert.equal(evaluate({ latest: '0.20.1', store: '0.20.1', maxLag: 1 }).status, 'ok');
  const behindOne = evaluate({ latest: '0.20.1', store: '0.20.0', maxLag: 1 });
  assert.equal(behindOne.status, 'ok');
  assert.match(behindOne.message, /within the allowed 1/);
});

test('evaluate reports a lagging store as reviewing rather than a silent pass', () => {
  const result = evaluate({ latest: '0.20.2', store: '0.20.0', maxLag: 1 });
  assert.equal(result.status, 'reviewing');
  assert.match(result.message, /0\.20\.0 is 2 release/);
  // A minor bump is one release; the old 100-per-minor encoding read this as 99.
  assert.equal(evaluate({ latest: '0.21.0', store: '0.20.0', maxLag: 1 }).status, 'ok');
});

test('evaluate fails when the store is ahead of npm', () => {
  const result = evaluate({ latest: '0.19.0', store: '0.20.0', maxLag: 1 });
  assert.equal(result.status, 'ahead');
  assert.match(result.message, /ahead/);
});

test('evaluate rejects versions it cannot parse instead of guessing', () => {
  assert.equal(evaluate({ latest: '0.20.1', store: 'unknown', maxLag: 1 }).status, 'error');
  assert.equal(evaluate({ latest: undefined, store: '0.20.1', maxLag: 1 }).status, 'error');
});

test('parseMaxLag falls back to 1 and reports a bad value instead of silencing the check', () => {
  // `lag > NaN` is always false, so a typo must not turn this into a check that
  // always passes. Anything not a non-negative integer is reported.
  assert.deepEqual(parseMaxLag(undefined), { maxLag: 1, invalid: null });
  assert.deepEqual(parseMaxLag(''), { maxLag: 1, invalid: null });
  assert.deepEqual(parseMaxLag('0'), { maxLag: 0, invalid: null });
  assert.deepEqual(parseMaxLag(' 3 '), { maxLag: 3, invalid: null });
  assert.deepEqual(parseMaxLag('abc'), { maxLag: 1, invalid: 'abc' });
  assert.deepEqual(parseMaxLag('-1'), { maxLag: 1, invalid: '-1' });
  assert.deepEqual(parseMaxLag('1.5'), { maxLag: 1, invalid: '1.5' });
});

test('evaluate refuses a maxLag that is not a non-negative integer', () => {
  assert.equal(evaluate({ latest: '0.20.1', store: '0.20.0', maxLag: NaN }).status, 'error');
  assert.equal(evaluate({ latest: '0.20.1', store: '0.20.0', maxLag: -1 }).status, 'error');
  assert.equal(evaluate({ latest: '0.20.1', store: '0.20.0', maxLag: undefined }).status, 'error');
});

test('lagFrom counts patch, minor and major releases between the two versions', () => {
  assert.equal(lagFrom([0, 20, 0], [0, 20, 2]), 2);
  assert.equal(lagFrom([0, 19, 0], [0, 20, 0]), 1);
  assert.equal(lagFrom([0, 20, 0], [0, 20, 0]), 0);
  // Counting only minor and patch made this negative, which reads as "ahead".
  assert.ok(lagFrom([0, 20, 1], [1, 0, 0]) > 1);
});

test('versionsAfter counts the releases published after the one the store serves', () => {
  const published = ['0.19.0', '0.20.0', '0.20.1', '0.21.0', '0.21.0-beta.1', 'not-a-version'];
  assert.equal(versionsAfter(published, [0, 20, 1]), 1);
  assert.equal(versionsAfter(published, [0, 19, 0]), 3);
  assert.equal(versionsAfter(published, [0, 21, 0]), 0);
  assert.equal(versionsAfter(undefined, [0, 21, 0]), 0);
});

test('evaluate counts real releases when npm publishes a minor bump', () => {
  const published = ['0.19.0', '0.20.0', '0.20.1', '0.21.0'];
  // The 0.21.0 submission is in review: one release behind is expected.
  const reviewing = evaluate({ latest: '0.21.0', store: '0.20.1', maxLag: 1, published });
  assert.equal(reviewing.status, 'ok');
  assert.match(reviewing.message, /1 release/);
  // Two unpublished releases really are a stale store.
  assert.equal(evaluate({ latest: '0.21.1', store: '0.20.1', maxLag: 1, published: [...published, '0.21.1'] }).status, 'reviewing');
});

test('a major release on npm cannot pass while the store is still on 0.x', () => {
  assert.equal(evaluate({ latest: '1.0.0', store: '0.20.1', maxLag: 1 }).status, 'reviewing');
  assert.equal(evaluate({ latest: '2.0.0', store: '1.9.9', maxLag: 100 }).status, 'reviewing');
});

// Both readers take their answers through globalThis.fetch, so a stub keeps these
// tests off the network while still exercising the real parsing and error paths.
function withFetch(responder, run) {
  const original = globalThis.fetch;
  globalThis.fetch = async url => responder(String(url));
  return Promise.resolve()
    .then(run)
    .finally(() => {
      globalThis.fetch = original;
    });
}

const redirectTo = location => ({ status: 302, ok: false, headers: new Map([['location', location]]), text: async () => '' });
const body = (status, text) => ({ status, ok: status === 200, headers: new Map(), text: async () => text });

test('npmReleases reads dist-tags.latest and the published list, and reports the step it failed in', async () => {
  await withFetch(
    () => ({ status: 200, ok: true, json: async () => ({ 'dist-tags': { latest: '0.20.1' }, versions: { '0.20.0': {}, '0.20.1': {} } }) }),
    async () => assert.deepEqual(await npmReleases(), { latest: '0.20.1', published: ['0.20.0', '0.20.1'] }),
  );
  await withFetch(
    () => ({ status: 503, ok: false }),
    async () => await assert.rejects(npmReleases(), /answered 503/),
  );
  await withFetch(
    () => {
      const error = new TypeError('fetch failed');
      error.cause = { code: 'UND_ERR_CONNECT_TIMEOUT' };
      throw error;
    },
    async () => {
      const error = await npmReleases().catch(caught => caught);
      assert.equal(error.step, 'npm', 'the failing step must be identifiable');
      assert.equal(error.cause.code, 'UND_ERR_CONNECT_TIMEOUT');
    },
  );
});

test('storeVersion reads the redirect, falls back to the XML, and fails loudly otherwise', async () => {
  await withFetch(
    () => redirectTo('https://clients2.googleusercontent.com/crx/blobs/x/ANOB_0_20_0_0.crx'),
    async () => assert.equal(await storeVersion(), '0.20.0'),
  );
  // A redirect with no version in it must not be guessed from something else.
  await withFetch(
    () => redirectTo('https://clients2.googleusercontent.com/crx/blobs/x/nothing-here'),
    async () => assert.equal(await storeVersion().catch(() => null), null),
  );
  // The update service sometimes answers 200 with XML instead of redirecting.
  await withFetch(
    () => body(200, '<?xml version="1.0"?><gupdate><app><updatecheck codebase="https://x/E_0_21_0_0.crx" version="0.21.0"/></app></gupdate>'),
    async () => assert.equal(await storeVersion(), '0.21.0'),
  );
  await withFetch(
    () => body(200, '<?xml version="1.0"?><gupdate><app><updatecheck status="error"/></app></gupdate>'),
    async () => await assert.rejects(storeVersion(), /does not know/),
  );
  await withFetch(
    () => body(200, '<html>consent page</html>'),
    async () => await assert.rejects(storeVersion(), /without a CRX redirect/),
  );
  await withFetch(
    () => body(404, ''),
    async () => await assert.rejects(storeVersion(), /answered 404/),
  );
});

test('the CLI is syntax-valid and cannot pass silently on a failed read', () => {
  const syntax = spawnSync(process.execPath, ['--check', scriptPath], { stdio: 'pipe' });
  assert.equal(syntax.status, 0, String(syntax.stderr));
  // Only --local may exit 0 without a store reading; every other path that
  // cannot read a version must exit non-zero, so CI never reports success blind.
  const offline = spawnSync(process.execPath, [scriptPath], {
    stdio: 'pipe',
    // A proxy pointing at a closed port makes both fetches fail fast and
    // deterministically. NODE_USE_ENV_PROXY is required because Node ignores
    // HTTPS_PROXY by itself; without it the child goes direct and a CI runner
    // that can reach Google would pass, which is exactly what this test guards.
    env: { ...process.env, NODE_USE_ENV_PROXY: '1', HTTPS_PROXY: 'http://127.0.0.1:1', HTTP_PROXY: 'http://127.0.0.1:1', NO_PROXY: '', no_proxy: '' },
    timeout: 60000,
  });
  assert.notEqual(offline.status, 0, `an unreadable store must fail the check, got exit ${offline.status}: ${offline.stderr}`);
  assert.match(String(offline.stderr), /check-store-version: (npm|store): /);
});

test('the CLI prints the local version and stops without any network access', () => {
  // The documented escape hatch for a machine that cannot reach Google: a
  // closed proxy port would fail instantly if this path made a request.
  const local = spawnSync(process.execPath, [scriptPath, '--local'], {
    stdio: 'pipe',
    env: { ...process.env, NODE_USE_ENV_PROXY: '1', HTTPS_PROXY: 'http://127.0.0.1:1', HTTP_PROXY: 'http://127.0.0.1:1', NO_PROXY: '', no_proxy: '' },
    timeout: 60000,
  });
  assert.equal(local.status, 0, `--local must not depend on the network: ${local.stderr}`);
  assert.match(String(local.stdout), /^local \d+\.\d+\.\d+\s*$/);
});
