import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { nativeCore } from './native.js';
import { collectedBytes, tableBytes } from './table-files.js';

export async function tableExport(args, { call, dir, signal, permit }) {
  const { tabId, selector, next, scroller, keyColumn, expectedRows, format, maxRows = 10000, maxPages = 40 } = args;
  if (next && scroller) throw new Error('INVALID_ARGUMENT: choose pagination or virtual scrolling');
  if (next) permit('click');
  if (scroller) permit('scroll');
  let route, originalTop, headers, firstWidth, pages = 0, bytes = 0, duplicates = 0, cells = 0;
  const page = (op, top) => call('table_page', { tabId, selector, op, ...(next && { next }), ...(scroller && { scroller }),
    ...(route && { route }), ...(top !== undefined && { top }) });
  const rows = [], seen = new Map(), reasons = new Set(), visited = new Set();
  // JSON and native writers reuse the dedup strings. The JS CSV/XLSX
  // writers need the original cells; avoid decoding all rows a second time.
  const serialized = format === 'json' || Boolean(nativeCore());
  const bounded = Date.now() + 45000;
  // Re-read only. Never resend an advance after an ambiguous transition.
  async function settled(previous) {
    const end = Math.min(bounded, Date.now() + 2500);
    let candidate;
    do {
      const result = await page('read');
      if (result.error === 'page_changed') return result;
      if (!result.error && !result.busy) {
        const signature = JSON.stringify(result.rows);
        if (signature !== previous && signature === candidate) return { ...result, signature };
        candidate = signature;
      } else candidate = undefined;
      await delay(100, undefined, { signal });
    } while (Date.now() < end);
    return { error: 'not_stable_or_no_progress' };
  }
  try {
    let slice = await settled();
    if (slice.error) return { status: 'blocked', reasons: [slice.error] };
    route = slice.route;
    if (scroller) {
      originalTop = slice.top;
      if (originalTop > 0) {
        const moved = await page('scroll', 0);
        if (moved.top !== 0) return { status: 'blocked', reasons: ['cannot_rewind'] };
        slice = await settled();
      }
    }
    outer: while (true) {
      if (slice.error) { reasons.add(slice.error); break; }
      if (visited.has(slice.signature)) { reasons.add('repeated_page'); break; }
      visited.add(slice.signature);
      pages++;
      if (slice.clipped) reasons.add('complex_or_oversized_table');
      if (slice.redacted) reasons.add('masked_cells');
      headers ??= slice.headers;
      if (JSON.stringify(headers) !== JSON.stringify(slice.headers)) { reasons.add('headers_changed'); break; }
      for (const row of slice.rows) {
        if (row.length !== (headers.length || firstWidth || row.length)) reasons.add('uneven_columns');
        const full = JSON.stringify(row);
        if (keyColumn !== undefined || scroller) {
          const id = keyColumn === undefined ? full : row[keyColumn];
          if (!id) reasons.add('missing_key');
          else if (seen.has(id)) {
            duplicates++;
            if (seen.get(id) !== full) reasons.add('conflicting_key');
            continue;
          } else seen.set(id, full);
        }
        bytes += Buffer.byteLength(full);
        cells += row.length;
        if (rows.length === maxRows || bytes > 8000000 || cells > 200000) { reasons.add('row_or_size_limit'); break outer; }
        firstWidth ??= row.length;
        rows.push(serialized ? full : row);
      }
      if (!next && !scroller || slice.next === 'end' || scroller && slice.top >= slice.bottom - 1) break;
      if (slice.next === 'unavailable') { reasons.add('unsafe_or_missing_next'); break; }
      if (pages >= maxPages || Date.now() >= bounded || rows.length >= maxRows) { reasons.add('capture_limit'); break; }
      const advanced = next ? await page('next') : await page('scroll', Math.min(slice.bottom, slice.top + Math.max(1, Math.floor(slice.height * 0.75))));
      if (advanced.error || scroller && advanced.top <= slice.top) { reasons.add(advanced.error ?? 'scroll_stalled'); break; }
      slice = await settled(slice.signature);
    }
  } catch (error) {
    signal.throwIfAborted();
    if (!pages) throw error;
    reasons.add('interrupted_check_page_before_retry');
  } finally {
    if (originalTop !== undefined && !signal.aborted) {
      try { if ((await page('scroll', originalTop)).top !== originalTop) reasons.add('scroll_not_restored'); }
      catch { reasons.add('scroll_not_restored'); }
    }
  }
  if (expectedRows !== undefined && rows.length !== expectedRows) reasons.add('row_count_mismatch');
  if ((scroller || next) && expectedRows === undefined) reasons.add('total_not_verified');
  if (scroller && keyColumn === undefined) reasons.add('dedup_by_content');
  signal.throwIfAborted();
  const path = join(dir, `${randomUUID()}.${format}`);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  seen.clear();
  visited.clear();
  signal.throwIfAborted();
  const data = serialized ? await collectedBytes(format, headers ?? [], rows, signal) : tableBytes(format, headers ?? [], rows);
  await writeFile(path, data, { mode: 0o600, flag: 'wx', signal });
  return { status: reasons.size ? 'partial' : 'ok', reasons: [...reasons], path, pages, rows: rows.length,
    columns: headers?.length || firstWidth || 0, duplicates, expectedRows };
}
