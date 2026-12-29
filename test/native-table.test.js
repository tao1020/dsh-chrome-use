import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { unzipSync } from 'fflate';
import { nativeCore } from '../src/native.js';
import { collectedBytes, tableBytes } from '../src/table-files.js';
import { tableExport } from '../src/table-export.js';

function fallback(...args) {
  const previous = process.env.DSH_CHROME_USE_DISABLE_RUST;
  process.env.DSH_CHROME_USE_DISABLE_RUST = '1';
  try { return tableBytes(...args); }
  finally {
    if (previous === undefined) delete process.env.DSH_CHROME_USE_DISABLE_RUST;
    else process.env.DSH_CHROME_USE_DISABLE_RUST = previous;
  }
}

const spaces = '\t\n\v\f\r \xa0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff\x85\u200b';
const rows = [
  ...Array.from(spaces, space => Array.from('=+@-＝＋－＠x', op => `${space}${op}cmd`)),
  ['中文🥝', '""\r\n,', '', '<f>1</f>&', '\ufffe\uffff', String.fromCharCode(...Array.from({ length: 32 }, (_, i) => i))],
  ['<&'.repeat(16000)], [],
];

for (const format of ['csv', 'xlsx', 'json']) {
  test(`${format}: sync and collected exports match JS including empty tables and lone surrogates`, async () => {
    for (const [headers, data] of [[[], []], [['=ID'], rows], [[], [['\ud800', '\udfff', '\\ud800']]]]) {
      const expected = fallback(format, headers, data);
      const sync = tableBytes(format, headers, data);
      const asyncBytes = await collectedBytes(format, headers, data.map(r => JSON.stringify(r)), new AbortController().signal);
      if (format === 'xlsx') {
        const entries = unzipSync(expected);
        assert.equal(Object.keys(entries).length, 5);
        for (const file of [sync, asyncBytes]) assert.deepEqual(unzipSync(new Uint8Array(file)), entries);
      } else {
        assert.equal(sync, expected);
        assert.deepEqual(Buffer.from(asyncBytes), Buffer.from(expected));
      }
    }
  });
}

test('invalid formats, cells and pre-aborted exports fail closed', async () => {
  assert.throws(() => tableBytes('txt', [], []), /INVALID_ARGUMENT/);
  for (const format of ['csv', 'xlsx']) {
    assert.throws(() => tableBytes(format, [], [[null]]));
    await assert.rejects(collectedBytes(format, [], ['[123]'], new AbortController().signal));
    await assert.rejects(collectedBytes(format, [], [], AbortSignal.abort()), { name: 'AbortError' });
  }
});

test('native workers reject malformed rows and never expose their contents', { skip: !nativeCore() }, async () => {
  const core = nativeCore();
  for (const row of ['["private"', '[null]', '{}', '["\\ud800"]']) {
    assert.throws(() => core.tableCsv([row]), /^Error: INVALID_ARGUMENT: table row$/);
    await assert.rejects(core.tableFileAsync([row], true), /^Error: INVALID_ARGUMENT: table row$/);
  }
});

test('aborting after native dispatch discards the completed file', { skip: !nativeCore() }, async () => {
  const controller = new AbortController();
  const pending = collectedBytes('xlsx', [], rows.map(row => JSON.stringify(row)), controller.signal);
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
});

test('exact keys and first values survive pagination; no advance past maxRows', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'table-core-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const pages = [[['\ud800', 'a'], ['\ud801', 'b']], [['\ud800', 'c'], ['2', '=x']]];
  let page = 0;
  const result = await tableExport({ format: 'json', keyColumn: 0, next: 'button', expectedRows: 3, maxRows: 3 }, {
    dir, signal: new AbortController().signal, permit(op) { assert.equal(op, 'click'); },
    call(_, { op }) {
      if (op === 'next') { page++; return {}; }
      return { headers: [], rows: pages[page], next: 'more' };
    },
  });
  assert.equal(page, 1);
  assert.equal(result.columns, 2);
  assert.equal(result.duplicates, 1);
  assert.equal(result.status, 'partial');
  assert.deepEqual(result.reasons, ['conflicting_key', 'capture_limit']);
  assert.equal(await readFile(result.path, 'utf8'), JSON.stringify({ headers: [], rows: [...pages[0], pages[1][1]] }));
});
