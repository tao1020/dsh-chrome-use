import test from 'node:test';
import assert from 'node:assert/strict';
import { runFeishuFlow } from '../extension/feishu-flow.js';
import { validateArgs } from '../extension/protocol.js';

const url = 'https://example.feishu.cn/wiki/demo?table=wkf123';
const validate = input => validateArgs('chrome_feishu_workflow', { tabId: 1, ...input });

function fixture() {
  const attachment = { mainFrameId: 'main', urlRevision: 0 };
  const controller = { attached: new Map([[1, attachment]]), async reveal() {}, async guard() {} };
  const state = { attachment, controller, url, loaderId: 'original', saves: 0, verified: true };
  async function cdp(method, params) {
    if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main', loaderId: state.loaderId } } };
    if (method === 'Page.createIsolatedWorld') return { executionContextId: 42 };
    assert.equal(method, 'Runtime.evaluate');
    assert.equal(params.contextId, 42);
    const { op } = JSON.parse(params.expression.slice(params.expression.lastIndexOf(')(') + 2, -1));
    const value = { ok: true };
    if (op === 'preview') Object.assign(value, { expected: { fingerprint: 'opaque' }, before: '10:00', after: '10:02' });
    if (op === 'apply') {
      state.onFill?.();
      Object.assign(value, { filled: true, dispatched: false });
    }
    if (op === 'commit') {
      state.saves++;
      if (state.lost) throw new Error('lost response');
      value.dispatched = true;
    }
    if (op === 'verify') value.verified = state.verified;
    return { result: { value } };
  }
  state.run = (op, input = {}) => runFeishuFlow({ controller, attachment, cdp, options: {},
    signal: new AbortController().signal, tabInfo: { url: state.url }, args: validate({ op, ...input }) });
  state.preview = async () => ({ previewId: (await state.run('preview', { time: '10:02' })).previewId });
  return state;
}

test('workflow never exposes the internal commit operation or allows replacing the approved time', () => {
  for (const input of [{ op: 'commit' }, { op: 'apply', previewId: 'p', time: '10:03' }, { op: 'preview', time: '24:00' },
    { op: 'preview', time: '9:00' }, { op: 'verify' }, { op: 'diagnose', startTime: 'yesterday' }]) assert.throws(() => validate(input));
  validate({ op: 'diagnose', startTime: '2026-12-31 10:00:06' });
});

test('a submitted schedule is not a verified schedule until a new document confirms it', async () => {
  const f = fixture();
  const plan = await f.preview();
  await assert.rejects(f.run('verify', plan), /STALE/);
  assert.equal((await f.run('apply', plan)).status, 'submitted');
  await assert.rejects(f.run('apply', plan), /STALE/);
  assert.equal((await f.run('verify', plan)).status, 'reload_required');
  f.loaderId = 'new';
  f.attachment.urlRevision++;
  f.verified = false;
  assert.equal((await f.run('verify', plan)).status, 'mismatch');
  f.verified = true;
  assert.equal((await f.run('verify', plan)).status, 'verified');
  assert.equal(f.saves, 1);
});

test('workflow rejects wrong targets, stale plans and changed documents', async () => {
  const f = fixture();
  f.url = url.replace('feishu.cn', 'feishu.cn.example.org');
  await assert.rejects(f.preview(), /TARGET/);
  f.url = url;
  const old = await f.preview();
  const plan = await f.preview();
  await assert.rejects(f.run('apply', old), /STALE/);
  f.url += 'x';
  await assert.rejects(f.run('apply', plan), /STALE/);
  f.url = url;
  f.attachment.urlRevision++;
  await assert.rejects(f.run('apply', plan), /STALE/);
  assert.equal(f.saves, 0);
});

test('pause or lost save response does not permit replay', async () => {
  for (const lost of [false, true]) {
    const f = fixture();
    const plan = await f.preview();
    f.lost = lost;
    if (!lost) f.onFill = () => { f.controller.paused = true; };
    assert.equal((await f.run('apply', plan)).status, 'unknown');
    f.controller.paused = false;
    await assert.rejects(f.run('apply', plan), /STALE/);
    assert.equal(f.saves, Number(lost));
  }
});
