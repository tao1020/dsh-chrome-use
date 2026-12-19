// Only index labels of controls we return, not the entire AX tree. A label
// outside the requested page/limit can still make a returned control ambiguous.
export class RebindCandidates {
  #names = new Map();

  add(record) {
    if (!record.backendNodeId || !record.role || !record.name || record.displayName !== undefined) return;
    let names = this.#names.get(record.role);
    if (!names) {
      names = new Map();
      this.#names.set(record.role, names);
    }
    if (!names.has(record.name)) names.set(record.name, 0);
  }

  count(role, name) {
    const names = this.#names.get(role);
    const seen = names?.get(name);
    if (seen !== undefined) names.set(name, seen + 1);
  }

  unique(record) {
    return this.#names.get(record.role)?.get(record.name) === 1;
  }
}

// Paged AX reads already keep the original rows. Check them only on the
// exceptional path and never keep the pool alive through an element ref.
export function originallyUnique(saved, snapshot) {
  if (saved.canRebind) return true;
  if (!saved.source || snapshot?.id !== saved.source || snapshot.expiresAt <= Date.now()) return false;
  let found = false;
  for (const row of snapshot.pool) {
    if (!row.backendNodeId || row.role !== saved.role || row.name !== saved.name) continue;
    if (found) return false;
    found = true;
  }
  return found;
}

export function assertCurrentRef(attached, tabId, state, ref, saved) {
  if (!state || !saved || attached.get(tabId) !== state || state.refs.get(ref) !== saved) {
    throw new Error('STALE_ELEMENT: target changed during lookup; take a fresh snapshot');
  }
}
