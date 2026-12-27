import { clearSnapshot } from './snapshot-cache.js';
import { clearContent } from './content-pages.js';
import { clearBaseline } from './ax-delta.js';
import { clearSecrets } from './private-echo.js';
import { clearFeishu } from './feishu.js';

// Waiters belong to one debugger attachment, not a reusable numeric tab ID.
export function waitForTabEvent(state, match, timeout, signal, { duringInput = false } = {}) {
  signal.throwIfAborted();
  if (!state || state.detached) throw new Error('TAB_NOT_ATTACHED: claim the tab again');
  let stop;
  const promise = new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      state.waitEvents.delete(listener);
      signal.removeEventListener('abort', abort);
    };
    const abort = () => { cleanup(); reject(new Error('COMMAND_CANCELED')); };
    const listener = (method, params) => {
      const result = match(method, params);
      if (result === undefined) return;
      cleanup();
      resolve(result);
    };
    listener.detach = () => {
      cleanup();
      reject(new Error(duringInput ? 'COMMAND_CANCELED: debugger detached; inspect before retrying' : 'TAB_NOT_ATTACHED: claim the tab again'));
    };
    stop = () => { cleanup(); resolve(undefined); };
    const timer = setTimeout(stop, timeout);
    signal.addEventListener('abort', abort, { once: true });
    state.waitEvents.add(listener);
  });
  return { promise, stop };
}

export function discardAttachment(attached, tabId) {
  const state = attached.get(tabId);
  if (!state) return false;
  state.detached = true;
  clearFeishu(state);
  clearSecrets(state);
  clearContent(state);
  clearBaseline(state);
  clearSnapshot(state);
  clearTimeout(state.chooserTimer);
  for (const listener of state.waitEvents) listener.detach();
  return attached.delete(tabId);
}

export function navigationEvent(state, method, params) {
  return (method === 'Page.frameNavigated' && !params.frame.parentId) ||
    (method === 'Page.navigatedWithinDocument' && (!state.mainFrameId || params.frameId === state.mainFrameId));
}

export function networkIdle(state) {
  return state.networkInFlight === 0 && Date.now() - state.lastNetworkActivity >= 500;
}

// In-flight requests cannot become idle without a completion or a document
// reset. When quiet, schedule the exact boundary rather than rounding to a poll.
export function pauseNetwork(state, deadline, signal, gone) {
  const now = Date.now();
  const delay = state.networkInFlight || gone ? 1000 : Math.max(0, state.lastNetworkActivity + 500 - now);
  return waitForTabEvent(state, method => {
    if (method === 'DOM.documentUpdated' || method === 'Page.frameNavigated') return true;
    if (gone && method.startsWith('Network.')) return true;
    if (!state.networkInFlight && (method === 'Network.loadingFinished' || method === 'Network.loadingFailed')) return true;
  }, Math.max(0, Math.min(deadline - now, delay)), signal).promise;
}
