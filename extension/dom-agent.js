// Only a wake-up signal crosses this binding. Conditions, target resolution
// and trusted input stay in the controller. No page-supplied code is run here.
const WORLD = 'dsh-chrome-use-wait';
const BINDING = '__dshChromeDomChanged';

// Serialized into the isolated world. Expire independently if CDP disappears.
function install(binding, token) {
  globalThis.__dshStopObserver?.();
  if (!document.documentElement || typeof globalThis[binding] !== 'function') return false;
  let notified = -Infinity;
  const observer = new MutationObserver(() => {
    const now = performance.now();
    if (now - notified < 32) return;
    notified = now;
    globalThis[binding](token);
  });
  const stop = owner => {
    if (typeof owner === 'string' && owner !== token) return;
    clearTimeout(timer);
    observer.disconnect();
    removeEventListener('pagehide', stop);
    if (globalThis.__dshStopObserver === stop) delete globalThis.__dshStopObserver;
  };
  const timer = setTimeout(stop, 13000);
  globalThis.__dshStopObserver = stop;
  addEventListener('pagehide', stop, { once: true });
  observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true });
  return true;
}

export function agentEvent(state, method, params) {
  const active = state.domObserver;
  if (method === 'Runtime.executionContextCreated') {
    const context = params.context;
    if (context?.name === WORLD && context.auxData?.type === 'isolated' && context.auxData.frameId === state.mainFrameId && context.uniqueId) {
      state.domWorld = { id: context.id, uniqueId: context.uniqueId };
    }
    return;
  }
  if (method === 'Runtime.bindingCalled') {
    if (active && params.name === BINDING && params.executionContextId === active.contextId && params.payload === active.token) active.generation++;
    return;
  }
  if (method === 'Runtime.executionContextsCleared' || method === 'DOM.documentUpdated' ||
      (method === 'Page.frameNavigated' && !params.frame.parentId) ||
      (method === 'Runtime.executionContextDestroyed' && (params.executionContextId === state.domContext || params.executionContextId === state.domWorld?.id))) {
    state.domWorld = null;
    state.domContext = null;
    state.domEpoch = (state.domEpoch ?? 0) + 1;
    state.domObserver = null;
  }
}

export async function isolatedMainWorld(state, command, signal) {
  const { mainFrameId, domEpoch } = state;
  if (!mainFrameId || state.detached || state.domClosing) return null;
  const cached = state.domWorld && state.domWorld.id === state.domContext;
  const id = cached ? state.domContext : (await command('Page.createIsolatedWorld', { frameId: mainFrameId, worldName: WORLD }, signal)).executionContextId;
  if (!Number.isInteger(id) || state.detached || state.domClosing || mainFrameId !== state.mainFrameId || domEpoch !== state.domEpoch) return null;
  state.domContext = id;
  return state.domWorld?.id === id ? { uniqueContextId: state.domWorld.uniqueId } : { contextId: id };
}

export async function observe(state, command, signal) {
  if (!state?.mainFrameId || state.detached || state.domClosing || state.domObserver) return null;
  const { mainFrameId, domEpoch } = state;
  const valid = () => !state.detached && !state.domClosing && mainFrameId === state.mainFrameId && domEpoch === state.domEpoch;
  let observer;
  try {
    // Never cache a numeric ID alone: Chrome can reuse it across processes.
    const target = await isolatedMainWorld(state, command, signal);
    if (!valid() || !target || state.domObserver) return null;
    const contextId = state.domContext;
    if (!state.domBindingInstalled) {
      await command('Runtime.addBinding', { name: BINDING, executionContextName: WORLD }, signal);
      state.domBindingInstalled = true;
      if (!valid() || state.domObserver) return null;
    }
    observer = { contextId, target, generation: 0, token: crypto.randomUUID() };
    state.domObserver = observer;
    const result = await command('Runtime.evaluate', {
      ...target, returnByValue: true,
      expression: `(${install})(${JSON.stringify(BINDING)},${JSON.stringify(observer.token)})`,
    }, signal);
    if (valid() && state.domObserver === observer && result?.result?.value === true) return observer;
  } catch (error) {
    // Optional optimization. A dead renderer or unavailable isolated world
    // must not prevent ordinary polling. Cancellation is not a missed wake.
    if (observer && state.domObserver === observer) await stop(state, command, observer);
    if (valid()) state.domContext = null;
    if (signal.aborted) throw error;
    return null;
  }
  if (state.domObserver === observer) await stop(state, command, observer);
  return null;
}

export async function stop(state, command, observer) {
  if (!observer || state.domObserver !== observer || state.detached) return;
  state.domObserver = null;
  await command('Runtime.evaluate', {
    ...observer.target,
    expression: `globalThis.__dshStopObserver?.(${JSON.stringify(observer.token)})`,
  }, AbortSignal.timeout(1000)).catch(() => {}); // pagehide and timer are independent fallbacks
}

export async function releaseAgent(state, command) {
  state.domClosing = true;
  if (state.domObserver) await stop(state, command, state.domObserver);
  if (!state.detached && state.domBindingInstalled) {
    await command('Runtime.removeBinding', { name: BINDING }, AbortSignal.timeout(1000)).catch(() => {});
    state.domBindingInstalled = false;
  }
  state.domContext = null;
}
