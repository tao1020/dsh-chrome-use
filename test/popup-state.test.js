import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { popupState, connectionRow } from '../extension/popup-state.js';

async function loadMessages(locale) {
  return JSON.parse(await readFile(new URL(`../extension/_locales/${locale}/messages.json`, import.meta.url), 'utf8'));
}
function translator(catalog) {
  return (key, substitutions) => {
    const template = catalog[key]?.message;
    if (!template) return key;
    const values = Array.isArray(substitutions) ? substitutions : substitutions === undefined ? [] : [substitutions];
    return template.replace(/\$(\d)/g, (match, index) => values[Number(index) - 1] ?? match);
  };
}
const tZh = translator(await loadMessages('zh_CN'));
const tEn = translator(await loadMessages('en'));

test('connected popup lists each connected port', () => {
  const show = popupState({ connections: [{ port: 18791, connected: true, version: '0.6.7' }, { port: 18793, connected: false }] }, tZh);
  assert.equal(show.connected, true);
  assert.equal(show.paired, true);
  assert.equal(show.connectedCount, 1);
  assert.equal(show.statusText, '已连接 1 个 Harness');
  assert.deepEqual(show.connections.map(row => row.port), [18791, 18793]);
  assert.equal(show.connections[0].canConnect, false);
  assert.equal(show.connections[1].canConnect, true);
  assert.equal(show.connections[0].title, '端口 18791');
  assert.equal(show.connections[0].meta, '已连接 · 0.6.7');
});

test('saved but disconnected popup keeps the pairing form and offers Connect', () => {
  const show = popupState({ connections: [{ port: 18793, connected: false, }], reconnecting: true }, tZh);
  assert.equal(show.connected, false);
  assert.equal(show.paired, true);
  assert.equal(show.reconnecting, true);
  assert.equal(show.statusText, '已配对，正在等待本机 Harness');
  assert.equal(show.connections[0].canConnect, true);
});

test('unpaired popup starts from an empty connection list', () => {
  const show = popupState({ connections: [] }, tZh);
  assert.equal(show.connected, false);
  assert.equal(show.paired, false);
  assert.equal(show.statusText, '尚未配对');
  assert.deepEqual(show.connections, []);
});

test('a named harness replaces the bare port in the row title', () => {
  const row = connectionRow({ port: 18793, connected: true, version: '0.9.0', name: 'Codex' }, tZh);
  assert.equal(row.title, 'Codex · 18793');
  assert.equal(row.meta, '已连接 · 0.9.0');
  assert.equal(row.error, '');
});

test('a failed connection keeps the error behind the icon without hiding Connect', () => {
  const row = connectionRow({ port: 18793, connected: false, error: 'Connection to port 18793 timed out.' }, tZh);
  assert.equal(row.state, 'error');
  assert.equal(row.canConnect, true);
  assert.equal(row.title, '端口 18793');
  assert.equal(row.meta, '未连接');
  assert.match(row.error, /timed out/);
  assert.match(row.hint, /Harness 可能已离线/);
});

test('a remote host is visible even when the harness has no name', () => {
  assert.equal(connectionRow({ port: 18791, host: '192.168.1.20', name: null }, tZh).title, '192.168.1.20:18791');
  assert.equal(connectionRow({ port: 18791, host: '192.168.1.20', name: 'mac' }, tZh).title, 'mac · 192.168.1.20:18791');
  assert.equal(connectionRow({ port: 18791, host: '::1', name: 'mac' }, tZh).title, 'mac · [::1]:18791');
  assert.equal(connectionRow({ port: 18791, host: 'fd12::10' }, tZh).title, '[fd12::10]:18791');
  assert.equal(connectionRow({ port: 18791, host: 'localhost' }, tZh).title, '端口 18791');
  // The row hands its address to the Connect button, so that button dials the
  // machine this row was paired with instead of the global default.
  assert.equal(connectionRow({ port: 18791, host: '192.168.1.20' }, tZh).host, '192.168.1.20');
  assert.equal(connectionRow({ port: 18791 }, tZh).host, null);
});

test('english locale renders status and rows from the English catalog', () => {
  const show = popupState({ connections: [{ port: 18791, connected: true, version: '0.6.7' }, { port: 18793, connected: false, error: 'Connection to port 18793 timed out.' }] }, tEn);
  assert.equal(show.statusText, 'Connected to 1 Harness');
  assert.equal(show.connections[0].title, 'Port 18791');
  assert.equal(show.connections[0].meta, 'Connected · 0.6.7');
  assert.equal(show.connections[1].title, 'Port 18793');
  assert.equal(show.connections[1].meta, 'Disconnected');
  assert.equal(show.connections[1].hint, 'Harness may be offline or not running yet.');
});
