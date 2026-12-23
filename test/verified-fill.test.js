import test from 'node:test';
import assert from 'node:assert/strict';
import { fillMain } from '../extension/verified-fill.js';

for (const stage of ['focus', 'select', 'partial selection', 'wrong element']) {
  test(`main fill distinguishes document focus loss from invalid selection: ${stage}`, async () => {
    const doc = { hasFocus: () => focused };
    let focused = true;
    const input = {
      isConnected: true, ownerDocument: doc, getRootNode: () => doc,
      value: 'old', selectionStart: 0, selectionEnd: stage === 'partial selection' ? 1 : 3,
      focus() { doc.activeElement = stage === 'wrong element' ? {} : input; focused = stage !== 'focus'; },
      select() { focused = stage !== 'select'; },
    };
    const calls = [];
    const command = async (method, { functionDeclaration }) => {
      calls.push(method);
      return { result: { value: new Function(`return (${functionDeclaration})`)().call(input) } };
    };
    const expected = ['focus', 'select'].includes(stage) ? /^INPUT_DOCUMENT_NOT_FOCUSED:/ : /^INPUT_SELECTION_FAILED:/;
    await assert.rejects(fillMain(command, 'node', 'private', false, () => {}, new AbortController().signal), { message: expected });
    assert.deepEqual(calls, ['Runtime.callFunctionOn']);
  });
}
