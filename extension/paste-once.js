import { isolatedMainWorld } from './dom-agent.js';
import { assertCurrentRef } from './reference-safety.js';
import { readClipboardText } from './tab-reference.js';

// Serialized into the isolated main world. Do not click arbitrary coordinates
// to focus: overlays and focus handlers can redirect input to another field.
function selectPasteTarget(node) {
  const focusStatus = () => {
    if (!node.isConnected || node.ownerDocument !== document) return false;
    if (!document.hasFocus()) return 'DOCUMENT_NOT_FOCUSED';
    return node.getRootNode().activeElement === node && !node.matches(':disabled,[aria-disabled="true"]') && !node.readOnly;
  };
  if (!node.isConnected || node.ownerDocument !== document || !node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
  const rich = node.isContentEditable;
  if (!rich && !(node instanceof HTMLTextAreaElement) &&
      !(node instanceof HTMLInputElement && ['text', 'search', 'url', 'tel', 'password', 'email', 'number'].includes(node.type))) return 'NOT_EDITABLE';
  node.focus();
  const initial = focusStatus();
  if (initial !== true) return initial;
  if (rich) {
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    const status = focusStatus();
    return status === true ? selection.rangeCount === 1 && selection.getRangeAt(0).commonAncestorContainer === node : status;
  }
  node.select();
  // Email and number inputs do not expose selectionStart/End in Chrome.
  const status = focusStatus();
  if (status !== true) return status;
  return node.selectionStart === null || (node.selectionStart === 0 && node.selectionEnd === node.value.length);
}

export async function pasteOnce(driver, tabId, ref, signal, readText = readClipboardText) {
  const state = driver.attached.get(tabId);
  const saved = state?.refs.get(ref);
  if (!saved?.backendNodeId || saved.frameId) throw new Error('STALE_ELEMENT: refresh the target');
  const { revision, urlRevision } = state;
  const command = driver.command.bind(driver, tabId);
  const text = await readText();
  if (!text) throw new Error('CLIPBOARD_EMPTY: copy text before pasting');
  await driver.reveal(tabId, signal);
  const os = await driver.platformOs();
  const world = await isolatedMainWorld(state, command, signal);
  const check = () => {
    signal.throwIfAborted();
    assertCurrentRef(driver.attached, tabId, state, ref, saved);
    if (!world?.uniqueContextId || state.domWorld?.uniqueId !== world.uniqueContextId || state.revision !== revision ||
        state.urlRevision !== urlRevision || state.dialog || state.handoff || driver.paused) throw new Error('PAGE_CHANGED: paste context lost');
  };
  check();
  const resolved = await command('DOM.resolveNode', { backendNodeId: saved.backendNodeId, executionContextId: state.domContext }, signal);
  const objectId = resolved.object?.objectId;
  if (!objectId) throw new Error('STALE_ELEMENT: paste target unavailable');
  let sent = false;
  try {
    await driver.guard(tabId, 'paste', signal);
    check();
    const selected = await command('Runtime.callFunctionOn', { ...world, functionDeclaration: String(selectPasteTarget),
      arguments: [{ objectId }], returnByValue: true }, signal);
    check();
    if (selected.result?.value === 'NOT_EDITABLE') throw new Error('NOT_TEXT_INPUT: select an editable text field');
    if (!selected.exceptionDetails && selected.result?.value === 'DOCUMENT_NOT_FOCUSED') throw new Error('INPUT_DOCUMENT_NOT_FOCUSED: the target document lacks focus before paste');
    if (selected.exceptionDetails || selected.result?.value !== true) throw new Error('STALE_ELEMENT: paste target lost focus or selection');
    driver.rememberSecret(tabId, text);
    const shortcut = { key: 'v', code: 'KeyV', windowsVirtualKeyCode: 86, nativeVirtualKeyCode: 86, modifiers: os === 'mac' ? 4 : 2 };
    sent = null;
    await command('Input.dispatchKeyEvent', { ...shortcut, type: 'keyDown', commands: ['paste'] }, signal);
    sent = true;
    check();
    await command('Input.dispatchKeyEvent', { ...shortcut, type: 'keyUp' }, signal);
    // Background documents can throttle a 25ms timer to a second. Read once
    // after a late wake but never schedule eleven more throttled intervals.
    const until = performance.now() + 300;
    for (let i = 0; i < 12; i++) {
      check();
      const reply = await command('Runtime.callFunctionOn', { objectId, returnByValue: true,
        functionDeclaration: 'function() { return this.isConnected ? String(this.isContentEditable ? this.innerText : this.value ?? "") : null; }' }, signal);
      check();
      if (reply.exceptionDetails || typeof reply.result?.value !== 'string') break;
      if (reply.result.value === text) return { tabId, action: 'paste', completed: true, inputMode: 'keys', length: text.length,
        note: 'The field matched the clipboard after one paste. Check the page before submitting.' };
      const remaining = until - performance.now();
      if (remaining <= 0 || i === 11) break;
      await new Promise(resolve => setTimeout(resolve, Math.min(25, remaining)));
    }
    throw new Error('CLIPBOARD_PASTE_REJECTED');
  } catch (error) {
    if (sent === false) throw error;
    const code = error.message === 'CLIPBOARD_PASTE_REJECTED' ? error.message : 'CLIPBOARD_PASTE_UNKNOWN';
    const failure = new Error(`${code}: paste not verified; inspect the page without replaying input`);
    failure.failure = { code, actionSent: sent, retry: 'inspect' };
    throw failure;
  } finally {
    if (!state.detached && !state.dialog) await command('Runtime.releaseObject', { objectId }, AbortSignal.timeout(1000)).catch(() => {});
  }
}
