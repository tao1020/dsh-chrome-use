import test from 'node:test';
import assert from 'node:assert/strict';
import { BrowserPerformance } from '../src/performance.js';

test('browser timings separate chats, overlapping work, and missing extension data', () => {
  const tracker = new BrowserPerformance();
  const first = tracker.start('chat-a', 'click');
  const second = tracker.start('chat-a', 'wait');
  second(false);
  first(true, { browserMs: 100, inputQueueMs: 20, tabSwitches: 0, pageWaitMs: 80 });
  tracker.start('chat-b', 'open')(true);

  const report = tracker.report('chat-a');
  assert.equal(report.calls, 2);
  assert.equal(report.failures, 1);
  assert.equal(report.pageWaitMs, 80);
  assert.equal(report.tabSwitches, 0);
  assert.equal(report.measuredCalls, 1);
  assert.ok(report.busyMs <= report.elapsedMs);
  assert.deepEqual(Object.keys(report.byAction), ['click', 'wait']);
  assert.equal(tracker.report('chat-b').inputQueueMs, null);
  assert.equal(tracker.report('chat-a', true).calls, 0);
  assert.equal(tracker.report('chat-b').calls, 1);
});

test('reset excludes in-flight calls started during the prior measurement', () => {
  const tracker = new BrowserPerformance();
  const finish = tracker.start('chat-a', 'click');
  tracker.report('chat-a', true);
  finish(true);
  assert.equal(tracker.report('chat-a').calls, 0);
});
