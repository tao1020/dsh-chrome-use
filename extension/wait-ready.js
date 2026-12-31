// Called on a retained main-frame node. No page text, ids, or field values.
export function inspectReady(selector, layers) {
  const layer = 'dialog, [role="dialog"], [role="alertdialog"], [aria-modal="true"], aside, [role="complementary"], :popover-open';
  const visible = el => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  const summary = el => {
    const z = Number.parseInt(getComputedStyle(el).zIndex, 10);
    const role = el.getAttribute('role');
    return {
      tag: el.localName.slice(0, 32),
      role: ['dialog', 'alertdialog', 'complementary'].includes(role) ? role : null,
      zIndex: Number.isFinite(z) ? z : null,
      topLayer: el.matches(':modal, :popover-open'),
    };
  };
  const result = {};
  if (layers) {
    result.layers = [];
    for (const el of document.querySelectorAll(layer)) {
      if (!visible(el)) continue;
      result.layers.push(summary(el));
      if (result.layers.length === 20) { result.limitReached = true; break; }
    }
    // A hint only: CSS stacking contexts cannot be globally ordered by z-index.
    result.layers.sort((a, b) => b.topLayer - a.topLayer || b.zIndex - a.zIndex);
  }
  if (!selector) return result;
  const fail = (reason, blocker = null) => ({ ...result, ready: false, reason, blocker });
  if (this === document || !this.isConnected || document.querySelector(selector) !== this) return fail('missing');
  if (this.matches(':disabled') || this.closest('[inert], [aria-disabled="true"]')) return fail('disabled');
  if (!visible(this)) return fail('hidden');
  const { left, top, right, bottom } = this.getBoundingClientRect();
  const x = Math.max(0, left), y = Math.max(0, top);
  const width = Math.min(innerWidth, right) - x, height = Math.min(innerHeight, bottom) - y;
  if (width <= 0 || height <= 0) return fail('outside');
  const hit = document.elementFromPoint(x + width / 2, y + height / 2);
  if (!hit || !this.contains(hit)) return fail('blocked', hit && summary(hit.closest(layer) || hit));
  return { ...result, ready: true, blocker: null, rect: [left, top, right, bottom] };
}

// Poll from the extension: page timers and animation frames may stall on hidden tabs.
export async function waitReady({ tabId, readySelector: selector, layers = false, timeoutMs = 5000 }, cdp, check, release, signal, sleep) {
  if (selector !== undefined && !selector.trim()) throw new Error('WAIT_CONDITION: readySelector cannot be empty');
  const start = Date.now();
  const remaining = () => timeoutMs - (Date.now() - start);
  const expression = selector ? `document.querySelector(${JSON.stringify(selector)}) || document` : 'document';
  for (;;) {
    check();
    const target = await cdp('Runtime.evaluate', { expression });
    if (target.exceptionDetails) throw new Error('WAIT_SELECTOR_ERROR: check readySelector');
    const objectId = target.result?.objectId;
    if (!objectId) throw new Error('WAIT_FAILED: cannot resolve readiness target');
    const sample = async () => {
      check();
      const reply = await cdp('Runtime.callFunctionOn', {
        objectId, functionDeclaration: inspectReady.toString(), returnByValue: true,
        arguments: [{ value: selector ?? null }, { value: layers }],
      });
      check();
      const value = reply.result?.value;
      if (reply.exceptionDetails || !value || (selector && typeof value.ready !== 'boolean') ||
          (value.ready && (!Array.isArray(value.rect) || value.rect.length !== 4 || !value.rect.every(Number.isFinite))) ||
          (layers && !Array.isArray(value.layers))) {
        throw new Error('WAIT_FAILED: cannot inspect readiness');
      }
      return value;
    };
    let stable = false;
    let result;
    try {
      result = await sample();
      if (selector && result.ready && remaining() >= 50) {
        const prior = result.rect;
        await sleep(50, signal);
        result = await sample();
        stable = result.ready && prior.every((n, i) => n === result.rect[i]);
      }
    } finally {
      await release(objectId);
    }
    check();
    if (!selector || stable) return { tabId, waitedMs: Date.now() - start, ...result };
    if (remaining() <= 0) {
      const reason = result.reason ?? 'unstable';
      const error = new Error(`WAIT_TIMEOUT: ${timeoutMs}ms (${reason}, blocker=${JSON.stringify(result.blocker)})`);
      error.failure = { code: 'WAIT_TIMEOUT', ready: false, reason, blocker: result.blocker, ...(layers ? { layers: result.layers } : {}) };
      throw error;
    }
    await sleep(Math.min(100, remaining()), signal);
  }
}
