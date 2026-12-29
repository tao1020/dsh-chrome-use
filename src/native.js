import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const required = ['pixelDiff', 'pixelDiffAsync', 'tableCsv', 'tableXlsx', 'tableFileAsync',
  'diffDom', 'extractDomText'];
let addon, loadError;

// Only this checkout's build is eligible. No PATH search, downloads, build
// hooks or native binary shared with a different platform.
export function nativeCore() {
  if (process.env.DSH_CHROME_USE_DISABLE_RUST === '1') return null;
  if (addon === undefined) {
    try {
      const candidate = require(`../native/bin/core-${process.platform}-${process.arch}.node`);
      if (candidate.coreAbi() !== 1 || required.some(name => typeof candidate[name] !== 'function')) {
        throw new Error('incompatible native ABI');
      }
      addon = candidate;
    } catch (error) {
      loadError = error;
      addon = null;
    }
  }
  if (!addon && process.env.DSH_CHROME_USE_REQUIRE_RUST === '1') throw loadError;
  return addon;
}

export function nativeStatus() {
  if (nativeCore()) return 'rust-napi-v1';
  if (process.env.DSH_CHROME_USE_DISABLE_RUST === '1') return 'js-disabled';
  return loadError?.code === 'MODULE_NOT_FOUND' ? 'js-not-built' : 'js-load-failed';
}

// Queue work before making native copies. Cancellation never releases a slot
// until any already-running libuv work has really stopped.
const waiting = new Set();
let active = 0;
export async function nativeJob(signal, task) {
  signal?.throwIfAborted();
  if (active >= 2) {
    if (waiting.size >= 32) throw new Error('NATIVE_BUSY: too many pending image or table jobs');
    await new Promise((resolve, reject) => {
      const start = () => {
        signal?.removeEventListener('abort', cancel);
        waiting.delete(start);
        resolve();
      };
      const cancel = () => { waiting.delete(start); reject(signal.reason); };
      waiting.add(start);
      signal?.addEventListener('abort', cancel, { once: true });
    });
  } else active++;
  try {
    signal?.throwIfAborted();
    const value = await task();
    signal?.throwIfAborted();
    return value;
  } finally {
    const next = waiting.values().next().value;
    if (next) next();
    else active--;
  }
}
