// Keep the three identity columns, not the nested CDP tree. Most rows have
// no frame, display override or flags. Materialize records only on page reads.
const disabled = Object.freeze({ disabled: false });

function attributes(node) {
  const properties = node.properties;
  if (!properties?.length) return;
  if (properties.length === 1 && properties[0].name === 'disabled' && properties[0].value.value === false) return disabled;
  let flags;
  for (const p of properties) {
    if (!['checked', 'disabled', 'expanded', 'selected', 'required'].includes(p.name)) continue;
    (flags ??= {})[p.name] = p.value.value;
  }
  return flags;
}

export class AxPool {
  length = 0;
  frames;
  displays;
  flags;
  textUnits = 0;

  constructor(count) {
    // The raw tree is an upper bound; never speculate beyond the paging cap.
    const capacity = Math.min(100001, count);
    this.ids = new Array(capacity);
    this.roles = new Array(capacity);
    this.names = new Array(capacity);
  }

  seal() {
    this.ids.length = this.roles.length = this.names.length = this.length;
    if (this.flags) this.flags.length = this.length;
  }

  add(node, scrub) {
    const index = this.length++;
    const role = node.role?.value, name = node.name?.value;
    this.ids[index] = node.backendDOMNodeId;
    this.roles[index] = role;
    this.names[index] = name;
    if (node.frameId !== undefined) (this.frames ??= [])[index] = node.frameId;
    this.textUnits += (name?.length ?? 0) + (role?.length ?? 0) + (node.frameId?.length ?? 0);
    // Keep the original identity for safety, never rebind using masked text.
    if (scrub) {
      const display = scrub(name);
      if (display !== name) {
        (this.displays ??= [])[index] = display;
        this.textUnits += display?.length ?? 0;
      }
    }
    const flags = attributes(node);
    if (flags) (this.flags ??= new Array(this.ids.length))[index] = flags;
  }

  at(i) {
    return { frameId: this.frames?.[i], backendNodeId: this.ids[i], role: this.roles[i], name: this.names[i],
      displayName: this.displays?.[i], flags: this.flags?.[i] };
  }

  countCandidates(candidates) {
    for (let i = 0; i < this.length; i++) {
      if (this.ids[i]) candidates.count(this.roles[i], this.names[i]);
    }
  }

  unique({ role, name }) {
    let found = false;
    for (let i = 0; i < this.length; i++) {
      if (!this.ids[i] || this.roles[i] !== role || this.names[i] !== name) continue;
      if (found) return false;
      found = true;
    }
    return found;
  }
}

export function axRecord(node, scrub) {
  const name = node.name?.value;
  const display = scrub ? scrub(name) : name;
  return { frameId: node.frameId, backendNodeId: node.backendDOMNodeId, role: node.role?.value, name,
    displayName: display !== name ? display : undefined, flags: attributes(node) };
}
