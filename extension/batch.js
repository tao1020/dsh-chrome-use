import { failureFromError, INPUT_ACTIONS, needsInputLock } from './failures.js';

// Steps arrive prevalidated by the shared wire contract. Never carry a lock
// across steps: a wait must not block input in other tabs.
export async function runBatch(driver, { tabId, steps, stopOnNav = true }, signal, options) {
  const results = [];
  const state = driver.attached.get(tabId);
  const { revision, urlRevision } = state;
  const token = stopOnNav ? await driver.documentToken(tabId, signal) : undefined;
  const navigated = new Error('PAGE_CHANGED: batch document changed');
  let possibleInput = false;
  function check() {
    signal.throwIfAborted();
    options.checkLease?.();
    if (driver.attached.get(tabId) !== state) throw new Error('TAB_NOT_ATTACHED: session changed during batch');
    if (stopOnNav && (state.revision !== revision || state.urlRevision !== urlRevision)) throw navigated;
  }
  for (const [index, { action, args }] of steps.entries()) {
    const halt = stopped => ({ tabId, completed: false, stopped, stoppedAt: index, steps: results.length, results });
    const authorize = async () => {
      check();
      await driver.guard(tabId, action, signal);
      check();
    };
    try {
      const run = async () => {
        check();
        if (stopOnNav && token !== undefined && await driver.documentToken(tabId, signal) !== token) throw navigated;
        await authorize();
        if (state.dialog) return { dialog: state.dialog };
        const input = { ...args, tabId };
        possibleInput ||= INPUT_ACTIONS.has(action) || Boolean(input.predicate);
        // Click and ordered forms acquire their own lock lazily, potentially
        // after a queue delay. Recheck the lease and protections inside it.
        const nested = options.withInput ? { ...options, withInput: work => options.withInput(async () => {
          await authorize();
          return work();
        }) } : options;
        return action === 'click' && input.expect ? driver.clickWithExpectation(input, signal, nested) : driver.perform(action, input, signal, nested);
      };
      const result = options.withInput && needsInputLock(action, args) ? await options.withInput(run) : await run();
      results.push({ action, ...result });
      if (result.dialog || state.dialog) return halt('dialog');
      if (result.completed === false || result.expectation?.matched === false) return halt('incomplete');
    } catch (error) {
      if (error === navigated) return halt('navigated');
      const failure = failureFromError(error, action);
      const wrapped = new Error(`${failure.code}: batch step ${index} (${action}) failed: ${error.message}`, { cause: error });
      wrapped.failure = possibleInput ? { ...failure, actionSent: failure.actionSent === true ? true : null,
        retry: 'inspect', hint: 'Inspect the page before continuing. Do not replay the batch.' } : failure;
      throw wrapped;
    }
  }
  return { tabId, completed: true, steps: results.length, results };
}
