import test from 'node:test';
import assert from 'node:assert/strict';
import { apply, bridgeOptions } from '../src/index.js';

// 0.19.0 shipped `export { bridgeOptions } from './bridge-options.js'` without a
// local import, so the plugin threw ReferenceError on load and every chrome_*
// tool disappeared. Loading the module and calling apply() is the only check
// that covers that path: the unit tests import the helpers directly.
test('apply wires the plugin without a ReferenceError', async () => {
  let registered = 0;
  const ctx = {
    // Starting a real bridge would open a listening socket; the wiring is what
    // this test covers, so the effect body stays untouched.
    effect: async () => {},
    inject: () => {},
    tools: { register: () => { registered += 1; } },
  };
  await apply(ctx);
  assert.ok(registered > 0, 'apply should register the tool definitions');
});

test('bridgeOptions stays part of the public surface', () => {
  assert.equal(typeof bridgeOptions, 'function');
  const options = bridgeOptions({}, '/tmp/dsh-chrome-use-test');
  assert.equal(options.baseStateDir, '/tmp/dsh-chrome-use-test');
  assert.equal(options.auto, true);
});
