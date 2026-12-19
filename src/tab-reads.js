// Only adjacent, not-yet-sent tabs reads may share a sample. Flush before
// any other command so a write cannot overtake a previously requested read.
export class TabReads {
  schedule(peer, owner, signal, metrics, send) {
    signal.throwIfAborted();
    if (this.batch && (this.batch.peer !== peer || this.batch.owner !== owner)) this.flush();
    if (!this.batch) {
      const batch = { peer, owner, send, readers: new Set(), cancel: new AbortController() };
      this.batch = batch;
      queueMicrotask(() => { if (this.batch === batch) this.flush(); });
    }
    const batch = this.batch;
    if (batch.readers.size >= 16) throw new Error('BROWSER_BUSY: too many simultaneous tab reads');
    return new Promise((resolve, reject) => {
      const abort = () => {
        if (batch.received) return;
        batch.readers.delete(reader);
        reject(new Error('CANCELED: tab read canceled'));
        if (!batch.readers.size) {
          if (this.batch === batch) this.batch = undefined;
          else batch.cancel.abort();
        }
      };
      const reader = { resolve, reject, metrics, signal, abort };
      batch.readers.add(reader);
      signal.addEventListener('abort', abort, { once: true });
    });
  }

  flush() {
    const batch = this.batch;
    if (!batch) return;
    this.batch = undefined;
    const received = value => {
      batch.received = true;
      // Record browser time once, even if the original caller canceled.
      batch.readers.values().next().value?.metrics(value);
    };
    const settle = (error, value) => {
      for (const reader of batch.readers) {
        reader.signal.removeEventListener('abort', reader.abort);
        if (error) reader.reject(error);
        else {
          try { reader.resolve(batch.readers.size === 1 ? value : structuredClone(value)); }
          catch { reader.reject(new Error('INVALID_BROWSER_RESPONSE: could not copy tab list')); }
        }
      }
      batch.readers.clear();
    };
    batch.send(batch.cancel.signal, received).then(value => settle(null, value), error => settle(error));
  }
}
