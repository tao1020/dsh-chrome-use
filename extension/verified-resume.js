import { isolatedMainWorld } from './dom-agent.js';

// Serialized into a unique, isolated main-frame context. Check the business
// scope and operate on the resolved AX node in one synchronous invocation.
function clickScoped(button, expected, name) {
  if (window !== top || document.readyState !== 'complete' || location.origin !== expected.origin ||
      location.pathname !== expected.path || !button.isConnected || button.ownerDocument !== document) return false;
  const containers = document.querySelectorAll(expected.marker);
  if (containers.length !== 1 || containers[0].getAttribute(expected.attribute) !== expected.value ||
      !containers[0].contains(button) || containers[0] === button) return false;
  if (!(button instanceof HTMLButtonElement) || button.type !== 'button' || button.childElementCount ||
      button.matches(':disabled,[aria-haspopup],[aria-labelledby],[popovertarget],[commandfor],[is]') ||
      button.closest('[inert],[hidden],[aria-disabled="true"],[aria-hidden="true"]') || button.isContentEditable ||
      button.innerText.trim() !== name || (button.getAttribute('aria-label') ?? name) !== name) return false;
  const rect = button.getBoundingClientRect();
  if (!button.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) || !rect.width || !rect.height ||
      document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) !== button) return false;
  HTMLElement.prototype.click.call(button);
  return true;
}

export async function resumeClick(driver, tabId, state, ref, expected, signal, check) {
  const command = driver.command.bind(driver, tabId);
  const saved = state.refs.get(ref);
  const world = await isolatedMainWorld(state, command, signal);
  const current = () => {
    check();
    if (!saved || !world?.uniqueContextId || state.domWorld?.uniqueId !== world.uniqueContextId || state.dialog ||
        state.refs.get(ref) !== saved || saved.axFrame !== state.mainFrameId) throw new Error('PAGE_CHANGED: resume context unavailable');
  };
  current();
  const resolved = await command('DOM.resolveNode', { backendNodeId: saved.backendNodeId, executionContextId: state.domContext }, signal);
  const objectId = resolved.object?.objectId;
  if (!objectId) throw new Error('STALE_ELEMENT: resume button unavailable');
  try {
    current();
    await driver.guard(tabId, 'click', signal);
    current();
    const watched = await driver.watchOpenedTab(tabId, () => driver.dispatchWithDialog(state, async () => {
      current();
      const reply = await command('Runtime.callFunctionOn', {
        ...world, returnByValue: true, functionDeclaration: String(clickScoped),
        arguments: [{ objectId }, { value: expected }, { value: saved.name }],
      }, signal);
      if (reply.exceptionDetails || typeof reply.result?.value !== 'boolean') throw new Error('RESUME_UNKNOWN: inspect the page; never replay');
      return reply.result.value;
    }, signal));
    if (watched.result.dialog) return { tabId, completed: false, dialog: watched.result.dialog };
    if (watched.result.result !== true) throw new Error('RESUME_MISMATCH: destination, identity or button not verified');
    return { tabId, completed: true, inputMode: 'dom', verified: true,
      ...(watched.openedTabId === undefined ? {} : { openedTabId: watched.openedTabId }) };
  } finally {
    if (!state.dialog && !state.detached) await command('Runtime.releaseObject', { objectId }, AbortSignal.timeout(1000)).catch(() => {});
  }
}
