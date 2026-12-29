// Shared by the host renderer and the worker's delta cost check. No aliases
// or session state. Never infer a suffix from row order or a previous table.
const attributes = ['checked', 'disabled', 'expanded', 'selected', 'required', 'frame', 'frameUrl'];
const known = new Set(['ref', 'name', 'role', ...attributes]);

function sharedPrefix(elements) {
  let prefix, count = 0;
  for (const { ref } of elements) {
    if (ref === undefined) continue;
    if (!/^r[A-Za-z0-9_-]{16}[1-9]\d{0,15}$/.test(ref)) return;
    prefix ??= ref.slice(0, 17);
    if (!ref.startsWith(prefix)) return;
    count++;
  }
  if (count >= 8) return prefix;
}

function table(elements, shareRefs) {
  if (!Array.isArray(elements) || elements.length < 8 || elements.length > 2000) return;
  const first = elements[0];
  const present = new Set();
  const shared = new Set();
  for (const row of elements) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return;
    for (const key of Object.keys(row)) {
      const value = row[key];
      if (!known.has(key) || (typeof value !== 'string' && typeof value !== 'boolean')) return;
      present.add(key);
      if (row === first && key !== 'name' && key !== 'ref') shared.add(key);
    }
  }
  const common = {};
  for (const key of shared) {
    if (elements.every(row => row[key] === first[key])) common[key] = first[key];
  }
  const varying = key => present.has(key) && !Object.hasOwn(common, key);
  const columns = ['ref', 'role', 'name'].filter(varying);
  const optional = attributes.filter(varying);
  const refPrefix = shareRefs ? sharedPrefix(elements) : undefined;
  if (refPrefix) columns[0] = 'refSuffix';
  const rows = elements.map(row => {
    const cells = columns.map(key => key === 'refSuffix' ? row.ref?.slice(refPrefix.length) ?? null : row[key] ?? null);
    let extra;
    for (const key of optional) {
      if (Object.hasOwn(row, key)) (extra ??= {})[key] = row[key];
    }
    if (extra) cells.push(extra);
    return cells;
  });
  if (optional.length) columns.push('attributes');
  return { columns, common, refPrefix, refRule: refPrefix ? 'ref = refPrefix + refSuffix (join without spaces; null means no ref)' : undefined, rows };
}

// JSON already quotes CR, LF, quotes and backslashes. Also prevent page text
// from introducing visual line breaks or changing the direction of nearby refs.
function escapeControls(text) {
  return text.replace(/[\u0085\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/g,
    c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

export function renderAx(value, shareRefs = true) {
  const elements = table(value?.elements, shareRefs);
  let original;
  if (elements) {
    const compact = JSON.stringify({ ...value, elements });
    // Common AX shape: removing the two keys saves at least 14 units per
    // row, less at most 5 for a missing ref and 2 for attribute braces. At
    // 64 rows this covers the fixed table header (<256) and our 32-unit bar.
    // Common values move to the header once instead of being duplicated.
    if (value.elements.length >= 64 && value.elements.every(row => Object.hasOwn(row, 'name') && Object.hasOwn(row, 'role'))) {
      return escapeControls(compact);
    }
    original = JSON.stringify(value);
    if (compact.length + 32 < original.length) return escapeControls(compact);
  }
  return escapeControls(original ?? JSON.stringify(value));
}
