// A short-lived accelerator for the persistent 30s MV3 alarm. Never holds
// credentials, commands or leases. Each port has at most one pending retry.
const delays = [250, 1000, 4000];
const transient = new Set([1001, 1006, 1012, 1013]);

export class Reconnects {
  #pending = new Map();
  #draining = new Map();

  cancel(port) {
    clearTimeout(this.#pending.get(port)?.timer);
    this.#pending.delete(port);
  }

  clear() {
    for (const port of this.#pending.keys()) this.cancel(port);
  }

  draining(port) { return this.#draining.has(port); }

  // Only a manual connection waits here. Never attach a growing chain of
  // promise reactions to a native cleanup that may not settle.
  wait(client) {
    const state = this.#draining.get(client.port);
    if (!state) return;
    return new Promise((resolve, reject) => {
      const finish = error => {
        clearTimeout(timer);
        state.finish = undefined;
        client.abortStart = undefined;
        if (error) reject(error);
        else resolve();
      };
      const timer = setTimeout(() => finish(new Error('BROWSER_CLEANUP_PENDING: previous connection is still closing')), 6000);
      client.abortStart = () => finish(new Error('COMMAND_CANCELED: connection canceled during cleanup'));
      state.finish = finish;
    });
  }

  lost(port, code, attempt, cleanup, dial) {
    this.cancel(port);
    const state = {};
    this.#draining.set(port, state);
    const done = error => {
      if (this.#draining.get(port) === state) this.#draining.delete(port);
      state.finish?.(error);
    };
    cleanup.then(() => done(), done);
    if (!transient.has(code) || attempt >= delays.length) return;
    const ticket = {};
    this.#pending.set(port, ticket);
    cleanup.then(() => {
      if (this.#pending.get(port) !== ticket) return;
      ticket.timer = setTimeout(() => {
        if (this.#pending.get(port) !== ticket) return;
        this.#pending.delete(port);
        dial(attempt + 1);
      }, delays[attempt] + Math.floor(Math.random() * 250));
    }, () => {
      if (this.#pending.get(port) === ticket) this.#pending.delete(port);
    });
  }
}
