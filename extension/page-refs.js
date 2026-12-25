import { clearSnapshot } from './snapshot-cache.js';
import { clearContent } from './content-pages.js';
import { clearBaseline } from './ax-delta.js';
import { clearFeishu } from './feishu.js';

// A worker-wide sequence never wraps or restarts on navigation, eviction,
// tab changes or reattachment. Separate worker lifetimes with a random nonce.
// These handles are not capabilities: the bridge and worker still check leases.
const epoch = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(12))))
  .replaceAll('+', '-').replaceAll('/', '_');
let sequence = 0;
function allocate() {
  if (sequence >= Number.MAX_SAFE_INTEGER) throw new Error('REFERENCE_LIMIT: reload the extension');
  return `r${epoch}${++sequence}`;
}

function key(target) {
  return target.frameId ? target.id : target.backendNodeId;
}

// Includes frame labels collected lazily, and find-only records without a
// pagination pool. Never shorten a label used for identity or re-binding.
function labelUnits(target) {
  return (target.name?.length ?? 0) + (target.role?.length ?? 0) + (target.type?.length ?? 0);
}

function same(a, b) {
  return a && a.role === b.role && a.name === b.name && a.axFrame === b.axFrame &&
    a.frameId === b.frameId && a.contextId === b.contextId && a.index === b.index && a.type === b.type;
}

export class PageRefs {
  #records = new Map();
  #targets = new Map();
  #findOnly = new Set();
  #units = 0;
  changes = 0;

  get size() { return this.#records.size; }
  get(ref) { return this.#records.get(ref); }
  has(ref) { return this.#records.has(ref); }

  #matching(target) {
    const ref = this.#targets.get(key(target));
    return same(this.get(ref), target) ? ref : undefined;
  }

  // A fresh snapshot builds a new table. Only targets explicitly returned
  // again may inherit their handle; never consult an older generation later.
  issue(target, previous, find = false) {
    const identity = key(target);
    const current = this.#targets.get(identity);
    if (current && same(this.get(current), target)) {
      if (this.#findOnly.delete(current) && find) this.#findOnly.add(current);
      // A later search must not silently make an ambiguous ref healable.
      if (find && !target.canRebind) this.#records.set(current, target);
      return current;
    }
    if (current && !find) throw new Error('PAGE_CHANGED: cached target no longer matches; take a fresh snapshot');
    const units = labelUnits(target);
    if (this.#units + units - (current ? labelUnits(this.get(current)) : 0) > 32 * 1024 * 1024) {
      throw new Error('REFERENCE_LIMIT: take a fresh snapshot of a smaller region');
    }
    if (current) {
      this.#drop(current);
      this.changes++;
    }
    const ref = previous?.#matching(target) ?? allocate();
    this.#units += units;
    this.#records.set(ref, target);
    this.#targets.set(identity, ref);
    if (find) {
      this.#findOnly.add(ref);
      if (this.#findOnly.size > 5000) this.#drop(this.#findOnly.values().next().value);
    }
    return ref;
  }

  rebind(ref, backendNodeId) {
    const saved = this.get(ref);
    const existing = this.#targets.get(backendNodeId);
    if (!saved || saved.frameId || (existing && existing !== ref)) return false;
    this.#targets.delete(key(saved));
    this.#records.set(ref, { ...saved, backendNodeId });
    this.#targets.set(backendNodeId, ref);
    return true;
  }

  #drop(ref) {
    this.#units -= labelUnits(this.get(ref));
    this.#targets.delete(key(this.get(ref)));
    this.#records.delete(ref);
    this.#findOnly.delete(ref);
  }

  removeFrame(frameId) {
    if (!frameId) return;
    for (const [ref, target] of this.#records) {
      if (target.frameId === frameId || target.axFrame === frameId) this.#drop(ref);
    }
  }
}

export function resetReferences(state) {
  clearContent(state);
  clearFeishu(state);
  clearBaseline(state);
  state.refs = new PageRefs();
  clearSnapshot(state);
  state.healed = 0;
}
