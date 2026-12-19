const selector = JSON.stringify('a[href],button,input,select,textarea,[role="button"],[role="link"],[role="checkbox"],[role="tab"],[contenteditable="true"]');
export const FRAME_COUNT = `document.querySelectorAll(${selector}).length`;

// Serialized into the frame's isolated world. Never derive a label from an
// editor's contents. A WeakMap keeps identity off the DOM and releases removed
// nodes. A fresh world must not reuse the previous world's first identifier.
function describe(node, issue) {
  const key = Symbol.for('dsh.frame.targets');
  if (issue && !globalThis[key]) {
    globalThis[key] = { ids: new WeakMap(), next: 0, prefix: crypto.getRandomValues(new Uint32Array(4)).join('.') };
  }
  const table = globalThis[key];
  let id = table?.ids.get(node);
  if (!id && issue) {
    id = `${table.prefix}:${++table.next}`;
    table.ids.set(node, id);
  }
  if (!id) return null;
  const tag = node.tagName.toLowerCase();
  const editor = tag === 'input' || tag === 'textarea' || node.isContentEditable;
  const text = (!editor && node.innerText) || node.getAttribute('aria-label') || node.getAttribute('placeholder') || node.getAttribute('name') || '';
  const role = node.getAttribute('role') || ({ a: 'link', button: 'button', input: 'textbox', select: 'combobox', textarea: 'textbox' }[tag] || '');
  return { id, role, name: text.trim().replace(/\s+/g, ' ').slice(0, 120), type: node.type ?? '' };
}

export const frameCollect = (offset, limit) => `(() => {
  const nodes = document.querySelectorAll(${selector});
  const rows = [];
  const describe = ${describe};
  for (let index = ${offset}; index < Math.min(nodes.length, ${offset + limit}); index++) {
    rows.push({ index, ...describe(nodes[index], true) });
  }
  return JSON.stringify(rows);
})()`;

// Inline this lookup in the actual write, not in a separate preflight call.
export function frameLookup(saved) {
  if (!saved.id || !Number.isSafeInteger(saved.index)) throw new Error('STALE_ELEMENT: missing frame identity');
  return `(() => {
    const target = document.querySelectorAll(${selector})[${saved.index}];
    if (!target?.isConnected) return null;
    const actual = (${describe})(target, false);
    return actual && actual.id === ${JSON.stringify(saved.id)} && actual.role === ${JSON.stringify(saved.role)}
      && actual.type === ${JSON.stringify(saved.type)} && actual.name === ${JSON.stringify(saved.name)} ? target : null;
  })()`;
}
