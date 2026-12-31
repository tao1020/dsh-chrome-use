import { failureFromError, INPUT_ACTIONS, needsInputLock } from './failures.js';
import { planBudget } from './plan-budget.js';
import { resumeClick } from './verified-resume.js';
import { maskOutput, secretMask } from './private-echo.js';

// Steps arrive prevalidated by the shared wire contract. Never carry a lock
// across steps: a wait must not block input in other tabs.
export async function runBatch(driver, { tabId, steps, stopOnNav = true, plan = false, budget, resume }, signal, options) {
  const results = [];
  const limits = budget && planBudget(budget);
  const state = driver.attached.get(tabId);
  const { revision, urlRevision } = state;
  const token = stopOnNav ? await driver.documentToken(tabId, signal) : undefined;
  signal.throwIfAborted();
  if (plan && !token) throw new Error('PAGE_CHANGED: could not establish plan document');
  const navigated = new Error('PAGE_CHANGED: batch document changed');
  let possibleInput = false;
  function check() {
    signal.throwIfAborted();
    options.checkLease?.();
    if (driver.attached.get(tabId) !== state) throw new Error('TAB_NOT_ATTACHED: session changed during batch');
    if (stopOnNav && (state.revision !== revision || state.urlRevision !== urlRevision)) throw navigated;
  }
  async function assertNow(condition) {
    check();
    await driver.guard(tabId, 'assert', signal);
    check();
    const result = await driver.perform('assert', { ...condition, tabId, timeoutMs: 0 }, signal, { strictCheck: true });
    check();
    if (!result.passed) throw new Error('PLAN_CHECK: missing assertion result');
  }
  async function locate(target) {
    await driver.guard(tabId, 'find', signal);
    check();
    const found = await driver.perform('find', { ...target, tabId, maxResults: 1 }, signal, { exactTarget: true });
    check();
    const hit = found.elements?.[0];
    if (found.matched !== 1 || !hit?.ref || hit.frame || hit.name !== target.name || hit.role !== target.role) throw new Error('PLAN_TARGET: target unavailable');
    return hit.ref;
  }
  for (const [index, { action, args, when, checks, target }] of steps.entries()) {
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
        if (checks) {
          const outcomes = await Promise.allSettled(checks.map(assertNow));
          check();
          const failed = outcomes.findIndex(item => item.status === 'rejected');
          if (failed !== -1) {
            const cause = outcomes[failed].reason;
            throw new Error(`${failureFromError(cause, 'assert').code}: check ${failed} failed`, { cause });
          }
          return { passed: true, checks: checks.length };
        }
        if (when) {
          try { await assertNow(when); }
          catch (error) {
            check();
            if (error.message.startsWith('ASSERT_FAILED:')) return { skipped: true };
            throw error;
          }
        }
        const input = { ...args, tabId };
        if (target) input.ref = await locate(target);
        if (target || when) {
          await authorize();
          if (state.dialog) return { dialog: state.dialog };
        }
        possibleInput ||= INPUT_ACTIONS.has(action) || Boolean(input.predicate);
        if (resume) return resumeClick(driver, tabId, state, input.ref, resume, signal, check);
        // Click and ordered forms acquire their own lock lazily, potentially
        // after a queue delay. Recheck the lease and protections inside it.
        // A later keystroke relies on the focus established by browser input.
        const orderedInput = action === 'fill' && steps.slice(index + 1).some(step => step.action === 'key' || step.action === 'paste');
        const stepOptions = { ...options, ...(plan && { strictCheck: true }), ...(orderedInput && { orderedInput }) };
        const nested = options.withInput ? { ...stepOptions, withInput: work => options.withInput(async () => {
          await authorize();
          if (when) await assertNow(when);
          if (target && await locate(target) !== input.ref) throw new Error('PLAN_TARGET: target changed while queued');
          check();
          if (state.dialog) throw new Error('PLAN_CHECK: dialog opened while queued');
          return work();
        }) } : stepOptions;
        return action === 'click' && input.expect ? driver.clickWithExpectation(input, signal, nested) : driver.perform(action, input, signal, nested);
      };
      const result = options.withInput && needsInputLock(action, args) ? await options.withInput(run) : await run();
      const row = { action, ...maskOutput(result, secretMask(state)) };
      if (limits?.exceeds(row)) {
        return { tabId, completed: false, stopped: 'output-budget', stoppedAt: index, steps: index + 1,
          results: [], omitted: index + 1, retry: 'inspect', hint: 'Results omitted; inspect the page, do not replay.' };
      }
      results.push(row);
      if (result.dialog || state.dialog) return halt('dialog');
      if (result.completed === false || result.expectation?.matched === false) return halt('incomplete');
      if (plan) check();
      if (limits?.stalled(steps[index], row) && index + 1 < steps.length) return halt('no-progress');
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
