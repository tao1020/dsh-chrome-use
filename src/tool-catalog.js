// The unscoped view reserves all names for host conflict and restriction
// checks. A model step captures the native definitions for its own Agent.
const CORE = new Set(['tabs', 'claim', 'release', 'open', 'close', 'navigate', 'snapshot', 'find', 'content',
  'click', 'fill', 'key', 'wait', 'assert', 'screenshot', 'handoff', 'status', 'doctor']);

export function registerCatalog(tools, definitions, mode, permitted) {
  if (mode !== 'tiered' || typeof tools.include !== 'function') {
    for (const definition of definitions) tools.register(definition);
    return;
  }
  const loaded = new WeakMap();
  const deferred = new Map();
  for (const definition of definitions) {
    const action = definition.name.slice(7);
    if (!permitted(action)) continue;
    if (CORE.has(action)) tools.register(definition);
    else deferred.set(action, definition);
  }
  if (!deferred.size) return;
  tools.include({
    get(name, agent) {
      if (!name.startsWith('chrome_')) return undefined;
      const action = name.slice(7);
      if (!agent || loaded.get(agent)?.has(action)) return deferred.get(action);
    },
    getAll(agent) {
      if (!agent) return [...deferred.values()];
      return Array.from(loaded.get(agent) ?? [], action => deferred.get(action));
    },
  });
  const names = [...deferred.keys()];
  tools.register({
    name: 'chrome_load_tools',
    description: 'Expose additional chrome_* tools for this agent starting next step. Choose short names below. Does not run them or grant permissions.',
    parameters: { type: 'object', additionalProperties: false, required: ['tools'], properties: {
      tools: { type: 'array', items: { type: 'string', enum: names } },
    } },
    output: {
      schema: { type: 'object', additionalProperties: false, required: ['requested', 'note'], properties: {
        requested: { type: 'array', items: { type: 'string' } },
        note: { type: 'string' },
      } },
      render: (_, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, { agent, signal }) {
      signal.throwIfAborted();
      if (!agent || typeof agent !== 'object') throw new Error('AGENT_REQUIRED: use static tools outside an Agent');
      const requested = args?.tools;
      if (!Array.isArray(requested) || !requested.length || requested.length > names.length || Object.keys(args).length !== 1 ||
          requested.some(action => !deferred.has(action))) throw new Error('INVALID_ARGUMENT: choose available short tool names only');
      const selected = loaded.get(agent) ?? new Set();
      for (const action of requested) selected.add(action);
      loaded.set(agent, selected);
      return { requested: [...new Set(requested)].map(action => `chrome_${action}`), note: 'Use only tools visible next step; host restrictions still apply.' };
    },
  });
}
