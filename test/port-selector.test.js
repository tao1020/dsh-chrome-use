import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Bridge } from '../src/bridge.js';
import { bridgeOptions } from '../src/index.js';
import { isValidPort, portStateDir, readPreferredPort, writePreferredPort, preferencePath } from '../src/port-selector.js';

async function freePort() {
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function occupy(t, port = 0) {
  const server = createServer();
  await new Promise(resolve => server.listen(port, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return server.address().port;
}

test('a bridge port must be in range and is never the fixture port', () => {
  assert.equal(isValidPort(1024), true);
  assert.equal(isValidPort(18791), true);
  assert.equal(isValidPort(18792), false);
  assert.equal(isValidPort(1023), false);
  assert.equal(isValidPort(65535), true);
  assert.equal(isValidPort(65536), false);
  assert.equal(isValidPort('18793'), false);
});

test('the effective port selects the pairing directory; 18791 keeps the legacy path', () => {
  assert.equal(portStateDir(join('/base'), 18791), join('/base'));
  assert.equal(portStateDir(join('/base'), 18793), join('/base', 'port-18793'));
});

test('port.json round-trips, ignores invalid content, and validates the port', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-chrome-use-port-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = preferencePath(dir);
  assert.equal(await readPreferredPort(file), undefined);
  await writePreferredPort(file, 18793);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { port: 18793 });
  assert.equal(await readPreferredPort(file), 18793);
  await writeFile(file, '{bad json');
  assert.equal(await readPreferredPort(file), undefined);
  await writeFile(file, JSON.stringify({ port: 18792 }));
  assert.equal(await readPreferredPort(file), undefined);
  await writeFile(file, JSON.stringify({ port: 80 }));
  assert.equal(await readPreferredPort(file), undefined);
  await assert.rejects(writePreferredPort(file, 18792), /INVALID_PORT/);
});

test('the remembered port is reused and never rewritten to a neighbour', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-chrome-use-fixed-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const port = await freePort();
  await writePreferredPort(preferencePath(dir), port);
  const bridge = new Bridge({ auto: true, baseStateDir: dir });
  await bridge.start();
  t.after(() => bridge.stop());
  assert.equal(bridge.port, port);
  assert.equal(bridge.status().port, port);
  assert.deepEqual(JSON.parse(await readFile(preferencePath(dir), 'utf8')), { port });
  const paired = bridge.pair();
  assert.equal(paired.port, port);
  assert.equal(paired.pairingCode.length, 8);
  assert.equal(bridge.stateDir, join(dir, `port-${port}`));
});

test('an occupied fixed port is retried, then fails without moving to another port', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-chrome-use-busy-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const blocked = await occupy(t);
  await writePreferredPort(preferencePath(dir), blocked);
  const bridge = new Bridge({ auto: true, baseStateDir: dir, bindAttempts: 2, bindRetryDelayMs: 20 });
  await assert.rejects(bridge.start(), new RegExp(`Port ${blocked} is fixed for this Harness`));
  assert.equal(bridge.port, undefined);
  assert.deepEqual(JSON.parse(await readFile(preferencePath(dir), 'utf8')), { port: blocked });
});

test('a retry keeps the same port when the previous incumbent lets go', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-chrome-use-release-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const port = await freePort();
  await writePreferredPort(preferencePath(dir), port);
  const incumbent = createServer();
  await new Promise(resolve => incumbent.listen(port, '127.0.0.1', resolve));
  const bridge = new Bridge({ auto: true, baseStateDir: dir, bindAttempts: 40, bindRetryDelayMs: 50 });
  setTimeout(() => incumbent.close(), 150);
  await bridge.start();
  t.after(() => bridge.stop());
  assert.equal(bridge.port, port);
});

test('explicit port options stay strict and do not select a preferred fallback', () => {
  assert.deepEqual(bridgeOptions({}, '/base'), { auto: true, baseStateDir: '/base' });
  assert.deepEqual(bridgeOptions({ DSH_CHROME_USE_PORT: '18793' }, '/base'), { port: 18793, baseStateDir: '/base' });
  assert.deepEqual(bridgeOptions({ DSH_CHROME_USE_PORT: '  ' }, '/base'), { auto: true, baseStateDir: '/base' });
  assert.throws(() => bridgeOptions({ DSH_CHROME_USE_PORT: '0' }, '/base'), /INVALID_PORT/);
  assert.deepEqual(bridgeOptions({ DSH_CHROME_USE_NAME: ' Codex ' }, '/base'), { auto: true, baseStateDir: '/base', name: 'Codex' });
  assert.deepEqual(bridgeOptions({ DSH_CHROME_USE_NAME: '   ' }, '/base'), { auto: true, baseStateDir: '/base' });
  assert.deepEqual(bridgeOptions({ DSH_CHROME_USE_PORT: '18793', DSH_CHROME_USE_NAME: 'x'.repeat(50) }, '/base'), { port: 18793, baseStateDir: '/base', name: 'x'.repeat(40) });
});

test('an explicit port uses the effective port directory and does not write port.json', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-chrome-use-explicit-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const port = await freePort();
  const bridge = new Bridge({ port, baseStateDir: dir });
  await bridge.start();
  t.after(() => bridge.stop());
  assert.equal(bridge.port, port);
  assert.equal(bridge.stateDir, join(dir, `port-${port}`));
  await assert.rejects(readFile(preferencePath(dir), 'utf8'), /ENOENT/);
});
