import { withScratch } from './rust-core.js';

const fields = ['name', 'value', 'checked', 'selected', 'disabled', 'expanded'];

function update(lines, old, entry) {
  let changes;
  for (const field of fields) {
    const a = old[field], b = entry[field];
    if (a === b || JSON.stringify(a) === JSON.stringify(b)) continue;
    (changes ??= []).push(`${field} ${JSON.stringify(a ?? null)} → ${JSON.stringify(b ?? null)}`);
  }
  if (!changes) return 0;
  lines.push(`~ ${entry.role} ${JSON.stringify(entry.name ?? '')}: ${changes.join(', ')}`);
  return 1;
}

function line(sign, entry) {
  return `${sign} ${entry.role} ${JSON.stringify(entry.name ?? '')}`;
}

// IDs are local to one comparison. A nested Map, not delimiter concatenation,
// preserves identity even when a page includes arbitrary strings in labels.
function rustDiff(before, after) {
  const a = before.length, b = after.length, n = a + b;
  if (n < 48 || a > 2000 || b > 2000 || !a || !b) return;
  const used = 2 * n + n + 1 + a;
  const pairs = used + n;
  const words = pairs + 2 * Math.min(a, b);
  return withScratch(words * 2, (core, ptr, buffer) => {
    const data = new Uint16Array(buffer, ptr, words);
    const refs = new Map(), labels = new Map();
    let next = 1, cursor = 0;
    for (const list of [before, after]) {
      for (const { ref, role, name } of list) {
        if (ref && !refs.has(ref)) refs.set(ref, refs.size + 1);
        let names = labels.get(role);
        if (!names) labels.set(role, names = new Map());
        let id = names.get(name ?? '');
        if (!id) names.set(name ?? '', id = next++);
        data[cursor++] = ref ? refs.get(ref) : 0;
        data[cursor++] = id;
      }
    }
    const count = core.match_rows(ptr, a, b);
    if (count < 0 || count > Math.min(a, b)) return;
    const lines = [];
    for (let i = 0; i < b; i++) if (!data[used + a + i]) lines.push(line('+', after[i]));
    for (let i = 0; i < a; i++) if (!data[used + i]) lines.push(line('-', before[i]));
    let updated = 0;
    for (let i = pairs; i < pairs + count * 2; i += 2) {
      updated += update(lines, before[data[i]], after[data[i + 1]]);
    }
    return { added: b - count, removed: a - count, updated, lines };
  });
}

export function diffEntries(before, after) {
  const fast = rustDiff(before, after);
  if (fast) return fast;
  const remaining = [...before];
  const matched = new Map();
  if (before.some(entry => entry.ref)) {
    for (const entry of after) {
      const at = remaining.findIndex(candidate => candidate.ref && candidate.ref === entry.ref);
      if (at >= 0) matched.set(entry, remaining.splice(at, 1)[0]);
    }
  }
  for (const entry of after) {
    if (matched.has(entry)) continue;
    const at = remaining.findIndex(candidate => candidate.role === entry.role && (candidate.name ?? '') === (entry.name ?? ''));
    if (at >= 0) matched.set(entry, remaining.splice(at, 1)[0]);
  }
  const lines = [];
  for (const entry of after) if (!matched.has(entry)) lines.push(line('+', entry));
  const added = lines.length;
  for (const entry of remaining) lines.push(line('-', entry));
  let updated = 0;
  for (const [entry, old] of matched) updated += update(lines, old, entry);
  return { added, removed: remaining.length, updated, lines };
}
