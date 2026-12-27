// One bounded slice per bridge request. Only the explicitly named, plain
// pagination button can be clicked. Never derive a selector from a cell.
export function tablePage({ op, selector, scroller, next, route, top }) {
  const one = query => {
    const all = document.querySelectorAll(query);
    return all.length === 1 ? all[0] : null;
  };
  const current = location.origin + location.pathname;
  if (route && route !== current) return { error: 'page_changed' };
  const table = one(selector);
  if (!table?.matches('table,[role=grid],[role=table],[role=treegrid]')) return { error: 'table_missing_or_ambiguous' };
  const box = scroller && one(scroller);
  if (scroller && !(box?.contains(table) || table.contains(box))) return { error: 'invalid_scroller' };
  if (op === 'scroll') {
    box.scrollTo({ top, behavior: 'instant' });
    return { top: box.scrollTop };
  }
  const button = next && one(next);
  const canAdvance = button instanceof HTMLButtonElement && !button.form && !button.closest('form,a') &&
    button.getClientRects().length && /^(next( page)?|go to next page|下一页|下页|[›»>→])$/i.test((button.getAttribute('aria-label') || button.innerText).trim());
  const end = canAdvance && button.matches(':disabled,[aria-disabled=true]');
  if (op === 'next') {
    if (!canAdvance || end) return { error: 'unsafe_next' };
    button.click();
    return { advanced: true };
  }
  const headers = [], rows = [];
  let size = 0;
  let clipped = false;
  const lines = table.querySelectorAll('tr,[role=row]');
  for (const row of lines) {
    if (!row.getClientRects().length || row.closest('table,[role=grid],[role=table],[role=treegrid]') !== table) continue;
    const cells = row.querySelectorAll(':scope > th,:scope > td,:scope > [role=columnheader],:scope > [role=gridcell],:scope > [role=cell],:scope > [role=rowheader]');
    if (rows.length >= 2000 || size > 180000 || cells.length > 200) { clipped = true; break; }
    if (!cells.length) { clipped = true; continue; }
    const values = [];
    for (const cell of cells) {
      const text = cell.innerText.trim();
      if (text.length > 32000 || cell.colSpan > 1 || cell.rowSpan > 1) clipped = true;
      values.push(text.slice(0, 32000));
      size += text.length + 4;
      if (size > 180000) { clipped = true; break; }
    }
    if (values.length !== cells.length) break;
    if (row.closest('thead') || Array.from(cells).every(c => c.matches('th,[role=columnheader]'))) {
      if (headers.length) clipped = true;
      else headers.push(...values);
    } else rows.push(values);
  }
  return { route: current, headers, rows, clipped, busy: table.getAttribute('aria-busy') === 'true',
    ...(next && { next: canAdvance ? end ? 'end' : 'more' : 'unavailable' }),
    ...(box && { top: box.scrollTop, height: box.clientHeight, bottom: box.scrollHeight - box.clientHeight }) };
}
