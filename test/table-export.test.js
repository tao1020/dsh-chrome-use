import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { unzipSync, strFromU8 } from 'fflate';
import { tableBytes } from '../src/table-files.js';
import { tableExport } from '../src/table-export.js';
import { validateArgs } from '../extension/protocol.js';

test('CSV escapes quotes and spreadsheet formulas; XLSX contains only inert inline text', () => {
  const data = [[' =cmd','@foo','正常,行"','<x>&']];
  assert.match(tableBytes('csv', [], data), /"' =cmd","'@foo","正常,行"""/);
  const zip = unzipSync(tableBytes('xlsx', ['名字'], data));
  const sheet = strFromU8(zip['xl/worksheets/sheet1.xml']);
  assert.match(sheet, /&lt;x&gt;&amp;/);
  assert.doesNotMatch(sheet, /<f>/);
  assert.match(sheet, /inlineStr/);
});

async function collect(t, options, interrupted = false) {
  const dir = await mkdtemp(join(tmpdir(), 'tables-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let i = 0;
  const commands = [];
  const args = validateArgs('chrome_table_export', { tabId: 3, selector: 'table', keyColumn: 0, expectedRows: 3, format: 'json', ...options });
  const result = await tableExport(args, { dir, signal: new AbortController().signal, permit() {}, call(action, raw) {
    const { op, top } = validateArgs(`chrome_${action}`, raw);
    if (op !== 'read') {
      commands.push(op);
      if (interrupted) throw new Error('disconnected');
      i = top === 0 ? 0 : 1;
      return { top };
    }
    return { route: 'https://example.test/', headers: ['ID'], rows: [[String(i+1)], [String(i+2)]],
      ...(args.next && { next: i ? 'end' : 'more' }), top: i * 75, height: 100, bottom: 75 };
  } });
  return { ...result, commands, data: JSON.parse(await readFile(result.path, 'utf8')) };
}

test('pagination checks counts and deduplicates by key', async t => {
  const result = await collect(t, { next: 'button' });
  assert.equal(result.status, 'ok');
  assert.equal(result.duplicates, 1);
  assert.deepEqual(result.data.rows, [['1'], ['2'], ['3']]);
  assert.deepEqual(result.commands, ['next']);
});
test('virtual collection restores the scroll and flags missing rows', async t => {
  const result = await collect(t, { scroller: '#box', expectedRows: 4 });
  assert.deepEqual(result.commands, ['scroll', 'scroll']);
  assert.deepEqual(result.reasons, ['row_count_mismatch']);
});
test('interrupted advance is partial and never resent', async t => {
  const result = await collect(t, { next: 'button' }, true);
  assert.equal(result.status, 'partial');
  assert.deepEqual(result.commands, ['next']);
});
