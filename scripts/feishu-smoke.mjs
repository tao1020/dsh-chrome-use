#!/usr/bin/env node
// node scripts/feishu-smoke.mjs — synthetic DOM only, no extension or system clipboard.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { on, once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { feishuEditPage } from '../extension/feishu-edit-page.js';
import { feishuFlowPage } from '../extension/feishu-flow-page.js';
import { feishuPageEntry } from '../extension/feishu.js';
import { verifyFeishuEdit } from '../extension/feishu-edit.js';
import { renderFeishuMarkdown } from '../extension/feishu-markdown.js';

const fixture = `<!doctype html><meta charset="utf-8">
<div data-save-status="saved">Status</div>
<div class="page-main-item editor"><div class="editor-container" contenteditable="true">
  <div data-block-id="a" data-record-id="r1" data-block-type="paragraph"><div class="ace-line">Before</div></div>
  <div data-block-id="b" data-record-id="r2" data-block-type="paragraph"><div class="ace-line">Old</div></div>
</div></div>
<div id="workspace-personal-tree" data-root-drag-id="PERSONAL">
  <div class="personal-tree-trigger-group"><button class="workspace-area-root-create-btn">+</button></div>
  <div class="workspace-tree-view-node" data-node-uid="rootNodeId=PERSONAL&amp;level=1&amp;wikiToken=local">Root</div>
  <div class="workspace-tree-view-node" data-node-uid="rootNodeId=PERSONAL&amp;level=2&amp;wikiToken=nested">Child</div>
</div>
<div role="menu" hidden><button role="menuitem">Docs</button></div>
<script>
  const events = [], indicator = document.querySelector('[data-save-status]');
  const lines = document.querySelectorAll('.ace-line');
  let ignore = false, creates = 0;
  document.querySelector('button').onclick = () => { document.querySelector('[role=menu]').hidden = false; };
  document.querySelector('[role=menuitem]').onclick = () => { creates++; };
  document.addEventListener('paste', event => {
    const range = getSelection().getRangeAt(0);
    const plain = event.clipboardData.getData('text/plain');
    events.push([event instanceof ClipboardEvent, event.target === lines[1], range.toString(),
      range.collapsed, plain, event.clipboardData.getData('text/html')]);
    if (ignore) return;
    event.preventDefault();
    range.deleteContents();
    range.insertNode(document.createTextNode(plain));
    indicator.dataset.saveStatus = 'saving';
    setTimeout(() => { indicator.dataset.saveStatus = 'saved'; }, 30);
  });
</script>`;

async function exercise(cdp, url) {
  const { targetId } = await cdp('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true });
  const page = (method, params) => cdp(method, params, sessionId);
  async function evaluate(expression, contextId) {
    const { result, exceptionDetails } = await page('Runtime.evaluate', {
      expression, contextId, returnByValue: true, awaitPromise: true,
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }
  await page('Page.enable');
  const loaded = on(socket, 'message', { signal: AbortSignal.timeout(8000) });
  const { frameId, errorText } = await page('Page.navigate', { url });
  assert.equal(errorText, undefined);
  for await (const [event] of loaded) {
    const msg = JSON.parse(event.data);
    if (msg.sessionId === sessionId && msg.method === 'Page.loadEventFired') break;
  }
  await page('Page.bringToFront');
  assert.equal(await evaluate('location.href'), url);
  const { executionContextId } = await page('Page.createIsolatedWorld', { frameId, worldName: 'smoke' });
  const edit = (step, args = {}) => evaluate(`(${feishuEditPage})(${JSON.stringify({ url, step, ...args })})`, executionContextId);
  const target = { id: 'b', record: 'r2', previous: 'r1', next: null, text: 'Old' };
  const probe = async () => {
    const { stamp } = await edit('probe', { target });
    assert.ok(stamp, 'expected an editable block');
    return { target, stamp, text: 'New', html: '<p>New</p>' };
  };

  const stale = await probe();
  await evaluate(`lines[0].textContent = 'Changed'`);
  assert.deepEqual(await edit('replace', stale), { blocked: 'block_changed', sent: false });
  assert.deepEqual(await evaluate('events'), []);

  for (const step of ['replace', 'append']) {
    const result = await edit(step, await probe());
    assert.ok(result.sent && result.handled && result.saved, JSON.stringify(result));
    target.text = step === 'replace' ? 'New' : 'New\nNew';
    assert.equal(await evaluate('lines[1].textContent'), target.text);
  }
  assert.deepEqual(await evaluate('events'), [
    [true, true, 'Old', false, 'New', '<p>New</p>'],
    [true, true, '', true, '\nNew', '<p><br></p><p>New</p>'],
  ]);

  await evaluate('ignore = true');
  const ignored = await edit('append', await probe());
  assert.deepEqual([ignored.sent, ignored.handled, ignored.saved], [true, false, false]);
  assert.deepEqual(await evaluate('[events.length, lines[1].textContent]'), [3, target.text]);

  assert.deepEqual(await edit('home'), { ready: true });
  assert.deepEqual(await edit('menu'), { ready: true });
  assert.deepEqual(await edit('create'), { sent: true, tokens: ['local'] });
  assert.equal(await evaluate('creates'), 1);

  // A second fixture state exercises title/body focus and the independent
  // readback, not just the return value of the synthetic paste handler.
  await evaluate(`{
    ignore = false;
    const root = document.querySelector('.editor-container');
    const title = document.createElement('div');
    title.className = 'page-title';
    title.contentEditable = 'true';
    const line = document.createElement('div');
    line.className = 'ace-line';
    line.append(document.createElement('br'));
    title.append(line);
    root.before(title);
    lines[0].parentElement.remove();
    lines[1].replaceChildren(document.createElement('br'));
  }`);
  const title = 'Example title';
  const draft = renderFeishuMarkdown('Example body');
  assert.equal((await edit('ready')).ready, true);
  const titled = await edit('title', { title });
  assert.ok(titled.handled && titled.saved && titled.titleMatches, JSON.stringify(titled));
  const inserted = await edit('initial', { title, text: draft.text, html: draft.html });
  assert.ok(inserted.handled && inserted.saved, JSON.stringify(inserted));
  assert.equal((await edit('verifyTitle', { title })).matches, true);
  const snapshot = await evaluate(`(${feishuPageEntry})({verifyEdit:true,scroll:false})`, executionContextId);
  assert.equal(verifyFeishuEdit({ op: 'create', draft, before: [], index: 0 }, snapshot), true, JSON.stringify(snapshot));
  assert.equal((await edit('initial', { title, text: draft.text, html: draft.html })).sent, false);
  assert.equal(await evaluate('events.length'), 5);

  // Exercise the serialized adapter against real DOM events, never a remote tenant.
  const address = 'https://fixture.feishu.cn/wiki/demo?table=wkf1';
  const flow = input => evaluate(`(location => (${feishuFlowPage})(${JSON.stringify({ ...input, url: address })}))({href:${JSON.stringify(address)}})`, executionContextId);
  await evaluate(`{
    document.body.innerHTML = '<div class=workflow-builder-header><span role=status>已启用</span><button id=save disabled>保存并启用</button></div>' +
      '<div><div id=timer class=bitable-workflow-builder-canvas-engine-step-node-content-top-main-title>定时触发</div>' +
      '<div id=summary class=main-descWrapper>2026-10-15 10:00 每天重复</div></div>' +
      '<div class=workflow-panel hidden>设置触发时间<input placeholder="hh:mm" value="10:00"></div>' +
      '<button id=logs>运行日志</button><div id=panel hidden><div>运行失败' +
      '<div class="bitable-automation-flow-log-table-cell bitable-automation-flow-log-table-startTime">2026-12-31 10:00:06</div>' +
      '<button id=details>详情</button></div><div id=branch hidden>多分支（Switch）</div>' +
      '<div><div id=leaf hidden>发送飞书群消息</div><div id=reason hidden>接口返回错误：{"code":11233,"msg":"chat rate limit"}</div></div></div>';
    const get = id => document.getElementById(id);
    const input = document.querySelector('input');
    window.saves = 0;
    get('timer').onclick = () => { input.parentElement.hidden = false; };
    input.oninput = () => { get('save').disabled = false; };
    get('save').onclick = () => {
      window.saves++; get('save').disabled = true; input.parentElement.hidden = true;
      get('summary').textContent = '2026-10-15 ' + input.value + ' 每天重复';
    };
    get('leaf').className = get('branch').className = 'bitable-automation-flow-log-collapse-step-header-container';
    for (const [id, next] of [['logs','panel'], ['details','branch'], ['branch','leaf'], ['leaf','reason']]) {
      get(id).onclick = () => { get(next).hidden = false; };
    }
  }`);
  const time = '10:02';
  const preview = await flow({ op: 'preview', time });
  assert.equal(preview.before, '10:00', JSON.stringify(preview));
  const input = { time, expected: preview.expected };
  assert.equal((await flow({ op: 'apply', ...input })).filled, true);
  assert.equal(await evaluate('window.saves'), 0);
  assert.equal((await flow({ op: 'commit', ...input })).dispatched, true);
  assert.equal((await flow({ op: 'commit', ...input })).ok, false);
  assert.equal((await flow({ op: 'verify', ...input })).verified, true);
  const run = await flow({ op: 'diagnose', startTime: '2026-12-31' });
  assert.equal(run.error?.code, 11233, JSON.stringify(run));
  assert.equal(await evaluate('window.saves'), 1);
}

async function endpoint(profile) {
  for (let i = 0; i < 100; i++) {
    try {
      const [port, path] = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n');
      if (/^\d+$/.test(port) && /^\/devtools\/browser\/[\da-f-]+$/i.test(path)) return `ws://127.0.0.1:${port}${path}`;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    await delay(100);
  }
  throw new Error('Temporary Chrome did not publish DevToolsActivePort');
}

const binary = [process.env.CHROME_BIN, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome-stable', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']
  .find(path => path && existsSync(path));
assert.ok(binary, 'Set CHROME_BIN to a local Chrome executable');
const server = createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'" });
  res.end(fixture);
});
const profile = await mkdtemp(join(tmpdir(), 'dsh-feishu-smoke-'));
const chrome = spawn(binary, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
  '--disable-extensions', '--disable-background-networking', '--disable-component-update', '--disable-sync',
  '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--no-first-run', '--no-default-browser-check', 'about:blank'], { stdio: 'ignore' });
let socket;
try {
  await once(chrome, 'spawn');
  await once(server.listen(0, '127.0.0.1'), 'listening');
  socket = new WebSocket(await endpoint(profile));
  await once(socket, 'open', { signal: AbortSignal.timeout(5000) });
  let id = 0;
  // Commands are serial; ignore unrelated CDP notifications.
  async function cdp(method, params, sessionId) {
    const messages = on(socket, 'message', { signal: AbortSignal.timeout(8000) });
    socket.send(JSON.stringify({ id: ++id, method, params, sessionId }));
    for await (const [event] of messages) {
      const reply = JSON.parse(event.data);
      if (reply.id !== id) continue;
      if (reply.error) throw new Error(`${method}: ${reply.error.message}`);
      return reply.result;
    }
  }
  await exercise(cdp, `http://127.0.0.1:${server.address().port}/docx/local`);
  console.log('feishu smoke: conflict, replace, append, ignored paste, create, title, body readback, workflow timing and diagnosis passed');
} finally {
  socket?.close();
  server.close();
  if (chrome.pid && chrome.exitCode === null && chrome.signalCode === null) {
    const closed = once(chrome, 'close');
    chrome.kill();
    const timer = setTimeout(() => chrome.kill('SIGKILL'), 5000);
    await closed;
    clearTimeout(timer);
  }
  await rm(profile, { recursive: true, maxRetries: 3 });
}
