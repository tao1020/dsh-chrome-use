import { renderAx } from './ax-render.js';

// Explicit model baseline, independent of pagination and observe: 'diff'.
// Keep only serialized redacted rows, never a CDP graph or a mutable result.
const MAX_UNITS = 256 * 1024;
const TTL = 60000;

export function clearBaseline(state) {
  if (!state?.axBaseline) return;
  clearTimeout(state.axBaseline.timer);
  state.axBaseline = null;
}

function changes(before, after, elements) {
  const splices = [];
  let at = 0;
  while (at < after.length && before[at] === after[at]) at++;
  if (before.length !== after.length) {
    let suffix = 0;
    while (suffix < Math.min(before.length, after.length) - at &&
      before[before.length - suffix - 1] === after[after.length - suffix - 1]) suffix++;
    splices.push({ at, remove: before.length - suffix - at, insert: elements.slice(at, after.length - suffix) });
  } else {
    while (at < after.length) {
      const start = at;
      while (at < after.length && before[at] !== after[at]) at++;
      splices.push({ at: start, remove: at - start, insert: elements.slice(start, at) });
      if (splices.length > 32) return;
      while (at < after.length && before[at] === after[at]) at++;
    }
  }
  return splices;
}

export function projectSnapshot(state, args, result) {
  if (!state || args.snapshotId || !Array.isArray(result.elements)) return result;
  const previous = state.axBaseline;
  clearBaseline(state);
  if (!args.baselineId || result.dialog || result.challenge || result.skippedFrames || result.paginationNote) return result;
  const { elements, ...meta } = result;
  const scope = JSON.stringify([state.revision, state.frameRevision, state.urlRevision,
    args.region, args.includeFrames !== false, args.offset ?? 0, args.maxElements ?? 500, result.truncated]);
  let units = 0;
  const rows = [];
  for (const element of elements) {
    const row = JSON.stringify(element);
    units += row.length;
    if (units > MAX_UNITS) return result;
    rows.push(row);
  }
  const baselineId = crypto.randomUUID();
  const now = Date.now();
  const baseline = { id: baselineId, scope, rows, expires: now + TTL };
  state.axBaseline = baseline;
  baseline.timer = setTimeout(() => {
    if (state.axBaseline === baseline) clearBaseline(state);
  }, TTL);
  baseline.timer.unref?.();
  const full = { ...result, baselineId };
  if (!previous || args.baselineId !== previous.id || previous.scope !== scope || previous.expires <= now) return full;
  const splices = changes(previous.rows, rows, elements);
  if (!splices) return full;
  const delta = { from: previous.id, count: rows.length, splices };
  // Compare both wire and compact model text, not token counts. In particular,
  // one shared frame URL in a full table can be expensive in changed rows.
  const patch = { ...meta, baselineId, delta };
  const encoder = new TextEncoder();
  const bytes = text => encoder.encode(text).length;
  if (bytes(JSON.stringify(delta)) >= units) return full;
  // Even an empty JSON row takes two brackets and a separator. Avoid
  // rebuilding and encoding thousands of rows for a tiny/no-op delta.
  const cost = bytes(renderAx(patch)) * 1.1;
  return cost < 3 * rows.length || cost < bytes(renderAx(full)) ? patch : full;
}
