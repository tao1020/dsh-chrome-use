import { isolatedMainWorld } from './dom-agent.js';
import { assertCurrentRef } from './reference-safety.js';

// Runs in the isolated main world. A preview never scrolls or falls back to
// capturing a larger area if the requested target cannot be measured.
function measure(node, selector) {
  const view = window.visualViewport;
  if (!view || view.scale !== 1 || window !== top) return { error: 'SCREENSHOT_VIEWPORT' };
  if (selector) {
    const matches = document.querySelectorAll(selector);
    if (matches.length !== 1 || matches[0] !== node) return { error: 'SCREENSHOT_TARGET' };
  }
  if (node && (!node.isConnected || node.ownerDocument !== document || !node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))) {
    return { error: 'SCREENSHOT_EMPTY' };
  }
  const r = node?.getBoundingClientRect();
  let left = Math.max(0, view.pageLeft, r ? r.left + scrollX : 0);
  let topEdge = Math.max(0, view.pageTop, r ? r.top + scrollY : 0);
  let right = Math.min(view.pageLeft + view.width, r ? r.right + scrollX : Infinity);
  let bottom = Math.min(view.pageTop + view.height, r ? r.bottom + scrollY : Infinity);
  for (let parent = node?.parentElement; parent && parent !== document.documentElement; parent = parent.parentElement) {
    const style = getComputedStyle(parent);
    if (style.overflowX === 'visible' && style.overflowY === 'visible') continue;
    const bounds = parent.getBoundingClientRect();
    const px = bounds.left + scrollX + parent.clientLeft, py = bounds.top + scrollY + parent.clientTop;
    if (style.overflowX !== 'visible') {
      left = Math.max(left, px);
      right = Math.min(right, px + parent.clientWidth);
    }
    if (style.overflowY !== 'visible') {
      topEdge = Math.max(topEdge, py);
      bottom = Math.min(bottom, py + parent.clientHeight);
    }
  }
  if (node && right > left && bottom > topEdge) {
    for (const [a, b] of [[0.5, 0.5], [0.2, 0.2], [0.8, 0.2], [0.2, 0.8], [0.8, 0.8]]) {
      const hit = document.elementFromPoint(left + a * (right - left) - scrollX, topEdge + b * (bottom - topEdge) - scrollY);
      if (!node.contains(hit)) return { error: 'SCREENSHOT_OBSCURED' };
    }
  }
  const x = Math.ceil(left), y = Math.ceil(topEdge);
  return { x, y, width: Math.floor(right) - x, height: Math.floor(bottom) - y, dpr: devicePixelRatio, scrollX, scrollY,
    partial: Boolean(r && (left > r.left + scrollX || topEdge > r.top + scrollY || right < r.right + scrollX || bottom < r.bottom + scrollY)) };
}

export function previewClip({ x, y, width, height, dpr }, maxWidth = 1280) {
  if (![x, y, width, height].every(Number.isSafeInteger) || x < 0 || y < 0 || width < 1 || height < 1 ||
      width > 8000 || height > 20000 || !Number.isFinite(dpr) || dpr <= 0) {
    throw new Error('SCREENSHOT_EMPTY: check the visible area or scroll the target into view');
  }
  const scale = Math.min(1, Math.min(maxWidth, 1280) / (width * dpr), 1280 / (height * dpr),
    Math.sqrt(717000 / (width * height)) / dpr); // spare room for integer pixel rounding
  if (Math.min(width, height) * dpr * scale < 1) throw new Error('SCREENSHOT_EMPTY: target too thin for preview');
  return { x, y, width, height, scale };
}

export async function capturePreview(driver, { tabId, ref, selector, maxWidth }, signal) {
  const state = driver.attached.get(tabId);
  const { revision, urlRevision } = state;
  const saved = ref && state.refs.get(ref);
  if (ref && (!saved?.backendNodeId || saved.frameId || (saved.axFrame && saved.axFrame !== state.mainFrameId))) {
    throw new Error('STALE_ELEMENT: use a current main-document ref');
  }
  const command = driver.command.bind(driver, tabId);
  const world = await isolatedMainWorld(state, command, signal);
  const check = () => {
    signal.throwIfAborted();
    if (!world?.uniqueContextId || state.domWorld?.uniqueId !== world.uniqueContextId || driver.attached.get(tabId) !== state ||
        state.revision !== revision || state.urlRevision !== urlRevision) throw new Error('PAGE_CHANGED: preview context lost');
    if (ref) assertCurrentRef(driver.attached, tabId, state, ref, saved);
  };
  check();
  let objectId;
  try {
    if (ref) {
      const resolved = await command('DOM.resolveNode', { backendNodeId: saved.backendNodeId, executionContextId: state.domContext }, signal);
      objectId = resolved.object?.objectId;
      if (!objectId) throw new Error('STALE_ELEMENT: refresh the target');
    } else if (selector) {
      const resolved = await command('Runtime.evaluate', { ...world, expression: `document.querySelector(${JSON.stringify(selector)})` }, signal);
      objectId = resolved.result?.objectId;
      if (resolved.exceptionDetails || !objectId) throw new Error('SCREENSHOT_TARGET: check main-document selector');
    }
    const inspect = async () => {
      check();
      const params = { ...world, returnByValue: true };
      const reply = objectId
        ? await command('Runtime.callFunctionOn', { ...params, functionDeclaration: String(measure), arguments: [{ objectId }, { value: selector ?? null }] }, signal)
        : await command('Runtime.evaluate', { ...params, expression: `(${measure})(null, null)` }, signal);
      check();
      const rect = reply.result?.value;
      if (reply.exceptionDetails || !rect || rect.error) throw new Error(`${rect?.error ?? 'SCREENSHOT_TARGET'}: check visible main-document target and zoom`);
      return rect;
    };
    const before = await inspect();
    const clip = previewClip(before, maxWidth);
    const { data } = await command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false, clip }, signal);
    const after = await inspect();
    if (Object.keys(before).some(key => before[key] !== after[key])) throw new Error('PAGE_CHANGED: preview area moved');
    const { x, y, width, height, scale } = clip;
    return { tabId, data, format: 'png', pageRect: { x, y, width, height }, partial: before.partial, scale };
  } finally {
    if (objectId && !state.detached) await command('Runtime.releaseObject', { objectId }, AbortSignal.timeout(1000)).catch(() => {});
  }
}
