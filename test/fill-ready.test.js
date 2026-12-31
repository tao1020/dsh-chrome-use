import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { BrowserController, POINT_FN } from '../extension/controller.js';

function fixture() {
  const calls = [];
  const listener = { addListener() {} };
  const controller = new BrowserController({
    debugger: { onDetach: listener, onEvent: listener },
    tabs: { onRemoved: listener, get: async () => ({ active: true, windowId: 1, url: 'https://example.org/' }),
      update: async () => calls.push('activate') },
    windows: { update: async () => calls.push('focusWindow') },
  });
  controller.attached.set(1, { actions: [], refs: new Map([['e1', 1]]), revision: 1, urlRevision: 1 });
  class Input {
    type = 'text'; isConnected = true; ownerDocument = doc; localName = 'input';
    get value() { return this.current ?? ''; }
    set value(text) { calls.push('write'); this.current = text; }
    checkVisibility() { return true; }
    getAttribute() { return null; }
    contains(node) { return node === this; }
    closest() { return null; }
    matches() { return false; }
    getBoundingClientRect() { return { left: 0, top: 0, right: 50, bottom: 30 }; }
    dispatchEvent(event) { calls.push(event.type); }
    getRootNode() { return doc; }
    focus() { calls.push('focus'); doc.activeElement = this; }
    select() {}
  }
  const doc = { hasFocus: () => true, querySelector: () => input, querySelectorAll: () => [], elementFromPoint: () => input };
  const input = new Input();
  const context = { document: doc, innerWidth: 100, innerHeight: 100, getComputedStyle: () => ({ zIndex: '4' }),
    HTMLInputElement: Input, HTMLTextAreaElement: class {}, InputEvent: Event, Event };
  controller.command = async (tab, method, params) => {
    calls.push(method);
    if (method === 'DOM.resolveNode') return { object: { objectId: 'target' } };
    if (method === 'Runtime.evaluate') return { result: { value: params.expression === 'document.hasFocus()' ? doc.hasFocus() : 'visible', objectId: 'target' } };
    if (method === 'Input.insertText') input.current = params.text;
    if (method === 'Runtime.callFunctionOn') {
      if (params.functionDeclaration === POINT_FN) return { result: { value: { tag: 'INPUT', type: input.type } } };
      const fn = vm.runInNewContext(`(${params.functionDeclaration})`, context);
      const value = await fn.apply(input, params.arguments?.map(arg => arg.value) ?? []);
      return { result: { value } };
    }
    return {};
  };
  const fill = mode => controller.perform('fill', { tabId: 1, ref: 'e1', text: 'hello', ...(mode ? { mode } : {}) });
  const wait = args => controller.perform('wait', { tabId: 1, timeoutMs: 150, ...args });
  return { input, calls, doc, fill, wait, controller };
}

test('background fill performs one native write without reveal, focus, or keyboard', async () => {
  const { calls, fill, input } = fixture();
  assert.equal((await fill('background')).completed, true);
  assert.equal(input.value, 'hello');
  assert.deepEqual(calls, ['DOM.resolveNode', 'Runtime.callFunctionOn', 'write', 'input', 'change', 'Runtime.releaseObject']);
});

test('background rejects unsafe inputs and readonly fields without fallback', async () => {
  for (const props of [{ type: 'password' }, { type: 'file' }, { multiple: true }, { readOnly: true }]) {
    const { input, fill, calls } = fixture();
    Object.assign(input, props);
    await assert.rejects(fill('background'), /NOT_TEXT_INPUT|ELEMENT_DISABLED/);
    assert.deepEqual(calls, ['DOM.resolveNode', 'Runtime.callFunctionOn', 'Runtime.releaseObject']);
  }
});

test('background rejection does not replay and preserves sent status', async () => {
  const { input, calls, fill } = fixture();
  input.dispatchEvent = () => { input.current = ''; };
  await assert.rejects(fill('background'), error => error.failure?.actionSent === true);
  assert.equal(calls.filter(x => x === 'write').length, 1);
  assert.ok(!calls.includes('Input.insertText'));
});

test('default and auto fill an unfocused time textbox without activation or keyboard', async () => {
  for (const mode of [undefined, 'auto']) {
    const { doc, input, calls, fill } = fixture();
    doc.hasFocus = () => false;
    input.placeholder = 'hh:mm';
    assert.equal((await fill(mode)).mode, 'background');
    assert.equal(input.value, 'hello');
    assert.equal(calls.filter(x => x === 'write').length, 1);
    assert.ok(!calls.some(x => ['focus', 'activate', 'focusWindow', 'Page.bringToFront', 'Input.insertText'].includes(x)));
  }
});

test('an unfocused auto fill never replays a rejected write', async () => {
  const { doc, input, calls, fill } = fixture();
  doc.hasFocus = () => false;
  input.dispatchEvent = () => { input.current = ''; };
  await assert.rejects(fill(), e => e.failure?.actionSent === true);
  assert.equal(calls.filter(x => x === 'write').length, 1);
  assert.ok(!calls.includes('activate') && !calls.includes('Input.insertText'));
});

test('auto chooses real input before writing constrained fields, never bypassing maxlength', async () => {
  const { doc, input, calls, fill } = fixture();
  doc.hasFocus = () => calls.includes('focusWindow');
  input.maxLength = 3;
  await fill();
  assert.equal(calls.filter(x => x === 'Input.insertText').length, 1);
  assert.ok(!calls.includes('write'));
});

test('auto rechecks eligibility before writing and never activates on drift', async () => {
  const { input, doc, controller, calls, fill } = fixture();
  doc.hasFocus = () => false;
  const command = controller.command;
  controller.command = async (...args) => {
    const result = await command(...args);
    if (result.result?.value === 'background') input.type = 'password';
    return result;
  };
  await assert.rejects(fill(), /ELEMENT_DISABLED/);
  assert.ok(!calls.some(x => ['write', 'activate', 'Input.insertText'].includes(x)));
});

test('auto keeps real typing in an ordered form or before a batch key', async () => {
  for (const batch of [false, true]) {
    const { doc, controller, calls } = fixture();
    doc.hasFocus = () => calls.includes('focusWindow');
    const field = { ref: 'e1', text: 'hello' };
    const result = batch ? await controller.perform('batch', { tabId: 1, stopOnNav: false, steps: [
      { action: 'fill', args: field }, { action: 'key', args: { key: 'Enter' } },
    ] }) : await controller.perform('fill_many', { tabId: 1, mode: 'ordered', fields: [field] });
    assert.equal(result.completed, true, JSON.stringify({ batch, result, calls }));
    assert.equal(calls.filter(x => x === 'Input.insertText').length, 1);
    assert.ok(!calls.includes('write'));
    if (batch) assert.ok(calls.indexOf('Input.dispatchKeyEvent') > calls.indexOf('Input.insertText'));
  }
});

test('foreground activates window and verifies document before dispatch; focused auto retains real typing', async () => {
  for (const mode of ['auto', 'foreground']) {
    const { calls, fill } = fixture();
    await fill(mode);
    assert.equal(calls.includes('focusWindow'), mode === 'foreground');
    assert.equal(calls.filter(x => x === 'Input.insertText').length, 1);
  }
  const { calls, doc, fill } = fixture();
  doc.hasFocus = () => false;
  await assert.rejects(fill('foreground'), /INPUT_DOCUMENT_NOT_FOCUSED/);
  assert.ok(!calls.includes('Input.insertText'));
});

test('ready waits for two matching samples of the same node', async () => {
  const { calls, wait } = fixture();
  assert.equal((await wait({ readySelector: '#ok' })).ready, true);
  assert.equal(calls.filter(x => x === 'Runtime.callFunctionOn').length, 2);
  assert.equal(calls.at(-1), 'Runtime.releaseObject');
});

test('replacement and disabled nodes never verify', async () => {
  const { doc, wait } = fixture();
  doc.querySelector = () => ({});
  await assert.rejects(wait({ readySelector: '#ok' }), /WAIT_TIMEOUT.*missing/);
  const other = fixture();
  other.input.matches = selector => selector === ':disabled';
  await assert.rejects(other.wait({ readySelector: '#ok' }), /WAIT_TIMEOUT.*disabled/);
});

test('background failure after dispatch reports unknown outcome and never replays', async () => {
  const { input, fill, calls } = fixture();
  input.dispatchEvent = () => { throw new Error('private'); };
  await assert.rejects(fill('background'), error => error.failure?.actionSent === null && !error.message.includes('private'));
  assert.equal(calls.filter(x => x === 'write').length, 1);
});

test('aborted readiness releases the retained handle without returning success', async () => {
  const { input, controller, calls } = fixture();
  const ac = new AbortController();
  input.checkVisibility = () => { ac.abort(); return true; };
  await assert.rejects(controller.perform('wait', { tabId: 1, readySelector: '#ok' }, ac.signal), { name: 'AbortError' });
  assert.equal(calls.at(-1), 'Runtime.releaseObject');
});

test('layer listing and timeout report structural blocker data without text', async () => {
  const { input, doc, wait } = fixture();
  const dialog = Object.assign(Object.create(input), { localName: 'dialog', innerText: 'private' });
  doc.querySelectorAll = () => [dialog];
  doc.elementFromPoint = () => dialog;
  const result = await wait({ layers: true });
  assert.equal(result.layers[0].tag, 'dialog');
  assert.ok(!JSON.stringify(result).includes('private'));
  await assert.rejects(wait({ readySelector: '#ok', layers: true }), error =>
    error.failure?.blocker?.tag === 'dialog' && !error.message.includes('private'));
});
