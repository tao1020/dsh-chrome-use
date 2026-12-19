import test from 'node:test';
import assert from 'node:assert/strict';
import { validateArgs } from '../extension/protocol.js';
import { runBatch } from '../extension/batch.js';

test('batch applies deployment permissions to every nested action and keeps frozen arguments intact', () => {
  const args = Object.freeze({ text: 'ready', timeoutMs: '100' });
  const input = { tabId: 7, steps: [{ action: 'wait', args }, { action: 'key', args: { key: 'Tab' } }] };
  assert.throws(() => validateArgs('chrome_batch', input, new Set(['batch', 'wait'])), /ACTION_NOT_ALLOWED: batch step 1/);
  const result = validateArgs('chrome_batch', input, new Set(['batch', 'wait', 'key']));
  assert.deepEqual(result.steps[0].args, { text: 'ready', timeoutMs: 100 });
  assert.equal(args.timeoutMs, '100');
});

for (const action of ['click', 'key']) {
  test(`batch rechecks lease after ${action} queues for real input`, async () => {
    let owned = true;
    let dispatched = 0;
    const driver = {
      attached: new Map([[7, {}]]), documentToken: async () => 'A', guard: async () => {},
      async perform(name, args, signal, options) {
        const work = () => { dispatched++; return {}; };
        return name === 'click' ? options.withInput(work) : work();
      },
    };
    const options = {
      withInput(work) { owned = false; return work(); },
      checkLease() { if (!owned) throw new Error('TAB_NOT_LEASED'); },
    };
    await assert.rejects(runBatch(driver, { tabId: 7, steps: [{ action, args: {} }] }, new AbortController().signal, options), /TAB_NOT_LEASED/);
    assert.equal(dispatched, 0);
  });
}
