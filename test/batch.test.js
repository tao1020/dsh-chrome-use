import test from 'node:test';
import assert from 'node:assert/strict';
import { validateArgs } from '../extension/protocol.js';
import { runBatch } from '../extension/batch.js';

const target = { role: 'button', name: 'Save' };
const click = { action: 'click', target, when: { text: 'Ready' } };
const group = { action: 'assert', checks: [{ selector: '#done' }, { text: 'Saved' }] };
const plan = (steps, extra, allowed) => validateArgs('chrome_batch', { tabId: 7, plan: true, steps, ...extra }, allowed);

test('verified resume requires a fresh exact button, business scope and all implicit permissions', () => {
  const resume = { origin: 'https://example.org', path: '/orders', marker: '#order', attribute: 'data-id', value: '17' };
  const step = { action: 'click', target };
  const valid = plan([step], { resume });
  assert.deepEqual(validateArgs('chrome_batch', valid), valid);
  assert.throws(() => plan([step], { resume }, new Set(['click', 'find'])), /ACTION_NOT_ALLOWED/);
  assert.throws(() => plan([step], { resume, budget: { operations: 2 } }), /exceeds/);
  for (const steps of [[step, step], [{ action: 'click', args: { ref: 'old' } }], [click],
    [{ ...step, args: { mode: 'trusted' } }], [{ action: 'key', args: { key: 'Tab' } }]]) {
    assert.throws(() => plan(steps, { resume }), /INVALID_ARGUMENT/);
  }
  for (const bad of [{ origin: 'https://example.org.evil/' }, { origin: 'file://' }, { origin: 'https://me@example.org' },
    { path: '//evil.org' }, { path: '/a/../b' }, { path: '/x?z' }, { attribute: 'value' }, { value: ' ' }]) {
    assert.throws(() => plan([step], { resume: { ...resume, ...bad } }), /INVALID_ARGUMENT/);
  }
});

for (const replace of [false, true]) {
  test(`verified resume never retries after ${replace ? 'context replacement' : 'lost click response'}`, async () => {
    const resume = { origin: 'https://example.org', path: '/orders', marker: '#order', attribute: 'data-id', value: '17' };
    const state = { mainFrameId: 'main', domContext: 7, domWorld: { id: 7, uniqueId: 'old' },
      refs: new Map([['new', { backendNodeId: 33, axFrame: 'main', name: 'Save' }]]) };
    const calls = [];
    const driver = { attached: new Map([[7, state]]), documentToken: async () => 'A', guard: async () => {},
      async perform(action) { assert.equal(action, 'find'); return { matched: 1, elements: [{ ...target, ref: 'new' }] }; },
      watchOpenedTab: (_, run) => run(), dispatchWithDialog: (_, run) => run(),
      async command(tabId, method, args) {
        calls.push(method);
        if (method === 'DOM.resolveNode') {
          if (replace) state.domWorld = { id: 7, uniqueId: 'replacement' };
          return { object: { objectId: 'object' } };
        }
        if (method === 'Runtime.callFunctionOn') {
          assert.equal(args.uniqueContextId, 'old');
          throw new Error('BROWSER_DISCONNECTED: lost response');
        }
      } };
    const input = plan([{ action: 'click', target }], { resume });
    await assert.rejects(runBatch(driver, input, new AbortController().signal, {}), error =>
      error.failure.code === (replace ? 'PAGE_CHANGED' : 'BROWSER_DISCONNECTED') && error.failure.retry === 'inspect' && error.failure.actionSent !== false);
    assert.deepEqual(calls, ['DOM.resolveNode', ...(replace ? [] : ['Runtime.callFunctionOn']), 'Runtime.releaseObject']);
  });
}

test('plan budget rejects overcommit before any steps including implicit operations', () => {
  assert.throws(() => plan([click], { budget: { operations: 2 } }), /exceeds 2/);
  assert.throws(() => plan([click], { budget: {}, plan: false }), /requires plan/);
  assert.throws(() => plan([click], { budget: { timeoutMs: 0 } }), /INVALID_ARGUMENT/);
  assert.throws(() => plan([click], { budget: { outputBytes: 511 } }), /INVALID_ARGUMENT/);
  assert.equal(plan([click], { budget: { operations: 3 } }).budget.operations, 3);
});

test('plan output budget counts UTF-8 bytes and stops after the over-limit result', async () => {
  let sent = 0;
  const driver = { attached: new Map([[7, {}]]), documentToken: async () => 'A', guard: async () => {},
    async perform() { sent++; return { value: '界'.repeat(180) }; } };
  const key = { action: 'key', args: { key: 'Tab' } };
  const result = await runBatch(driver, plan([key, key], { budget: { outputBytes: 512 } }), new AbortController().signal, {});
  assert.equal(sent, 1);
  assert.equal(result.completed, false);
  assert.equal(result.stopped, 'output-budget');
  assert.equal(result.steps, 1);
  assert.equal(result.stoppedAt, 0);
  assert.equal(result.retry, 'inspect');
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 512);
  assert.doesNotMatch(JSON.stringify(result), /界/);
});

test('plan no-progress guard counts repeated reads but not deliberate key input', async () => {
  let sent = 0;
  const driver = { attached: new Map([[7, {}]]), documentToken: async () => 'A', guard: async () => {},
    async perform() { return { passed: true, waitedMs: ++sent }; } };
  const key = { action: 'key', args: { key: 'Tab' } };
  const read = { action: 'assert', args: { text: 'ok' } };
  const run = steps => runBatch(driver, plan(steps, { budget: { noProgress: 3 } }), new AbortController().signal, {});
  const result = await run([read, read, read, key]);
  assert.equal(result.stopped, 'no-progress');
  assert.equal(sent, 3);
  assert.equal((await run([key, key, key, key])).completed, true);
  assert.equal((await run([read, read, key, read, key])).completed, true);
});

test('plan preflight is repeatable, bounded and permission-aware even for skipped steps', () => {
  const compiled = plan([click, group]);
  assert.deepEqual(validateArgs('chrome_batch', compiled), compiled);
  assert.throws(() => plan([click], {}, new Set(['click', 'assert'])), /ACTION_NOT_ALLOWED/);
  assert.throws(() => plan([click], {}, new Set(['click', 'find'])), /ACTION_NOT_ALLOWED/);
  assert.throws(() => plan([click], { stopOnNav: false }), /INVALID_ARGUMENT/);
  assert.throws(() => plan(Array(5).fill(click)), /INVALID_ARGUMENT/);
  for (const step of [{ ...click, args: { ref: 'r' } }, { ...click, when: { predicate: 'true' } },
    { ...click, target: { ...target, tabId: 8 } }, { ...group, action: 'click' }, { ...group, target }, { ...group, checks: [{ text: 'A', selector: '#x' }] },
    { action: 'wait', args: { predicate: 'true' } }, { ...group, checks: [{ text: 'a' }, { predicate: 'true' }] }]) {
    assert.throws(() => plan([step]), /INVALID_ARGUMENT/);
  }
});

test('plan joins every parallel check before failing, names the index and sends no later input', async () => {
  const events = [];
  const driver = { attached: new Map([[7, {}]]), documentToken: async () => 'A', guard: async () => {},
    async perform(action, args) {
      assert.equal(action, 'assert');
      events.push(args.text ?? args.selector);
      if (args.selector) throw new Error('ASSERT_FAILED: missing');
      await new Promise(resolve => setImmediate(resolve));
      events.push('settled');
      return { passed: true };
    } };
  await assert.rejects(runBatch(driver, plan([group, click]), new AbortController().signal, {}), /step 0.*check 0/);
  assert.deepEqual(events, ['#done', 'Saved', 'settled']);
});

test('a queued plan click refuses a replacement target and never enters input dispatch', async () => {
  let lookups = 0;
  let sent = 0;
  const driver = { attached: new Map([[7, {}]]), documentToken: async () => 'A', guard: async () => {},
    async perform(action, args, signal, options) {
      if (action === 'assert') return { passed: true };
      if (action === 'find') return { matched: 1, elements: [{ ...target, ref: `r${++lookups}` }] };
      return options.withInput(() => { sent++; return {}; });
    } };
  await assert.rejects(runBatch(driver, plan([click]), new AbortController().signal, { withInput: work => work() }), /PLAN_TARGET/);
  assert.equal(sent, 0);
  assert.equal(lookups, 2);
});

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
