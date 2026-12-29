import test from 'node:test';
import assert from 'node:assert/strict';
import { feishuFingerprint, pageFeishuRead } from '../extension/feishu.js';

const args = { pageKey: 'synthetic', op: 'blocks', maxBlocks: 1 };
function fixture(count = 5) {
  const blocks = Array.from({ length: count }, (_, index) => ({
    index, id: `b${index}`, type: index % 3 ? 'paragraph' : 'heading',
    text: `Ab中😀${index}`, markdown: `**${index}**`,
  }));
  return { ok: true, status: 'partial', blocks, missing: [{ kind: 'block', index: 2 }], warnings: ['partial'] };
}

test('same-object edits agree with the original JSON fingerprint even outside the returned slice', () => {
  for (const change of [
    ...Object.entries({ id: 'x', record: 'other-record', type: 'image', level: 0, ordered: false, sourceType: '', text: 'x', markdown: 'x',
      truncated: true, index: 90 }).map(([key, value]) => p => { p.blocks[4][key] = value; }),
    p => { p.status = 'ok'; }, p => { p.missing[0].index++; }, p => { p.warnings.push('new'); },
    p => { p.blocks.reverse(); }, p => { p.blocks.pop(); }, p => { p.blocks[4].level = NaN; },
    p => { p.missing[0] = { index: 2, kind: 'block' }; }, p => { p.coverage = { scrollSteps: 4 }; },
  ]) {
    const state = {};
    const page = fixture();
    const before = feishuFingerprint(page);
    const cursor = pageFeishuRead(state, args, page).nextCursor;
    change(page);
    const read = () => pageFeishuRead(state, { ...args, cursor }, page);
    if (before === feishuFingerprint(page)) assert.equal(read().blocks[0].index, 1);
    else {
      assert.throws(read, /FEISHU_DOC_CHANGED/);
      assert.equal(state.feishu, undefined);
    }
  }
  const page = fixture();
  page.blocks[4].sourceType = { nested: [1] };
  const state = {};
  const cursor = pageFeishuRead(state, args, page).nextCursor;
  page.blocks[4].sourceType.nested[0]++;
  assert.throws(() => pageFeishuRead(state, { ...args, cursor }, page), /FEISHU_DOC_CHANGED/);
});

test('fresh extractions preserve snapshot fields, scoped matches and sliding expiry', () => {
  const state = {};
  const query = { ...args, op: 'find', text: 'ab', heading: '中', type: 'paragraph' };
  const original = fixture();
  const cursor = pageFeishuRead(state, query, original, 0).nextCursor;
  const fresh = fixture();
  Object.assign(fresh.blocks[2], { ordered: null, sourceType: null, level: null, truncated: true });
  original.blocks[2].text = 'mutated after extraction';
  const read = now => pageFeishuRead(state, { ...query, cursor }, fresh, now);
  const next = read(59999);
  assert.equal(next.matches[0].text, 'Ab中😀2');
  assert.equal(Object.hasOwn(next.matches[0], 'ordered'), false);
  assert.equal(Object.hasOwn(next.matches[0], 'truncated'), false);
  assert.equal(next.matches[0].headingRef, `fs:${state.feishu.id}:0`);
  assert.deepEqual(read(119998), next);
  fresh.blocks[4].text = 'changed';
  assert.throws(() => read(119999), /FEISHU_DOC_CHANGED/);
  const freshCursor = pageFeishuRead(state, query, fresh, 120000).nextCursor;
  assert.throws(() => pageFeishuRead(state, { ...query, cursor: freshCursor }, fresh, 180000), /FEISHU_CURSOR_EXPIRED/);
  assert.equal(state.feishu, undefined);
});

test('hundreds of pages bound both indexes and preserve valid replay', () => {
  const state = {};
  const page = fixture(500);
  const first = pageFeishuRead(state, args, page).nextCursor;
  let cursor = first;
  for (let i = 1; i < 499; i++) {
    const result = pageFeishuRead(state, { ...args, cursor }, page);
    assert.equal(result.blocks[0].index, i);
    assert.equal(state.feishu.tokens.size, Math.min(i + 1, 128));
    assert.equal(state.feishu.byPointer.size, state.feishu.tokens.size);
    assert.equal(state.feishu.byPointer.get(i + 1), result.nextCursor);
    if (i === 498) assert.deepEqual(pageFeishuRead(state, { ...args, cursor }, page), result);
    cursor = result.nextCursor;
  }
  assert.throws(() => pageFeishuRead(state, { ...args, cursor: first }, page), /FEISHU_CURSOR_INVALID/);
  assert.equal(pageFeishuRead(state, { ...args, cursor }, page).nextCursor, null);
});
