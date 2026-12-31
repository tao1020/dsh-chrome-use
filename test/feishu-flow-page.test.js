import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { feishuFlowPage } from '../extension/feishu-flow-page.js';

const url = 'https://demo.feishu.cn/wiki/base1?table=wkf123';
const time = '08:15';
const stamp = '2026-10-15 10:00:00';

// Run exactly the serializable function body in a fresh mock isolated world per case.
function fixture() {
  let now = 0;
  const clicks = [];
  const location = { href: url };
  class Element {
    constructor(innerText = '') {
      Object.assign(this, { innerText, isConnected: true, children: new Map() });
    }
    querySelectorAll(key) { return this.children.get(key) ?? []; }
    querySelector(key) { return this.querySelectorAll(key)[0]; }
    set(key, ...items) {
      this.children.set(key, items);
      for (const item of items) item.parentElement = this;
    }
    closest(key) {
      if (key.startsWith('[disabled]') && this.disabled) return this;
      if (key.startsWith('[class*="workflow"]')) return this.parentElement;
      if (key.startsWith('[class*="bitable-automation-flow-log-panel')) return this.panel;
      return null;
    }
    contains(el) { return el.parentElement === this; }
    matches() { return !!this.disabled; }
    getAttribute(name) { return this[name] ?? null; }
    checkVisibility() { return !this.hidden; }
    getClientRects() { return [{}]; }
    click() { clicks.push(this.innerText); this.onclick?.(); }
  }
  class Input extends Element {
    validity = { valid: true };
    get value() { return this.val; }
    set value(next) { this.val = next; }
    focus() {}
    blur() {}
    dispatchEvent(e) { if (e.type === 'input') save.disabled = false; }
  }
  const doc = new Element('设置触发时间');
  const trigger = new Element('定时触发');
  const desc = new Element('2026-10-15 10:00 每天重复');
  const bar = new Element('已启用');
  const input = new Input();
  input.value = '10:00';
  const save = new Element('保存并启用');
  save.disabled = true;
  const log = new Element('运行日志');
  const cell = '.bitable-automation-flow-log-table-cell.bitable-automation-flow-log-table-startTime';
  const header = '.bitable-automation-flow-log-collapse-step-header-container';
  const panel = cell + ',' + header + ',[class*="bitable-automation-flow-log-table"],[class*="bitable-automation-flow-log-panel"]';
  doc.set('.bitable-workflow-builder-canvas-engine-step-node-content-top-main-title', trigger);
  doc.set('[class*="main-descWrapper"]', desc);
  doc.set('[class*="workflow-builder-header"],[class*="workflow-builder-topbar"],[class*="workflow-builder-toolbar"]', bar);
  doc.set('button', log, save, new Element('测试运行'));
  bar.set('button', save);
  trigger.onclick = () => doc.set('input[placeholder="hh:mm"]', input);
  const detail = new Element('详情');
  const row = new Element(stamp + ' 运行失败 详情');
  const branch = new Element('多分支（Switch）');
  const action = new Element('发送飞书群消息');
  action.set('[class*="fail"],[class*="error"]', new Element('失败'));
  log.onclick = () => {
    const date = new Element(stamp);
    doc.set(panel, row);
    doc.set(cell, date);
    row.set(cell, date);
    row.set('button', new Element('重新运行'), detail);
  };
  detail.onclick = () => doc.set(header, branch);
  const detailPane = new Element();
  branch.onclick = () => { doc.set(header, branch, action); detailPane.set(header, action); };
  action.onclick = () => { detailPane.innerText = 'webhook URL接口返回错误：https://secret.invalid/abc {"code":11233,"msg":"chat rate limit"}'; };
  const context = { location, URL, document: doc, window: doc, top: doc, Event, crypto, TextEncoder, HTMLInputElement: Input,
    Date: { now: () => now }, setTimeout(fn, ms) { now += ms; doc.tick?.(now); fn(); } };
  const inject = runInNewContext('(' + feishuFlowPage.toString() + ')', context);
  const call = (op, extra = {}) => inject({ op, url, time, ...extra });
  return { call, clicks, action, location, trigger, desc, bar, doc, save, input, log, detail, panel, Element };
}

test('daily preview, isolated fill, one commit and independent read-only verification', async () => {
  const f = fixture();
  const { expected, before, after } = await f.call('preview');
  assert.equal(before, '10:00');
  assert.equal(after, time);
  assert.deepEqual(f.clicks, []);
  assert.equal((await f.call('apply', { expected })).filled, true);
  assert.equal(f.input.value, time);
  assert.deepEqual(f.clicks, ['定时触发']);
  assert.equal((await f.call('commit', { expected })).dispatched, true);
  assert.equal((await f.call('commit', { expected })).ok, false);
  assert.deepEqual(f.clicks, ['定时触发', '保存并启用']);
  const reload = fixture();
  assert.equal((await reload.call('verify', { expected })).verified, false);
  reload.desc.innerText = '2026-10-15 08:15 每天重复';
  assert.equal((await reload.call('verify', { expected })).verified, true);
  assert.deepEqual(reload.clicks, []);
});

test('unknown, draft, disabled, weekly, stale time and wrong URL fail before opening editor', async () => {
  for (const change of [f => f.bar.innerText = '', f => f.bar.innerText = '已停用', f => f.bar.innerText = '测试已启用提醒 保存并启用', f => f.bar.innerText += ' 草稿',
    f => f.save.disabled = false, f => f.desc.innerText = '2026-10-15 10:00 每周重复',
    f => f.desc.innerText = '2026-10-15 09:00 每天重复', f => f.location.href += '#new']) {
    const f = fixture();
    const { expected } = await f.call('preview');
    change(f);
    assert.equal((await f.call('apply', { expected })).ok, false);
    assert.deepEqual(f.clicks, []);
  }
});

test('invalid clock, forged commit and input changes cannot save', async () => {
  const f = fixture();
  for (const value of ['24:00', '8:30', '11:60', '08:15:00']) assert.equal((await f.call('preview', { time: value })).ok, false);
  const { expected } = await f.call('preview');
  assert.equal((await f.call('commit', { expected })).ok, false);
  await f.call('apply', { expected });
  f.input.value = '16:40';
  assert.equal((await f.call('commit', { expected })).ok, false);
  f.input.value = time;
  assert.equal((await f.call('commit', { expected })).ok, false);
  assert.deepEqual(f.clicks, ['定时触发']);
});

test('diagnose follows only log, row detail, branch and message step; no raw webhook', async () => {
  const f = fixture();
  assert.equal((await f.call('logs')).logs[0].startTime, stamp);
  const report = await f.call('diagnose', { startTime: stamp.slice(0, 10) });
  assert.equal(report.error.code, 11233);
  assert.equal(report.error.message, 'chat rate limit');
  assert.doesNotMatch(JSON.stringify(report), /secret|webhook/i);
  assert.deepEqual(f.clicks, ['运行日志', '详情', '多分支（Switch）', '发送飞书群消息']);
});

test('list and inspect do not navigate; ambiguous or absent log details do not dispatch', async () => {
  const f = fixture();
  assert.equal((await f.call('list')).flows[0].table, 'wkf123');
  assert.equal((await f.call('inspect')).nodes[0].title, '定时触发');
  assert.equal((await f.call('diagnose', { startTime: '2026-10-14' })).ok, false);
  f.detail.disabled = true;
  assert.equal((await f.call('diagnose', { startTime: stamp })).ok, false);
  assert.deepEqual(f.clicks, ['运行日志']);
});

test('an unlabeled log header alone does not prove a failure', async () => {
  const f = fixture();
  f.action.children.clear();
  f.action.onclick = () => {};
  assert.equal((await f.call('diagnose')).code, 'failure_reason_unavailable');
  assert.deepEqual(f.clicks, ['运行日志', '详情', '多分支（Switch）', '发送飞书群消息']);
});

test('successful step in a failed run is not clicked', async () => {
  const f = fixture();
  f.action.children.clear();
  f.action.innerText += ' 成功';
  assert.equal((await f.call('diagnose')).ok, false);
  assert.deepEqual(f.clicks, ['运行日志', '详情', '多分支（Switch）']);
});

test('verify never closes logs; inspect only closes an explicitly scoped log panel', async () => {
  const f = fixture();
  const { expected } = await f.call('preview');
  f.log.onclick();
  assert.equal((await f.call('verify', { expected })).ok, false);
  assert.equal((await f.call('inspect')).code, 'close_logs_manually');
  assert.deepEqual(f.clicks, []);
  const close = new f.Element('关闭');
  close.panel = f.doc;
  close.onclick = () => f.doc.set(f.panel);
  f.doc.set('button[aria-label="关闭运行日志"],button[title="关闭运行日志"],button[aria-label="关闭"]', close);
  assert.equal((await f.call('inspect')).ok, true);
  assert.deepEqual(f.clicks, ['关闭']);
});

test('late canvas and redacted condition text; changed condition invalidates preview', async () => {
  const f = fixture();
  f.trigger.hidden = true;
  f.doc.tick = now => { if (now > 250) f.trigger.hidden = false; };
  const condition = new f.Element('状态 = 完成 https://private.invalid');
  f.doc.set('[class*="condition"]', condition);
  const result = await f.call('inspect');
  assert.equal(result.nodes[0].conditions[0], '状态 = 完成 [隐藏]');
  const { expected } = await f.call('preview');
  condition.innerText = '状态 = 处理中';
  assert.equal((await f.call('apply', { expected })).code, 'preview_mismatch');
  assert.deepEqual(f.clicks, []);
});

test('replacement save button and detached input block commit', async () => {
  for (const replace of [f => {
    const other = new f.Element('保存并启用');
    f.doc.set('button', other);
    f.bar.set('button', other);
  }, f => { f.input.isConnected = false; }]) {
    const f = fixture();
    const { expected } = await f.call('preview');
    assert.equal((await f.call('apply', { expected })).filled, true);
    replace(f);
    assert.equal((await f.call('commit', { expected })).ok, false);
    assert.deepEqual(f.clicks, ['定时触发']);
  }
});
