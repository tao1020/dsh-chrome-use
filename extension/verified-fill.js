import { failureFromError } from './failures.js';
import { fillIndependentFields } from './form-batch.js';

// Serialized independently for preflight and again inside the write task.
export function canFillBackground(el) {
  const native = el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement &&
    ['text', 'search', 'tel', 'url', 'email'].includes(el.type) && !el.multiple);
  return native && !(el.maxLength >= 0) && !el.matches('[pattern], [list], [role="combobox"], [aria-autocomplete]') &&
    !/(?:password|one-time-code|cc-)/i.test(el.autocomplete || '');
}

// No focus, scrolling, or fallback to keyboard input. Check eligibility again in
// the same renderer task as the setter; do not send text back in the result.
export async function fillBackground(command, objectId, text, check, auto = false) {
  check();
  let reply;
  try {
    reply = await command('Runtime.callFunctionOn', {
      objectId, awaitPromise: true, returnByValue: true,
      functionDeclaration: `function(text, auto) {
        if (!this.isConnected || this.ownerDocument !== document || this.closest('[inert], [aria-disabled="true"]') ||
            !this.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return { unavailable: true };
        if (auto && !(${canFillBackground})(this)) return { unavailable: true };
        return (${fillIndependentFields})([text], this);
      }`,
      arguments: [{ value: text }, { value: auto }],
    });
    check();
    if (reply.exceptionDetails || !reply.result?.value) throw new Error();
  } catch {
    const error = new Error('INPUT_OUTCOME_UNKNOWN: cannot verify background fill; do not replay');
    error.failure = { code: 'INPUT_OUTCOME_UNKNOWN', actionSent: null, retry: 'inspect' };
    throw error;
  }
  const result = reply.result.value;
  if (result.requiresTyping) throw new Error('NOT_TEXT_INPUT: background fill requires a single native text field or textarea');
  if (result.unavailable || result.fields?.[0]?.status === 'unavailable') throw new Error('ELEMENT_DISABLED: field unavailable for background fill');
  if (result.completed !== true) {
    const error = new Error('INPUT_SYNTHETIC_REJECTED: background fill not verified; do not replay');
    error.failure = { code: 'INPUT_SYNTHETIC_REJECTED', actionSent: true, retry: 'inspect' };
    throw error;
  }
}

// Delayed editors may catch up. Only repeat the read, never an input event.
export async function writeOnce(command, text, read, attempt, signal, sleep) {
  signal.throwIfAborted();
  attempt.sent = null;
  if (text === '') {
    const key = { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 };
    await command('Input.dispatchKeyEvent', { ...key, type: 'keyDown' });
    attempt.sent = true;
    await command('Input.dispatchKeyEvent', { ...key, type: 'keyUp' });
  } else {
    await command('Input.insertText', { text });
    attempt.sent = true;
  }
  const until = performance.now() + 300;
  for (let n = 0; n < 12; n++) {
    signal.throwIfAborted();
    const actual = await read();
    signal.throwIfAborted();
    if (actual === text) return;
    const remaining = until - performance.now();
    if (remaining <= 0 || n === 11) break;
    await sleep(Math.min(25, remaining), signal);
  }
  throw new Error('INPUT_SYNTHETIC_REJECTED: the full requested value was not verified; inspect without replaying input');
}

export async function fillMain(command, objectId, text, native, check, signal, sleep) {
  const call = functionDeclaration => command('Runtime.callFunctionOn', { objectId, returnByValue: true, functionDeclaration });
  const selected = await call(`function() {
    if (!this.isConnected || this.disabled || this.readOnly) return false;
    this.focus();
    const focusStatus = () => {
      if (!this.isConnected) return false;
      if (!this.ownerDocument.hasFocus()) return 'DOCUMENT_NOT_FOCUSED';
      return this.getRootNode().activeElement === this;
    };
    const initial = focusStatus();
    if (initial !== true) return initial;
    let rangeSelected = true;
    if (this.isContentEditable) {
      const range = document.createRange();
      range.selectNodeContents(this);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      rangeSelected = selection.rangeCount === 1 && selection.getRangeAt(0).commonAncestorContainer === this;
    } else if (typeof this.select === 'function') this.select();
    else return false;
    const status = focusStatus();
    if (status !== true) return status;
    return rangeSelected && (this.selectionStart == null || (this.selectionStart === 0 && this.selectionEnd === this.value.length));
  }`);
  check();
  if (!selected.exceptionDetails && selected.result?.value === 'DOCUMENT_NOT_FOCUSED') {
    throw new Error('INPUT_DOCUMENT_NOT_FOCUSED: the target document lacks focus before fill');
  }
  if (selected.exceptionDetails || selected.result?.value !== true) throw new Error('INPUT_SELECTION_FAILED: target lost focus or selection');
  const attempt = { sent: false };
  try {
    if (native) {
      attempt.sent = null;
      const reply = await call(`function() {
        if (!this.isConnected) return null;
        const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(this), 'value');
        if (typeof descriptor?.set !== 'function') return null;
        descriptor.set.call(this, ${JSON.stringify(text)});
        this.dispatchEvent(new Event('input', { bubbles: true }));
        this.dispatchEvent(new Event('change', { bubbles: true }));
        return this.isConnected ? this.value : null;
      }`);
      if (typeof reply.result?.value === 'string') attempt.sent = true;
      check();
      if (reply.exceptionDetails || reply.result?.value !== text) throw new Error('INPUT_VALUE_REJECTED: native field did not retain the requested value');
      return;
    }
    await writeOnce(command, text, async () => {
      check();
      const reply = await call(`function() {
        if (!this.isConnected) return null;
        return JSON.stringify({ value: this.isContentEditable ? this.innerText : this.value });
      }`);
      check();
      if (!reply.exceptionDetails && typeof reply.result?.value === 'string') {
        const value = JSON.parse(reply.result.value)?.value;
        if (typeof value === 'string') return value;
      }
      throw new Error('STALE_ELEMENT: fill target unavailable during verification');
    }, attempt, signal, sleep);
  } catch (error) {
    if (attempt.sent === false) throw error;
    const { code } = failureFromError(error, 'fill');
    const safe = ['INPUT_VALUE_REJECTED', 'INPUT_SYNTHETIC_REJECTED', 'STALE_ELEMENT', 'PAGE_CHANGED'].includes(code) ? code : 'INPUT_OUTCOME_UNKNOWN';
    const failure = new Error(`${safe}: cannot confirm the requested value; inspect before continuing`);
    failure.failure = { code: safe, actionSent: attempt.sent, retry: 'inspect', hint: 'Do not replay an unverified fill.' };
    throw failure;
  }
}
