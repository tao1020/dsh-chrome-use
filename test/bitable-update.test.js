import test from 'node:test';
import { validateArgs } from '../extension/protocol.js';
import assert from 'node:assert/strict';
import { createBitable } from '../src/bitable.js';

const patch = { recordIds: ['recA', 'recB'], records: [{ Name: 'new' }, { Day: 1800000000000 }] };
function fixture() {
  const f = { requests: [], writes: [], rows: { recA: { Name: 'old', Extra: 'private' }, recB: {} },
    fields: [{ field_id: 'fldA', field_name: 'Name', type: 1 }, { field_id: 'fldB', field_name: 'Day', type: 5 }] };
  const bridge = { call: async () => ({ url: 'https://team.feishu.cn/base/base1?table=tblA&view=vewA' }) };
  const send = async (url, options) => {
    const body = options.body && JSON.parse(options.body);
    f.requests.push({ url, body });
    const ok = data => Response.json({ code: 0, data });
    if (url.includes('/fields?')) return ok({ items: f.fields });
    if (url.includes('/records/search?')) return ok({ items: [] });
    if (url.endsWith('/batch_get')) {
      if (f.failReadback && f.writes.length) throw Error('offline');
      return ok({ records: body.record_ids.filter(id => f.rows[id]).reverse()
        .map(record_id => ({ record_id, fields: f.rows[record_id] })) });
    }
    f.writes.push({ url, body });
    if (!url.endsWith('/batch_update') || f.timeout) throw Error('unexpected or timed out');
    const records = f.partial ? body.records.slice(0, 1) : body.records;
    for (const { record_id, fields } of records) Object.assign(f.rows[record_id], fields);
    return ok({ records: [...records].reverse() });
  };
  const run = createBitable(bridge, { send, env: { DSH_CHROME_USE_FEISHU_USER_ACCESS_TOKEN: 'fixture' } });
  f.run = async (op, args = {}) => run(validateArgs('chrome_feishu_bitable', { tabId: 7, op, ...args }), { agent: { id: 'one' }, signal: new AbortController().signal });
  return f;
}

test('filtered reads use table scope and preserve date, person and empty operators', async () => {
  const f = fixture();
  const conditions = [{ field: 'Day', operator: 'isGreater', value: ['ExactDate', '1800000000000'] },
    { field: 'Owner', operator: 'is', value: ['ou_example'] }, { field: 'Name', operator: 'isEmpty' }];
  const result = await f.run('read', { filter: { conjunction: 'and', conditions }, pageToken: 'a&b' });
  assert.equal(result.scope, 'table');
  const { url, body } = f.requests.at(-1);
  assert.equal(new URL(url).searchParams.get('page_token'), 'a&b');
  assert.equal(new URL(url).searchParams.get('user_id_type'), 'open_id');
  assert.deepEqual(body, { filter: { conjunction: 'and', conditions: conditions.map(({ field, operator, value = [] }) =>
    ({ field_name: field, operator, value })) } });
  await assert.rejects(f.run('read', { filter: { conjunction: 'or', conditions: [{ field: 'Name', operator: 'is' }] } }), /filter/);
  assert.equal(f.requests.length, 1);
});

test('fields expose formula and linked-table metadata without external configuration', async () => {
  const f = fixture();
  f.fields = [{ field_id: 'fldF', field_name: 'Sum', type: 20, ui_type: 'Formula',
    property: { formula_expression: 'SUM([Cost])', external: { token: 'secret' } } },
  { field_id: 'fldL', field_name: 'Links', type: 21, property: { table_id: 'tblB', back_field_name: 'Source', multiple: true } },
  { field_id: 'fldU', field_name: 'URL', type: 20, property: { formula_expression: 'HYPERLINK("https://example.org/secret")' } }];
  const { fields } = await f.run('fields');
  assert.equal(fields[0].uiType, 'Formula');
  assert.deepEqual(fields[0].property, { formula_expression: 'SUM([Cost])' });
  assert.deepEqual(fields[1].property, f.fields[1].property);
  assert.doesNotMatch(JSON.stringify(fields), /secret/);
  await assert.rejects(f.run('preview', { recordIds: ['recA'], records: [{ Sum: 3 }] }), /unsupported/);
});

test('single and batch updates only write specified columns and consume preview once', async () => {
  for (const n of [1, 2]) {
    const f = fixture();
    const records = patch.records.slice(0, n), recordIds = patch.recordIds.slice(0, n);
    const { previewId, before, operation } = await f.run('preview', { records, recordIds });
    assert.equal(operation, 'update');
    assert.deepEqual(before, [{ Name: 'old' }, { Day: null }].slice(0, n));
    assert.equal(f.writes.length, 0);
    f.rows.recA.Extra = 'changed';
    const results = await Promise.allSettled([f.run('apply', { previewId }), f.run('apply', { previewId })]);
    assert.deepEqual(results.filter(r => r.status === 'fulfilled').map(r => r.value.status), ['verified']);
    assert.equal(f.writes.length, 1);
    assert.deepEqual(f.writes[0].body.records, records.map((fields, i) => ({ record_id: recordIds[i], fields })));
    assert.equal(f.rows.recA.Extra, 'changed');
  }
});

test('invalid IDs, missing records and stale edits abort the whole batch', async () => {
  const f = fixture();
  for (const recordIds of [['recA'], ['recA', 'recA'], ['recA', 'bad'], ['recA', 'recGone']]) {
    await assert.rejects(f.run('preview', { ...patch, recordIds }), /record/);
  }
  const { previewId } = await f.run('preview', patch);
  f.rows.recB.Day = 123;
  await assert.rejects(f.run('apply', { previewId }), /old values changed/);
  await assert.rejects(f.run('apply', { previewId }), /consumed/);
  assert.equal(f.writes.length, 0);
});

test('partial acknowledgment, timeout and readback failure never trigger a retry', async () => {
  for (const [mode, status] of [['partial', 'partial'], ['timeout', 'unknown'], ['failReadback', 'unverified']]) {
    const f = fixture();
    f[mode] = true;
    const { previewId } = await f.run('preview', patch);
    const result = await f.run('apply', { previewId });
    assert.equal(result.status, status);
    assert.deepEqual(result.recordIds, patch.recordIds);
    if (f.partial) {
      assert.deepEqual(result.acknowledged, ['recA']);
      assert.deepEqual(result.differences, [{ recordId: 'recB', fields: ['Day'] }]);
    }
    await assert.rejects(f.run('apply', { previewId }), /consumed/);
    assert.equal(f.writes.length, 1);
  }
});

test('an uncertain update also consumes other previews for overlapping IDs', async () => {
  const f = fixture();
  const first = await f.run('preview', patch);
  const second = await f.run('preview', { recordIds: ['recB'], records: [{ Day: 42 }] });
  f.timeout = true;
  assert.equal((await f.run('apply', { previewId: first.previewId })).status, 'unknown');
  await assert.rejects(f.run('apply', { previewId: second.previewId }), /consumed/);
  assert.equal(f.writes.length, 1);
});
