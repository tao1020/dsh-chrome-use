const MAX_CHATS = 100;
const MAX_CALLS = 200;
const round = value => Math.round(value * 10) / 10;

function summarize(calls) {
  const times = calls.map(call => call.end - call.start).sort((a, b) => a - b);
  const percentile = fraction => times.length ? round(times[Math.ceil(times.length * fraction) - 1]) : null;
  return { calls: times.length, failures: calls.filter(call => !call.ok).length, p50Ms: percentile(0.5), p95Ms: percentile(0.95) };
}

function sumMetric(calls, key) {
  const measured = calls.filter(call => Number.isFinite(call.metrics?.[key]) && call.metrics[key] >= 0);
  return measured.length ? round(measured.reduce((sum, call) => sum + call.metrics[key], 0)) : null;
}

export class BrowserPerformance {
  constructor() {
    this.chats = new Map();
  }

  start(owner, action) {
    if (!owner) return () => {};
    const calls = this.chats.get(owner) ?? [];
    this.chats.delete(owner);
    this.chats.set(owner, calls);
    if (this.chats.size > MAX_CHATS) this.chats.delete(this.chats.keys().next().value);
    const start = performance.now();
    return (ok, metrics) => {
      calls.push({ action, start, end: performance.now(), ok, metrics });
      if (calls.length > MAX_CALLS) calls.shift();
    };
  }

  report(owner, reset = false) {
    if (reset) this.chats.delete(owner);
    const calls = [...(this.chats.get(owner) ?? [])].sort((a, b) => a.start - b.start);
    const start = calls[0]?.start ?? 0;
    let end = start;
    let busyMs = 0;
    for (const call of calls) {
      busyMs += Math.max(0, call.end - Math.max(end, call.start));
      end = Math.max(end, call.end);
    }
    const actions = Map.groupBy(calls, call => call.action);
    return {
      ...summarize(calls),
      elapsedMs: round(end - start),
      busyMs: round(busyMs),
      inputQueueMs: sumMetric(calls, 'inputQueueMs'),
      browserMs: sumMetric(calls, 'browserMs'),
      pageWaitMs: sumMetric(calls, 'pageWaitMs'),
      tabSwitches: sumMetric(calls, 'tabSwitches'),
      measuredCalls: calls.filter(call => call.metrics).length,
      byAction: Object.fromEntries([...actions].map(([action, group]) => [action, summarize(group)])),
    };
  }
}
