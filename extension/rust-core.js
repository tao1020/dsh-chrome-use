// The optional accelerator runs only in the extension worker, never in the
// page. Compilation doesn't block registration of MV3 event listeners.
const MAX_BYTES = 8 * 1024 * 1024;
const RETAIN_BYTES = 256 * 1024;
let loading, compiled, instance;
let busy = false;

async function load(bytes, signal) {
  if (!bytes) {
    if (!import.meta.url.startsWith('chrome-extension:')) return false;
    const response = await fetch(new URL('./core.wasm', import.meta.url), { signal });
    if (!response.ok) return false;
    bytes = await response.arrayBuffer();
  }
  const module = await WebAssembly.compile(bytes);
  if (signal.aborted || WebAssembly.Module.imports(module).length) return false;
  const candidate = new WebAssembly.Instance(module).exports;
  if (candidate.core_abi() !== 1 || candidate.mask?.length !== 5 ||
      typeof candidate.reserve !== 'function' || typeof candidate.match_rows !== 'function') return false;
  compiled = module;
  instance = candidate;
  return true;
}

export function initRust(bytes) {
  if (loading) return loading;
  const abort = new AbortController();
  let timer;
  const deadline = new Promise(resolve => {
    timer = setTimeout(() => { abort.abort(); resolve(false); }, 1500);
  });
  // A stalled compile must not hang pairing or enable an unannounced core
  // later. A worker restart gets another chance to load the packaged module.
  loading = Promise.race([load(bytes, abort.signal), deadline]).catch(() => false).finally(() => clearTimeout(timer));
  return loading;
}

export function withScratch(bytes, run, { sensitive = false } = {}) {
  if (!compiled || busy || !Number.isSafeInteger(bytes) || bytes < 1 || bytes > MAX_BYTES) return;
  busy = true;
  let ptr, memory;
  try {
    instance ??= new WebAssembly.Instance(compiled).exports;
    ptr = instance.reserve(bytes);
    if (!ptr || ptr % 8 || ptr + bytes > instance.memory.buffer.byteLength) return;
    memory = instance.memory;
    return run(instance, ptr, memory.buffer);
  } catch {
    // A trap invalidates this instance; callers use their full JS path.
    instance = undefined;
  } finally {
    busy = false;
    if (sensitive && memory) new Uint8Array(memory.buffer, ptr, bytes).fill(0);
    // Wasm memory can't shrink. Do not pin a large document between calls.
    if (bytes > RETAIN_BYTES) instance = undefined;
  }
}
