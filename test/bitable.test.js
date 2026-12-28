import test from 'node:test';
import assert from 'node:assert/strict';
import { createBitable } from '../src/bitable.js';
import { validateArgs } from '../extension/protocol.js';

const rows = [{ Name: 'A', Day: 1800000000000 }, { Name: 'B' }];
const ids = ['recA', 'recB'];
function fixture() {
  const f = { url: 'https://team.feishu.cn/wiki/wiki1?table=tblA&view=vewA', writes: 0, requests: [],
    results: rows.map((fields, i) => ({ record_id: ids[i], fields })).reverse() };
  const bridge = { async call(action, args) {
    assert.equal(action, 'bitable_target');
    assert.deepEqual(args, { tabId: 7 });
    return { url: f.url };
  } };
  const send = async (url, options) => {
    const body = options.body && JSON.parse(options.body);
    f.requests.push({ url, body });
    const ok = data => Response.json({ code: 0, data });
    if (url.includes('get_node')) return ok({ node: { obj_type: 'bitable', obj_token: 'base1' } });
    if (url.includes('/fields?')) return ok({ items: [{ field_name: 'Name', field_id: f.nameId ?? 'fldA', type: 1 }, { field_name: 'Day', field_id: 'fldB', type: 5 }] });
    if (url.includes('/records/search')) return ok({ items: f.results, has_more: true, page_token: 'next' });
    if (url.includes('batch_create')) {
      f.writes++;
      if (f.timeout) throw Error('private');
      return ok({ records: ids.map(record_id => ({ record_id })) });
    }
    if (url.endsWith('batch_get')) return ok({ records: f.results.filter(r => body.record_ids.includes(r.record_id)) });
    throw Error('unexpected endpoint');
  };
  const run = createBitable(bridge, { send, env: { DSH_CHROME_USE_FEISHU_USER_ACCESS_TOKEN: 'fixture' } });
  f.run = (op, args = {}, id = 'one') => run(validateArgs('chrome_feishu_bitable', { tabId: 7, op, ...args }), { agent: { id }, signal: new AbortController().signal });
  return f;
}

test('read honors view/pagination; locate distinguishes empty cells and unknown fields', async () => {
  const f = fixture();
  assert.equal((await f.run('read', { pageToken: 'a&b' })).pageToken, 'next');
  assert.match(f.requests.at(-1).url, /apps\/base1\/tables\/tblA\/records\/search\?page_size=20&page_token=a%26b/);
  assert.deepEqual(f.requests.at(-1).body, { view_id: 'vewA' });
  const cell = await f.run('locate', { field: 'Day', recordId: 'recB' });
  assert.equal(cell.value, null);
  assert.equal(cell.fieldId, 'fldB');
  await assert.rejects(f.run('locate', { field: 'No', recordId: 'recB' }), /unknown field/);
});

test('preview is agent and table bound; concurrent apply dispatches once and verifies by ID', async () => {
  const f = fixture();
  const { previewId } = await f.run('preview', { records: rows });
  assert.equal(f.writes, 0);
  await assert.rejects(f.run('apply', { previewId }, 'two'), /preview/);
  const url = f.url;
  f.url = url.replace('tblA', 'tblB');
  await assert.rejects(f.run('apply', { previewId }), /preview/);
  f.url = url;
  const results = await Promise.allSettled([f.run('apply', { previewId }), f.run('apply', { previewId })]);
  assert.deepEqual(results.filter(r => r.status === 'fulfilled').map(r => r.value.status), ['verified']);
  assert.equal(f.writes, 1);
  const create = f.requests.find(r => r.url.includes('batch_create'));
  assert.equal(new URL(create.url).searchParams.get('client_token'), previewId);
  assert.deepEqual(create.body.records, rows.map(fields => ({ fields })));
});

test('timeout consumes preview; verification detects changed and missing records without writing', async () => {
  const f = fixture();
  const { previewId } = await f.run('preview', { records: rows });
  f.timeout = true;
  assert.equal((await f.run('apply', { previewId })).status, 'unknown');
  await assert.rejects(f.run('apply', { previewId }), /preview/);
  f.results = [{ record_id: 'recA', fields: { Name: [{ type: 'text', text: 'A' }] } }];
  const result = await f.run('verify', { records: rows, recordIds: ids });
  assert.equal(result.status, 'mismatch');
  assert.deepEqual(result.differences.map(d => d.fields), [['Day'], ['Name']]);
  assert.equal(f.writes, 1);
});

test('invalid inputs and non-Feishu pages fail closed', async () => {
  const f = fixture();
  assert.throws(() => f.run('apply', { records: rows, previewId: 'x' }), /INVALID_ARGUMENT/);
  await assert.rejects(f.run('preview', { records: [{ Day: 'tomorrow' }] }), /invalid value/);
  f.url = 'https://team.feishu.cn.example/base/abc?table=tblA';
  await assert.rejects(f.run('read'), /open a Feishu/);
  assert.equal(f.writes, 0);
});

test('replacing a field with the same name invalidates the preview', async () => {
  const f = fixture();
  const { previewId } = await f.run('preview', { records: rows });
  f.nameId = 'fldNew';
  await assert.rejects(f.run('apply', { previewId }), /preview changed/);
  assert.equal(f.writes, 0);
});
