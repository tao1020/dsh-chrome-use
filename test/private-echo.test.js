import test from 'node:test';
import assert from 'node:assert/strict';
import { remember, responsePrefix, secretMask, clearSecrets } from '../extension/private-echo.js';

test('protection expires independently without a later read, including refresh of an earlier entry', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  const state = {};
  remember(state, 'first');
  t.mock.timers.tick(5000);
  remember(state, 'second');
  t.mock.timers.tick(5000);
  remember(state, 'first');
  t.mock.timers.tick(10000);
  assert.deepEqual(state.secrets.map(s => s.value), ['first']);
  t.mock.timers.tick(5000);
  assert.equal(state.secrets, undefined);
  assert.equal(state.secretTimer, null);
});

test('mask stored observations, request headers and log echoes without rewriting machine identifiers', () => {
  const request = { requestId: 'sample', requestHeaders: { x: 'sample' } };
  const state = { logs: [{ text: 'console sample' }], requests: new Map([['sample', request]]),
    obsBaseline: [{ name: 'sample', ref: 'sample' }] };
  remember(state, 'sample');
  clearSecrets(state);
  assert.equal(state.logs[0].text, 'console ••••');
  assert.equal(state.requests.get('sample'), request);
  assert.deepEqual(request, { requestId: 'sample', requestHeaders: { x: '••••' } });
  assert.deepEqual(state.obsBaseline[0], { name: '••••', ref: 'sample' });
});

test('total private input budget rejects excess without discarding earlier values', () => {
  const state = {};
  const long = 'a'.repeat(65536);
  remember(state, long);
  remember(state, 'b'.repeat(65536));
  assert.throws(() => remember(state, 'x'), /PRIVATE_INPUT_LIMIT/);
  assert.equal(secretMask(state)(long), '••••');
  clearSecrets(state);
});

test('overlapping private values mask their union, including across a response cut', () => {
  const state = {};
  remember(state, 'abcd');
  remember(state, 'cdef');
  assert.equal(secretMask(state)('xabcdef!'), 'x••••!');
  assert.equal(responsePrefix(state, 'xabcdef!', 5), 'x');
  clearSecrets(state);
});

test('response slices do not promote partial matches or split surrogate pairs', () => {
  const state = {};
  remember(state, 'private-echo');
  assert.equal(responsePrefix(state, 'prefix private-echo', 11), 'prefix ');
  assert.equal(responsePrefix(state, 'private-echo private-echo', 17), '•••• ');
  assert.equal(responsePrefix(state, 'abc😀', 4), 'abc');
  clearSecrets(state);
});
