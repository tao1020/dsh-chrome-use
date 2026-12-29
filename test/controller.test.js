import test from 'node:test';
import assert from 'node:assert/strict';
import { BrowserController, POINT_FN, frameCollect, keyDescriptor, pageUrl, tabLocation } from '../extension/controller.js';
import { TOOLS, validateArgs } from '../extension/protocol.js';

function fixture(overrides = {}) {
  const calls = [];
  const listeners = {};
  const groups = [];
  const api = {
    runtime: { getURL: path => `chrome-extension://test/${path}` },
    tabs: {
      onRemoved: { addListener(fn) { listeners.removed = fn; } },
      get: async id => ({ id, url: 'https://example.com/', title: 'Example', windowId: 1 }),
      query: async () => [7, 8].map(id => ({ id, url: 'https://example.com/', title: 'Example' })),
      create: async () => ({ id: 9, url: 'https://example.com/', windowId: 1 }),
      group: async options => { calls.push(['tabs.group', options]); return options.groupId ?? 77; },
      update: async (id, info) => { calls.push(['tabs.update', { id, ...info }]); return { id, ...info }; },
      remove: async id => { calls.push(['tabs.remove', id]); },
    },
    windows: {
      update: async (id, info) => { calls.push(['windows.update', { id, ...info }]); return { id, ...info }; },
      create: async options => { calls.push(['windows.create', options]); return { id: 91, ...options }; },
      remove: async id => { calls.push(['windows.remove', id]); },
    },
    storage: { local: {
      get: async key => ({ [key]: (overrides.storage ?? {})[key] }),
      set: async values => { overrides.storage = { ...(overrides.storage ?? {}), ...values }; calls.push(['storage.set', values]); },
    } },
    downloads: { search: async options => { calls.push(['downloads.search', options]); return overrides['downloads.search'] ? overrides['downloads.search'](options) : []; } },
    tabGroups: {
      query: async info => { calls.push(['tabGroups.query', info]); return groups; },
      update: async (id, info) => { calls.push(['tabGroups.update', { id, ...info }]); },
    },
    debugger: {
      onDetach: { addListener(fn) { listeners.detach = fn; } },
      onEvent: { addListener(fn) { listeners.event = fn; } },
      attach: async target => calls.push(['attach', target]),
      detach: async target => { calls.push(['detach', target]); listeners.detach(target); },
      sendCommand: async (target, method, params) => {
        calls.push([method, params]);
        if (overrides[method]) return overrides[method](params);
        if (method === 'Accessibility.getFullAXTree') return { nodes: [{ role: { value: 'button' }, name: { value: 'Go' }, backendDOMNodeId: 42 }, { role: { value: 'textbox' }, name: { value: 'Password' }, value: { value: 'secret' }, backendDOMNodeId: 43 }, { role: { value: 'StaticText' }, name: { value: 'Go label' }, backendDOMNodeId: 44 }] };
        if (method === 'DOM.resolveNode') return { object: { objectId: 'object' } };
        if (method === 'Runtime.callFunctionOn') {
          if (params.functionDeclaration.includes('HTMLSelectElement')) return { result: { value: { value: 'b', label: 'B' } } };
          if (params.functionDeclaration.includes('window.scrollX')) return { result: { value: { x: 10, y: 20, top: 120, left: 30, width: 100, height: 50, pageHeight: 3000 } } };
          // fill reads the value back; report that a typed text stuck.
          if (params.functionDeclaration.includes('JSON.stringify({ value:')) {
            const last = calls.findLast(([name, p]) => name === 'Input.insertText' || (name === 'Input.dispatchKeyEvent' && p.key === 'Backspace'));
            return { result: { value: JSON.stringify({ value: last?.[1].text ?? '', type: 'text' }) } };
          }
          return { result: { value: params.functionDeclaration.includes('getBoundingClientRect') ? { x: 20, y: 30, tag: 'INPUT', type: 'text' } : true } };
        }
        if (method === 'Runtime.evaluate') return { result: { value: true } };
        return {};
      },
    },
  };
  return { controller: new BrowserController(api), api, calls, listeners, groups };
}
async function demoFixture() {
  const built = fixture({
    'Page.getFrameTree': () => ({ frameTree: { frame: { id: 'main', url: 'https://example.com/' } } }),
    'Page.createIsolatedWorld': () => ({ executionContextId: 42 }),
    'Runtime.evaluate': ({ expression }) => ({ result: { value: { status:
      expression.includes('"op":"start"') ? 'awaiting_user' : expression.includes('"op":"stop"') ? 'recorded' : 'canceled' } } }),
  });
  const run = (action, args) => built.controller.execute(action, { tabId: 7, ...args });
  await run('claim');
  const demo = (op, token = 'demo') => run('workflow_page', { op, token });
  return { ...built, run, demo };
}

test('demo reserves the tab before confirmation through stop/cancel, never another tab', async () => {
  const { run, demo, calls, controller } = await demoFixture();
  await run('claim', { tabId: 8 });
  for (const op of ['stop', 'cancel']) {
    const starting = demo('start');
    await assert.rejects(run('key', { key: 'Enter' }), /RECORDING_ACTIVE/);
    assert.equal((await starting).status, 'awaiting_user');
    const count = calls.length;
    await assert.rejects(demo('cancel', 'wrong'), /RECORDING_ACTIVE/);
    await assert.rejects(demo('start'), /RECORDING_ACTIVE/);
    await assert.rejects(demo('perform'), /RECORDING_ACTIVE/);
    await assert.rejects(run('evaluate', { expression: 'true' }), /RECORDING_ACTIVE/);
    await assert.rejects(run('cdp', { method: 'Input.dispatchMouseEvent' }), /RECORDING_ACTIVE/);
    assert.equal(calls.length, count);
    await run('cdp', { tabId: 8, method: 'Page.getFrameTree' });
    controller.paused = true;
    const ending = demo(op);
    await assert.rejects(run('key', { key: 'Enter' }), /RECORDING_ACTIVE/);
    assert.equal((await ending).status, op === 'stop' ? 'recorded' : 'canceled');
    controller.paused = false;
    await run('cdp', { method: 'Page.getFrameTree' });
  }
});

test('demo unlocks after a rejected start but not after losing the page reply', async () => {
  const { run, demo, controller, api } = await demoFixture();
  controller.paused = true;
  await assert.rejects(demo('start'), /PAUSED/);
  controller.paused = false;
  const send = api.debugger.sendCommand;
  api.debugger.sendCommand = async (...args) => {
    if (args[1] === 'Runtime.evaluate') throw new Error('lost reply');
    return send(...args);
  };
  await assert.rejects(demo('start'), /lost reply/);
  api.debugger.sendCommand = send;
  await assert.rejects(run('click', { ref: 'e1' }), /RECORDING_ACTIVE/);
  await demo('cancel');
  await run('cdp', { method: 'Page.getFrameTree' });
});

test('demo refuses overlapping automation and expires even without a stop request', async t => {
  const { run, demo } = await demoFixture();
  const pending = run('cdp', { method: 'Page.getFrameTree' });
  await assert.rejects(demo('start'), /RECORDING_BUSY/);
  await pending;
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  await demo('start');
  t.mock.timers.tick(299999);
  await assert.rejects(run('cdp', { method: 'Page.getFrameTree' }), /RECORDING_ACTIVE/);
  t.mock.timers.tick(1);
  await run('cdp', { method: 'Page.getFrameTree' });
});

// Emulates a same-site subframe for the isolated-world path: the count query,
// the paged collector and the action guard all run through Runtime.evaluate.
function frameWorld(names) {
  const world = {};
  const nodes = names.map(innerText => ({ tagName: 'BUTTON', isConnected: true, innerText, getAttribute: () => null, click() {} }));
  return params => {
    const expression = String(params.expression);
    if (!params.contextId) return { result: { value: null } };
    const run = new Function('document', 'globalThis', `return ${expression}`);
    return { result: { value: run({ querySelectorAll: () => nodes }, world) } };
  };
}

test('a batch that loses its renderer after dispatch reports possible partial input', async () => {
  let dispatched = 0;
  const { controller, calls } = fixture({
    'Runtime.callFunctionOn': () => {
      dispatched++;
      throw new Error('Execution context was destroyed.');
    },
  });
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7, includeFrames: false });
  await assert.rejects(controller.execute('fill_many', {
    tabId: 7, mode: 'independent', fields: [{ ref: snapshot.elements[1].ref, text: 'fixture' }],
  }), error => error.failure?.code === 'FORM_BATCH_FAILED' && error.failure.actionSent === true && error.failure.retry === 'inspect');
  assert.equal(dispatched, 1);
  assert.ok(calls.some(([method]) => method === 'Runtime.releaseObject'));
});

test('one unavailable field is reported per field instead of failing the whole batch', async () => {
  const built = fixture();
  const dispatch = built.api.debugger.sendCommand;
  built.api.debugger.sendCommand = async (target, method, params) => {
    if (method === 'Runtime.callFunctionOn' && String(params.functionDeclaration).includes('DUPLICATE_FIELD')) {
      built.calls.push([method, params]);
      return { result: { value: { completed: false, fields: [{ index: 0, status: 'filled' }, { index: 1, status: 'unavailable' }] } } };
    }
    return dispatch(target, method, params);
  };
  const { controller } = built;
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  const result = await controller.execute('fill_many', {
    tabId: 7, mode: 'independent',
    fields: [{ ref: snapshot.elements[0].ref, text: 'first' }, { ref: snapshot.elements[1].ref, text: 'second' }],
  });
  assert.deepEqual(result.fields.map(field => field.status), ['filled', 'unavailable']);
  assert.equal(result.completed, false);
});

test('schemas reject unknown fields, invalid URL schemes and boundaries', () => {
  assert.equal(new Set(TOOLS.map(t => t.name)).size, TOOLS.length);
  for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'https://user:password@example.com']) assert.throws(() => validateArgs('chrome_open', { url, group: 'docs' }));
  assert.throws(() => pageUrl('chrome://extensions'));
  assert.throws(() => validateArgs('chrome_click', { tabId: -1, ref: 'r' }));
  assert.throws(() => validateArgs('chrome_scroll', { tabId: 1, deltaY: 3001 }));
  assert.doesNotThrow(() => validateArgs('chrome_key', { tabId: 1, key: 'meta+a' }));
  assert.doesNotThrow(() => validateArgs('chrome_key', { tabId: 1, key: 'meta+v', command: 'paste' }));
  assert.throws(() => validateArgs('chrome_key', { tabId: 1, key: 'meta+v', command: 'selectAll' }), /INVALID_ARGUMENT: command/);
  assert.throws(() => keyDescriptor('F12'), /INVALID_KEY/);
  assert.throws(() => validateArgs('chrome_tabs', { unexpected: 1 }));
  assert.doesNotThrow(() => validateArgs('chrome_fill', { tabId: 1, ref: 'r', text: '' }));
  assert.doesNotThrow(() => validateArgs('chrome_upload', { tabId: 1, ref: 'r', path: '/tmp/a.txt' }));
  assert.doesNotThrow(() => validateArgs('chrome_upload', { tabId: 1, ref: 'r', paths: ['/tmp/a.txt', '/tmp/b.txt'] }));
  assert.doesNotThrow(() => validateArgs('chrome_upload', { tabId: 1, chooser: true, paths: ['/tmp/a.txt'] }));
  assert.doesNotThrow(() => validateArgs('chrome_upload', { tabId: 1, chooser: true, cancel: true }));
  assert.doesNotThrow(() => validateArgs('chrome_click', { tabId: 1, ref: 'r', chooser: true }));
  assert.throws(() => validateArgs('chrome_upload', { tabId: 1, chooser: 'yes' }), /INVALID_ARGUMENT/);
  assert.throws(() => validateArgs('chrome_upload', { tabId: 1, ref: 'r', paths: '/tmp/a.txt' }), /INVALID_ARGUMENT/);
  assert.throws(() => validateArgs('chrome_dialog', { tabId: 1, accept: 'yes' }), /INVALID_ARGUMENT/);
  assert.doesNotThrow(() => validateArgs('chrome_dialog', { tabId: 1, accept: false, promptText: '' }));
  assert.doesNotThrow(() => validateArgs('chrome_wait', { tabId: 1, selector: '#ready', gone: true, timeoutMs: 12000 }));
  assert.doesNotThrow(() => validateArgs('chrome_drag', { tabId: 1, fromRef: 'r1', toText: 'Drop here', steps: 20 }));
  assert.doesNotThrow(() => validateArgs('chrome_history', { tabId: 1, action: 'back' }));
  assert.doesNotThrow(() => validateArgs('chrome_history', { tabId: 1, limit: 10 }));
  assert.doesNotThrow(() => validateArgs('chrome_doctor', {}));
  assert.doesNotThrow(() => validateArgs('chrome_doctor', { tabId: 1 }));
  assert.doesNotThrow(() => validateArgs('chrome_wait_response', { tabId: 1, urlContains: '/api', status: 200 }));
  assert.doesNotThrow(() => validateArgs('chrome_assert', { tabId: 1, selector: '#ok', timeoutMs: 500 }));
  assert.doesNotThrow(() => validateArgs('chrome_content', { tabId: 1, selector: 'main', format: 'json' }));
  assert.doesNotThrow(() => validateArgs('chrome_scrape', { tabId: 1, selector: '.card', fields: ['title: h1', 'link: a@href'] }));
  assert.throws(() => validateArgs('chrome_assert', { tabId: 1, gones: true }), /INVALID_ARGUMENT/);
  assert.throws(() => validateArgs('chrome_history', { tabId: 1, action: 'undo' }), /INVALID_ARGUMENT/);
  assert.doesNotThrow(() => validateArgs('chrome_scroll_to', { tabId: 1, ref: 'r' }));
  assert.throws(() => validateArgs('chrome_scroll_to', { tabId: 1, ref: 'r', block: 'top' }), /INVALID_ARGUMENT/);
  assert.doesNotThrow(() => validateArgs('chrome_screenshot', { tabId: 1, fullPage: true }));
  assert.doesNotThrow(() => validateArgs('chrome_pdf', { tabId: 1, landscape: true }));
  assert.doesNotThrow(() => validateArgs('chrome_activate', { tabId: 1 }));
  assert.doesNotThrow(() => validateArgs('chrome_close', { tabId: 1 }));
  assert.doesNotThrow(() => validateArgs('chrome_close', { tabId: 1, force: false }));
  assert.throws(() => validateArgs('chrome_close', { tabId: 1, force: 'yes' }), /INVALID_ARGUMENT/);
  assert.doesNotThrow(() => validateArgs('chrome_emulate', { tabId: 1, width: 390, height: 844, mobile: true, deviceScaleFactor: 3 }));
  assert.doesNotThrow(() => validateArgs('chrome_emulate', { tabId: 1, colorScheme: 'dark', network: 'offline', reset: true }));
  assert.doesNotThrow(() => validateArgs('chrome_emulate', { tabId: 1, timezone: '', locale: '' }));
  assert.throws(() => validateArgs('chrome_emulate', { tabId: 1, colorScheme: 'sepia' }), /INVALID_ARGUMENT/);
  assert.throws(() => validateArgs('chrome_emulate', { tabId: 1, cpuThrottlingRate: 21 }), /out of range/);
  assert.throws(() => validateArgs('chrome_emulate', { tabId: 1, width: 100, height: 100 }), /out of range/);
});
test('emulation applies viewport, media, network, CPU, timezone and locale', async () => {
  const { controller, calls } = fixture();
  await controller.execute('claim', { tabId: 7 });
  const result = await controller.execute('emulate', { tabId: 7, width: 390, height: 844, mobile: true, deviceScaleFactor: 3, colorScheme: 'dark', reducedMotion: 'reduce', forcedColors: 'active', network: 'slow-3g', cpuThrottlingRate: 4, timezone: 'Asia/Tokyo', locale: 'ja-JP' });
  assert.deepEqual(result.emulation.viewport, { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
  const metrics = calls.find(([method]) => method === 'Emulation.setDeviceMetricsOverride');
  assert.equal(metrics[1].width, 390);
  assert.equal(metrics[1].mobile, true);
  assert.deepEqual(metrics[1].screenOrientation, { type: 'portraitPrimary', angle: 0 });
  const media = calls.find(([method]) => method === 'Emulation.setEmulatedMedia');
  assert.deepEqual(media[1].features, [
    { name: 'prefers-color-scheme', value: 'dark' },
    { name: 'prefers-reduced-motion', value: 'reduce' },
    { name: 'forced-colors', value: 'active' },
  ]);
  const network = calls.find(([method]) => method === 'Network.emulateNetworkConditions');
  assert.equal(network[1].latency, 400);
  assert.equal(network[1].offline, false);
  assert.ok(calls.some(([method, params]) => method === 'Emulation.setCPUThrottlingRate' && params.rate === 4));
  assert.ok(calls.some(([method, params]) => method === 'Emulation.setTimezoneOverride' && params.timezoneId === 'Asia/Tokyo'));
  assert.ok(calls.some(([method, params]) => method === 'Emulation.setLocaleOverride' && params.locale === 'ja-JP'));
});
test('emulation accumulates per tab, is reported by doctor and cleared on release', async () => {
  const { controller, calls } = fixture();
  await controller.execute('claim', { tabId: 7 });
  await controller.execute('emulate', { tabId: 7, width: 1280, height: 800 });
  await controller.execute('emulate', { tabId: 7, colorScheme: 'dark' });
  assert.equal(controller.attached.get(7).emulation.viewport.width, 1280);
  assert.equal(controller.attached.get(7).emulation.colorScheme, 'dark');
  assert.equal(calls.filter(([method]) => method === 'Emulation.setDeviceMetricsOverride').length, 1);
  const doctor = await controller.execute('doctor', { tabId: 7 });
  assert.equal(doctor.emulation.colorScheme, 'dark');
  await controller.execute('release', { tabId: 7 });
  assert.ok(calls.some(([method]) => method === 'Emulation.clearDeviceMetricsOverride'));
  assert.equal(controller.attached.has(7), false);
});
test('emulation reset clears every override', async () => {
  const { controller, calls } = fixture();
  await controller.execute('claim', { tabId: 7 });
  await controller.execute('emulate', { tabId: 7, width: 390, height: 844, network: 'offline', timezone: 'Asia/Tokyo' });
  const result = await controller.execute('emulate', { tabId: 7, reset: true });
  assert.equal(result.cleared, true);
  assert.equal(controller.attached.get(7).emulation, null);
  assert.deepEqual(calls.filter(([method]) => method === 'Emulation.setTimezoneOverride').at(-1)[1], { timezoneId: '' });
  assert.ok(calls.some(([method]) => method === 'Emulation.clearDeviceMetricsOverride'));
  const network = calls.filter(([method]) => method === 'Network.emulateNetworkConditions').at(-1);
  assert.equal(network[1].offline, false);
  assert.equal(network[1].downloadThroughput, -1);
});
test('restricted timezone and locale methods cannot block viewport changes or reset', async () => {
  const denied = () => { throw new Error('only available to trusted clients'); };
  const { controller, calls } = fixture({ 'Emulation.setTimezoneOverride': denied, 'Emulation.setLocaleOverride': denied });
  await controller.execute('claim', { tabId: 7 });
  await controller.execute('emulate', { tabId: 7, width: 640, height: 480 });
  await controller.execute('emulate', { tabId: 7, reset: true });
  assert.ok(!calls.some(([method]) => /set(Timezone|Locale)Override/.test(method)));
  await assert.rejects(controller.execute('emulate', { tabId: 7, timezone: 'Asia/Tokyo' }), /EMULATION_FAILED: .*trusted clients/);
  assert.equal(controller.attached.get(7).emulation, null);
  await controller.execute('emulate', { tabId: 7, reset: true });
});

test('emulation rejects a half viewport and a viewport-less first call', async () => {
  const { controller } = fixture();
  await controller.execute('claim', { tabId: 7 });
  await assert.rejects(controller.execute('emulate', { tabId: 7, width: 390 }), /EMULATE_ARGS/);
  await assert.rejects(controller.execute('emulate', { tabId: 7, mobile: true }), /EMULATE_ARGS/);
  await assert.rejects(controller.execute('emulate', { tabId: 7 }), /EMULATE_ARGS/);
  await assert.doesNotReject(controller.execute('emulate', { tabId: 7, width: 390, height: 844 }));
});
test('a rejected emulation call clears partial overrides and reports EMULATION_FAILED', async () => {
  const { controller, api } = fixture();
  await controller.execute('claim', { tabId: 7 });
  const original = api.debugger.sendCommand;
  api.debugger.sendCommand = async (target, method, params) => {
    if (method === 'Emulation.setCPUThrottlingRate') throw new Error('method not found');
    return original(target, method, params);
  };
  await assert.rejects(controller.execute('emulate', { tabId: 7, width: 400, height: 400, cpuThrottlingRate: 2 }), /EMULATION_FAILED/);
  assert.equal(controller.attached.get(7).emulation, null);
});
test('a frozen argument object is validated without being mutated', () => {
  const frozen = Object.freeze({ tabId: '183950055', expression: '1' });
  assert.deepEqual(validateArgs('chrome_evaluate', frozen), { tabId: 183950055, expression: '1' });
  assert.equal(frozen.tabId, '183950055');
});
test('a numeric tab id sent as a string is accepted instead of rejected', () => {
  assert.deepEqual(validateArgs('chrome_evaluate', { tabId: '183950055', expression: '1' }).tabId, 183950055);
  assert.deepEqual(validateArgs('chrome_snapshot', { tabId: ' 7 ' }).tabId, 7);
  assert.throws(() => validateArgs('chrome_snapshot', { tabId: 'abc' }), /INVALID_ARGUMENT: tabId \(expected integer, received string\)/);
  assert.throws(() => validateArgs('chrome_snapshot', { tabId: 1.5 }), /INVALID_ARGUMENT: tabId/);
  assert.throws(() => validateArgs('chrome_snapshot', { tabId: 0 }), /out of range/);
  assert.throws(() => validateArgs('chrome_snapshot', { tabId: null }), /received null/);
});
test('opening a tab requires a usable tab-group name', () => {
  assert.throws(() => validateArgs('chrome_open', { url: 'https://example.com/' }), /MISSING_ARGUMENT: group/);
  for (const group of ['', '   ', 'x'.repeat(41), 'bad\tname']) assert.throws(() => validateArgs('chrome_open', { url: 'https://example.com/', group }), /INVALID_ARGUMENT/);
  assert.equal(validateArgs('chrome_open', { url: 'https://example.com/', group: 'Office 下载' }).group, 'Office 下载');
});
test('free-form text keeps newlines while a tab-group name must stay single-line', () => {
  assert.doesNotThrow(() => validateArgs('chrome_evaluate', { tabId: 1, expression: 'a\nb()' }));
  assert.doesNotThrow(() => validateArgs('chrome_fill', { tabId: 1, ref: 'r', text: 'line one\nline two' }));
});
test('all ordinary tabs are available without per-tab consent; internal pages stay blocked', async () => {
  const { controller, api, calls } = fixture();
  assert.deepEqual((await controller.execute('tabs', {})).tabs.map(t => t.tabId), [7, 8]);
  await controller.execute('claim', { tabId: 7 });
  assert.ok(calls.some(([method]) => method === 'Network.enable'));
  api.tabs.get = async id => ({ id, url: 'chrome://settings/' });
  await assert.rejects(controller.execute('claim', { tabId: 8 }), /UNSUPPORTED_PAGE/);
});
test('detaching one tab keeps other attached tabs usable', async () => {
  const { controller, calls } = fixture({ 'Runtime.evaluate': ({ expression }) => ({
    result: { value: expression.includes('cloudflare-challenge') ? null : { value: '# Remaining tab', truncated: false } },
  }) });
  await controller.execute('claim', { tabId: 7 });
  await controller.execute('claim', { tabId: 8 });
  assert.equal(controller.attached.size, 2);
  await controller.detachTab(7);
  assert.equal(controller.attached.has(7), false);
  assert.equal(controller.attached.has(8), true);
  assert.ok(calls.some(([method, target]) => method === 'detach' && target.tabId === 7));
  assert.equal((await controller.execute('snapshot', { tabId: 8, format: 'markdown' })).content, '# Remaining tab');
});
test('intentional detach notifies once even when Chrome emits no detach event', async () => {
  for (const emitsEvent of [false, true]) {
    const { api, listeners } = fixture();
    const notifications = [];
    const controller = new BrowserController(api, tabId => notifications.push(tabId));
    api.debugger.detach = async target => { if (emitsEvent) listeners.detach(target); };
    await controller.execute('claim', { tabId: 7 });
    await controller.execute('release', { tabId: 7 });
    assert.deepEqual(notifications, [7]);
    listeners.removed(7);
    assert.deepEqual(notifications, [7]);
  }
});
test('a timed-out native detach quarantines the tab until Chrome finishes cleanup', async () => {
  const { controller, api, calls } = fixture();
  await controller.execute('claim', { tabId: 7 });
  let finishDetach;
  api.debugger.detach = () => new Promise(resolve => { finishDetach = resolve; });
  await assert.rejects(controller.detachTab(7), /CHROME_TIMEOUT: detach/);
  const attempts = calls.filter(([method]) => method === 'attach').length;
  await assert.rejects(controller.execute('claim', { tabId: 7 }, AbortSignal.timeout(20)), /COMMAND_CANCELED/);
  assert.equal(calls.filter(([method]) => method === 'attach').length, attempts);
  finishDetach();
  await controller.execute('claim', { tabId: 7 });
  assert.equal(calls.filter(([method]) => method === 'attach').length, attempts + 1);
});
test('opening a tab handles Chrome pending about:blank metadata and joins its tab group', async () => {
  const { controller, api, calls } = fixture();
  api.tabs.get = async id => ({ id, url: '', pendingUrl: 'about:blank', windowId: 1 });
  const result = await controller.execute('open', { url: 'https://example.com/', group: 'MAS 文档' });
  assert.equal(result.tabId, 9);
  assert.deepEqual(result.group, { id: 77, title: 'MAS 文档' });
  assert.ok(calls.some(([method]) => method === 'Page.navigate'));
  assert.deepEqual(calls.find(([method]) => method === 'tabs.group')[1], { tabIds: [9] });
  const update = calls.find(([method]) => method === 'tabGroups.update')[1];
  assert.equal(update.title, 'MAS 文档');
  assert.equal(update.collapsed, false);
});
test('a task series reuses the group already named after it in the same window', async () => {
  const { controller, calls, groups } = fixture();
  groups.push({ id: 55, title: 'MAS 文档' });
  const result = await controller.execute('open', { url: 'https://example.com/two', group: 'MAS 文档' });
  assert.equal(result.group.id, 55);
  assert.deepEqual(calls.find(([method]) => method === 'tabGroups.query')[1], { title: 'MAS 文档', windowId: 1 });
  assert.deepEqual(calls.find(([method]) => method === 'tabs.group')[1], { tabIds: [9], groupId: 55 });
});
test('a grouping failure keeps the new tab usable and reports why', async () => {
  const { controller, api } = fixture();
  api.tabs.group = async () => { throw new Error('TAB_IS_PINNED'); };
  const result = await controller.execute('open', { url: 'https://example.com/', group: 'pinned series' });
  assert.equal(result.tabId, 9);
  assert.equal(result.group, null);
  assert.match(result.groupError, /TAB_IS_PINNED/);
});
test('open advertises the created tab before grouping and fails closed on a lease collision', async () => {
  const { controller, api, calls } = fixture();
  let reserved;
  const result = await controller.execute('open', { url: 'https://example.com/', group: 'series' }, undefined, { onTabCreated: tabId => { reserved = tabId; assert.deepEqual(calls.find(([method]) => method === 'tabs.group'), undefined); return true; } });
  assert.equal(reserved, 9);
  assert.equal(result.tabId, 9);
  await controller.execute('claim', { tabId: 7 });
  const before = calls.filter(([method]) => method === 'detach').length;
  api.tabs.create = async () => ({ id: 7, url: 'about:blank', windowId: 1 });
  await assert.rejects(controller.execute('open', { url: 'https://example.com/', group: 'series' }, undefined, { onTabCreated: () => false }), /LEASE_CONFLICT/);
  assert.equal(calls.filter(([method]) => method === 'detach').length, before);
});
test('closing a tab removes it and forgets its debugger state', async () => {
  const { controller, calls } = fixture();
  await controller.execute('claim', { tabId: 7 });
  assert.equal(controller.attached.has(7), true);
  assert.deepEqual(await controller.execute('close', { tabId: 7 }), { tabId: 7, closed: true, forcedBeforeUnload: true });
  assert.deepEqual(calls.find(([method]) => method === 'tabs.remove'), ['tabs.remove', 7]);
  assert.equal(controller.attached.has(7), false);
});
test('close skips the beforeunload dialog by closing the target directly', async () => {
  const { controller, calls } = fixture({
    'Target.getTargetInfo': () => ({ targetInfo: { targetId: 'target-7' } }),
  });
  await controller.execute('claim', { tabId: 7 });
  const result = await controller.execute('close', { tabId: 7 });
  assert.equal(result.forcedBeforeUnload, true);
  assert.ok(calls.some(([method, params]) => method === 'Target.closeTarget' && params.targetId === 'target-7'));
  assert.ok(!calls.some(([method]) => method === 'tabs.remove'));
});
test('cancel during target lookup never falls through to tab removal', async () => {
  const cancel = new AbortController();
  const { controller, calls } = fixture({ 'Target.getTargetInfo': () => { cancel.abort(); return {}; } });
  await controller.execute('claim', { tabId: 7 });
  const state = controller.attached.get(7);
  await assert.rejects(controller.execute('close', { tabId: 7 }, cancel.signal), /CANCELED|aborted/i);
  assert.equal(calls.filter(([name]) => name === 'tabs.remove' || name === 'Target.closeTarget').length, 0);
  assert.equal(state.acceptBeforeUnload, false);
  assert.equal(controller.attached.has(7), false);
  assert.equal(calls.filter(([name]) => name === 'detach').length, 1);
});

test('accepting an existing leave dialog does not close a new document or leak the debugger', async () => {
  const { controller, calls, listeners } = fixture();
  await controller.execute('claim', { tabId: 7 });
  listeners.event({ tabId: 7 }, 'Page.javascriptDialogOpening', { type: 'beforeunload', message: 'Leave?' });
  await assert.rejects(controller.execute('close', { tabId: 7 }), /CLOSE_OUTCOME_UNKNOWN/);
  assert.equal(calls.filter(([name]) => name === 'Page.handleJavaScriptDialog').length, 1);
  assert.ok(!calls.some(([name]) => name === 'tabs.remove' || name === 'Target.closeTarget'));
  assert.equal(calls.filter(([name]) => name === 'detach').length, 1);
});

test('a lost target close reply never triggers a second close', async () => {
  const { controller, calls } = fixture({
    'Target.getTargetInfo': () => ({ targetInfo: { targetId: 'page' } }),
    'Target.closeTarget': () => { throw new Error('reply lost'); },
  });
  await controller.execute('claim', { tabId: 7 });
  await assert.rejects(controller.execute('close', { tabId: 7 }), error => {
    assert.equal(error.failure.retry, 'inspect');
    assert.equal(error.failure.actionSent, null);
    return true;
  });
  assert.equal(calls.filter(([name]) => name === 'Target.closeTarget').length, 1);
  assert.ok(!calls.some(([name]) => name === 'tabs.remove'));
});

test('automatic close uses a real signal and falls back only on failed discovery', async () => {
  const { controller, calls } = fixture({ 'Target.getTargetInfo': () => { throw new Error('unsupported'); } });
  await controller.closeTab(7, undefined, { attachIfNeeded: true });
  assert.equal(calls.filter(([name]) => name === 'Target.getTargetInfo').length, 1);
  assert.equal(calls.filter(([name]) => name === 'tabs.remove').length, 1);
});

test('close auto-accepts a beforeunload prompt by default', async () => {
  const { controller, api, calls, listeners } = fixture();
  await controller.execute('claim', { tabId: 7 });
  api.tabs.remove = async id => {
    calls.push(['tabs.remove', id]);
    listeners.event({ tabId: id }, 'Page.javascriptDialogOpening', { type: 'beforeunload', message: 'Leave?' });
  };
  calls.length = 0;
  const result = await controller.execute('close', { tabId: 7 });
  assert.equal(result.forcedBeforeUnload, true);
  assert.ok(calls.some(([method, params]) => method === 'Page.handleJavaScriptDialog' && params.accept === true));
});
test('close with force=false leaves a beforeunload prompt to the user', async () => {
  const { controller, api, calls, listeners } = fixture();
  await controller.execute('claim', { tabId: 7 });
  api.tabs.remove = async id => {
    calls.push(['tabs.remove', id]);
    listeners.event({ tabId: id }, 'Page.javascriptDialogOpening', { type: 'beforeunload', message: 'Leave?' });
  };
  calls.length = 0;
  const result = await controller.execute('close', { tabId: 7, force: false });
  assert.equal(result.forcedBeforeUnload, false);
  assert.ok(!calls.some(([method]) => method === 'Page.handleJavaScriptDialog'));
});
test('snapshot omits input values and stale references cannot click after navigation', async () => {
  const { controller, listeners, calls } = fixture();
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  assert.ok(!JSON.stringify(snapshot).includes('secret'));
  await controller.execute('click', { tabId: 7, ref: snapshot.elements[0].ref });
  assert.deepEqual(calls.filter(([method]) => method === 'Input.dispatchMouseEvent').map(([, p]) => p.type), ['mouseMoved', 'mousePressed', 'mouseReleased']);
  listeners.event({ tabId: 7 }, 'Page.frameNavigated', { frame: { id: 'main' } });
  await assert.rejects(controller.execute('click', { tabId: 7, ref: snapshot.elements[0].ref }), /STALE_ELEMENT/);
});
test('fill uses real input events, supports clearing and releases handles', async () => {
  const { controller, calls } = fixture();
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  await controller.execute('fill', { tabId: 7, ref: snapshot.elements[1].ref, text: '中文 test' });
  assert.ok(calls.some(([method, params]) => method === 'Input.insertText' && params.text === '中文 test'));
  await controller.execute('fill', { tabId: 7, ref: snapshot.elements[1].ref, text: '' });
  assert.ok(calls.some(([method, params]) => method === 'Input.dispatchKeyEvent' && params.key === 'Backspace'));
  assert.equal(calls.filter(([method]) => method === 'Runtime.releaseObject').length, 2);
});
test('click forwards the requested button and click count', async () => {
  const { controller, calls } = fixture();
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  await controller.execute('click', { tabId: 7, ref: snapshot.elements[0].ref, button: 'right', count: 2 });
  const pressed = calls.find(([method, params]) => method === 'Input.dispatchMouseEvent' && params.type === 'mousePressed')[1];
  assert.equal(pressed.button, 'right');
  assert.equal(pressed.buttons, 2);
  assert.equal(pressed.clickCount, 2);
});

test('hover moves the pointer without pressing a button', async () => {
  const { controller, calls } = fixture();
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  const result = await controller.execute('hover', { tabId: 7, ref: snapshot.elements[0].ref });
  assert.deepEqual([result.x, result.y], [20, 30]);
  const mouse = calls.filter(([method]) => method === 'Input.dispatchMouseEvent').map(([, params]) => params.type);
  assert.deepEqual(mouse, ['mouseMoved']);
});

test('hover accepts a selector, matching the schema', async () => {
  const { controller, calls } = fixture({
    'Runtime.evaluate': params => {
      assert.match(params.expression, /queryDeep\(document, "#hover"\)/);
      return { result: { value: { x: 100, y: 200 } } };
    },
  });
  await controller.execute('claim', { tabId: 7 });
  const result = await controller.execute('hover', { tabId: 7, selector: '#hover' });
  assert.deepEqual([result.x, result.y], [100, 200]);
  const moved = calls.find(([method, params]) => method === 'Input.dispatchMouseEvent' && params.type === 'mouseMoved')[1];
  assert.deepEqual([moved.x, moved.y], [100, 200]);
});

test('hover still rejects a call with neither ref, selector nor coordinates', async () => {
  const { controller } = fixture();
  await controller.execute('claim', { tabId: 7 });
  await assert.rejects(controller.execute('hover', { tabId: 7 }), /HOVER_TARGET: give ref, selector, or x and y/);
});

test('drag with toText pins the target so a page rewrite cannot break the drop', async () => {
  const plan = { a: { x: 10, y: 20 }, b: { x: 120, y: 160 }, native: true, aIn: true, bIn: true };
  const expressions = [];
  const { controller, calls } = fixture({
    'Runtime.evaluate': params => {
      expressions.push(params.expression);
      if (params.expression.includes('aIn')) return { result: { value: plan } };
      return { result: { value: { accepted: true } } };
    },
  });
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  await controller.execute('drag', { tabId: 7, fromRef: snapshot.elements[0].ref, toText: '放置区' });
  const planExpression = expressions.find(text => text.includes('aIn'));
  assert.match(planExpression, /setAttribute\('data-dsh-drag-dst'/);
  const dropExpression = expressions.find(text => text.includes('DragEvent'));
  assert.match(dropExpression, /data-dsh-drag-dst/);
  assert.doesNotMatch(dropExpression, /innerText/);
});

test('drag resolves refs and markers inside open shadow roots', async () => {
  const plan = { a: { x: 1, y: 2 }, b: { x: 3, y: 4 }, native: true, aIn: true, bIn: true };
  const expressions = [];
  const { controller } = fixture({
    'Runtime.evaluate': params => {
      expressions.push(params.expression);
      if (params.expression.includes('aIn')) return { result: { value: plan } };
      if (params.expression.includes('DragEvent')) return { result: { value: { accepted: true } } };
      return { result: { value: true } };
    },
  });
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  await controller.execute('drag', { tabId: 7, fromRef: snapshot.elements[0].ref, toRef: snapshot.elements[1].ref });
  const planExpression = expressions.find(text => text.includes('aIn'));
  assert.match(planExpression, /queryDeep\(document, "\[data-dsh-drag-src=/);
  assert.match(planExpression, /queryDeep\(document, "\[data-dsh-drag-dst=/);
  const dropExpression = expressions.find(text => text.includes('DragEvent'));
  assert.match(dropExpression, /queryDeep\(document, "\[data-dsh-drag-src=/);
  assert.match(dropExpression, /queryDeep\(document, "\[data-dsh-drag-dst=/);
  const cleanupExpression = expressions.find(text => text.includes('removeAttribute'));
  assert.match(cleanupExpression, /queryDeepAll\(document, /);
});

test('drag toText also searches open shadow roots for the drop target', async () => {
  const plan = { a: { x: 1, y: 2 }, b: { x: 3, y: 4 }, native: false, aIn: true, bIn: true };
  const expressions = [];
  const { controller } = fixture({
    'Runtime.evaluate': params => {
      expressions.push(params.expression);
      if (params.expression.includes('aIn')) return { result: { value: plan } };
      return { result: { value: true } };
    },
  });
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  await controller.execute('drag', { tabId: 7, fromRef: snapshot.elements[0].ref, toText: 'Drop here' });
  const planExpression = expressions.find(text => text.includes('aIn'));
  assert.match(planExpression, /shadowRoot/);
});

const flushWait = () => new Promise(resolve => setImmediate(resolve));

for (const action of ['wait', 'assert']) {
  test(`${action} rechecks a URL change during tabs.get and wakes on same-document navigation`, async t => {
    const { controller, api, listeners } = fixture();
    await controller.execute('claim', { tabId: 7 });
    const state = controller.attached.get(7);
    state.mainFrameId = 'main';
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
    let reads = 0;
    let url = 'https://example.com/start';
    api.tabs.get = async () => {
      if (++reads === 2) { // The first read is the common URL safety check.
        listeners.event({ tabId: 7 }, 'Page.frameNavigated', { frame: { id: 'main' } });
        return { id: 7, url: 'https://example.com/done' }; // stale hit
      }
      return { id: 7, url };
    };
    const waiting = controller.execute(action, { tabId: 7, urlContains: '/done', timeoutMs: 1000 });
    await flushWait();
    assert.equal(reads, 3);
    assert.equal(state.waitEvents.size, 1);
    listeners.event({ tabId: 7 }, 'Page.navigatedWithinDocument', { frameId: 'child', url: 'https://example.com/done' });
    await flushWait();
    assert.equal(reads, 3);
    url = 'https://example.com/done';
    listeners.event({ tabId: 7 }, 'Page.navigatedWithinDocument', { frameId: 'main' });
    await flushWait();
    assert.equal(state.waitEvents.size, 0);
    assert.equal((await waiting).waitedMs, 0);
  });
}

test('a missed navigation event still falls back to a URL read', async t => {
  const { controller, api } = fixture();
  await controller.execute('claim', { tabId: 7 });
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  const pending = controller.execute('wait', { tabId: 7, urlContains: '/done' });
  await flushWait();
  api.tabs.get = async id => ({ id, url: 'https://example.com/done' });
  t.mock.timers.tick(250);
  assert.equal((await pending).waitedMs, 250);
  assert.equal(controller.attached.get(7).waitEvents.size, 0);
});

test('a replacement attachment during URL preflight never receives the old navigation', async () => {
  const { controller, api, calls, listeners } = fixture();
  await controller.execute('claim', { tabId: 7 });
  const get = api.tabs.get;
  api.tabs.get = async id => {
    api.tabs.get = get;
    listeners.detach({ tabId: id }, 'target_closed');
    await controller.execute('claim', { tabId: id });
    return get(id);
  };
  await assert.rejects(controller.perform('navigate', { tabId: 7, url: 'https://example.com/new' }), /TAB_NOT_ATTACHED/);
  assert.ok(!calls.some(([method]) => method === 'Page.navigate'));
});

test('failed and canceled reloads stop their load listener without replay', async () => {
  let fail = true;
  const { controller, calls } = fixture({ 'Page.reload': () => { if (fail) throw new Error('reload failed'); return {}; } });
  await controller.execute('claim', { tabId: 7 });
  const state = controller.attached.get(7);
  const reload = signal => controller.execute('history', { tabId: 7, action: 'reload' }, signal);
  await assert.rejects(reload(), /reload failed/);
  assert.equal(state.waitEvents.size, 0);
  fail = false;
  const cancel = new AbortController();
  const pending = reload(cancel.signal);
  await flushWait();
  assert.equal(state.waitEvents.size, 1);
  cancel.abort();
  await assert.rejects(pending, /COMMAND_CANCELED/);
  assert.equal(state.waitEvents.size, 0);
  assert.equal(calls.filter(([method]) => method === 'Page.reload').length, 2);
});

test('network idle schedules the exact remaining quiet time and rechecks intervening traffic', async t => {
  const { controller, listeners } = fixture();
  await controller.execute('claim', { tabId: 7 });
  const state = controller.attached.get(7);
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  const event = (method, requestId) => listeners.event({ tabId: 7 }, `Network.${method}`, { requestId, request: { url: 'https://example.com/path' } });
  event('requestWillBeSent', 'first');
  let result;
  const waiting = controller.execute('wait', { tabId: 7, networkIdle: true, timeoutMs: 2000 }).then(value => { result = value; });
  await flushWait();
  assert.equal(state.waitEvents.size, 1);
  t.mock.timers.tick(117);
  event('loadingFinished', 'first');
  await flushWait();
  t.mock.timers.tick(432);
  event('requestWillBeSent', 'second');
  event('loadingFailed', 'second');
  await flushWait();
  t.mock.timers.tick(68);
  await flushWait();
  t.mock.timers.tick(431);
  await flushWait();
  assert.equal(result, undefined);
  t.mock.timers.tick(1);
  await flushWait();
  assert.equal(result?.waitedMs, 1049);
  assert.equal(state.waitEvents.size, 0);
  await waiting;
});

test('network wait diagnostics omit credentials, queries, fragments and excess URLs', async () => {
  const { controller, listeners } = fixture();
  await controller.execute('claim', { tabId: 7 });
  for (let i = 0; i < 10; i++) listeners.event({ tabId: 7 }, 'Network.requestWillBeSent', {
    requestId: String(i), request: { url: `https://secret@example.com/p${i}?token=secret#secret` },
  });
  await assert.rejects(controller.execute('wait', { tabId: 7, networkIdle: true, timeoutMs: 100 }), error => {
    assert.match(error.message, /WAIT_TIMEOUT.*inFlight=10.*example.com/);
    assert.doesNotMatch(error.message, /secret|token/);
    assert.ok(error.message.match(/example.com/g).length <= 5);
    return true;
  });
});

test('detach rejects active response and idle waits and removes listeners synchronously', async () => {
  const { controller, listeners } = fixture();
  await controller.execute('claim', { tabId: 7 });
  const state = controller.attached.get(7);
  const pending = [controller.execute('wait_response', { tabId: 7, status: 200, timeoutMs: 500 }),
    controller.execute('wait', { tabId: 7, networkIdle: true, timeoutMs: 500 })].map(p => assert.rejects(p, /TAB_NOT_ATTACHED/));
  await flushWait();
  listeners.detach({ tabId: 7 }, 'target_closed');
  assert.equal(state.waitEvents.size, 0);
  await Promise.all(pending);
});

test('detach after a matching event cannot read the body from a different session', async () => {
  const { controller, calls, listeners } = fixture();
  await controller.execute('claim', { tabId: 7 });
  const pending = controller.execute('wait_response', { tabId: 7, status: 200, includeBody: true });
  const target = { tabId: 7 };
  const requestId = 'r';
  const url = 'https://example.com/';
  listeners.event(target, 'Network.requestWillBeSent', { requestId, request: { url, method: 'GET' } });
  listeners.event(target, 'Network.responseReceived', { requestId, response: { url, status: 200 } });
  listeners.event(target, 'Network.loadingFinished', { requestId });
  listeners.detach(target, 'target_closed');
  await assert.rejects(pending, /TAB_NOT_ATTACHED/);
  assert.ok(!calls.some(([method]) => method === 'Network.getResponseBody'));
});

test('changed text returned during detach cannot satisfy a wait', async () => {
  const { controller, listeners } = fixture();
  await controller.execute('claim', { tabId: 7 });
  let reads = 0;
  controller.text = async () => {
    if (++reads === 2) listeners.detach({ tabId: 7 }, 'target_closed');
    return { digest: reads, preview: String(reads) };
  };
  await assert.rejects(controller.execute('wait', { tabId: 7, selector: '#status', changed: true }), /TAB_NOT_ATTACHED/);
});

test('networkIdle forgets requests that belong to the previous document', async () => {
  const { controller, listeners } = fixture();
  await controller.execute('claim', { tabId: 7 });
  listeners.event({ tabId: 7 }, 'Network.requestWillBeSent', { requestId: 'r1', request: { url: 'https://example.com/slow' } });
  listeners.event({ tabId: 7 }, 'Page.frameNavigated', { frame: { id: 7, parentId: undefined } });
  const quiet = await controller.execute('wait', { tabId: 7, networkIdle: true, timeoutMs: 2000 });
  assert.equal(quiet.gone, false);
  assert.ok(quiet.waitedMs < 2000);
});

test('network records redacted headers and timings without storing the query string', async () => {
  const { controller, listeners } = fixture();
  await controller.execute('claim', { tabId: 7 });
  listeners.event({ tabId: 7 }, 'Network.requestWillBeSent', {
    requestId: 'r9', type: 'Fetch',
    request: { method: 'POST', url: 'https://example.com/api?token=leak', headers: { Authorization: 'Bearer secret', Referer: 'https://example.com/page?q=1', 'Content-Type': 'application/json' } },
  });
  listeners.event({ tabId: 7 }, 'Network.responseReceived', {
    requestId: 'r9', type: 'Fetch',
    response: { status: 201, mimeType: 'application/json', headers: { 'Set-Cookie': 'sid=abc', 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' } },
  });
  listeners.event({ tabId: 7 }, 'Network.loadingFinished', { requestId: 'r9' });

  const list = await controller.execute('network', { tabId: 7 });
  assert.equal(list.requests[0].url, 'https://example.com/api');
  assert.equal(list.requests[0].status, 201);
  assert.ok(Number.isFinite(list.requests[0].ttfbMs));
  assert.ok(Number.isFinite(list.requests[0].durationMs));
  assert.equal(list.requests[0].requestHeaders, undefined);

  const detail = await controller.execute('network', { tabId: 7, requestId: 'r9', headers: true });
  assert.equal(detail.requestHeaders.authorization, '[redacted]');
  assert.equal(detail.requestHeaders.referer, 'https://example.com/page');
  assert.equal(detail.requestHeaders['content-type'], 'application/json');
  assert.equal(detail.responseHeaders['set-cookie'], '[redacted]');
  assert.equal(detail.responseHeaders['access-control-allow-origin'], '*');
  assert.equal(detail.text, undefined);
});

test('header redaction covers credential names it was never told about', async () => {
  const { controller, listeners } = fixture();
  await controller.execute('claim', { tabId: 7 });
  listeners.event({ tabId: 7 }, 'Network.requestWillBeSent', {
    requestId: 'r1', request: {
      method: 'GET', url: 'https://example.com/api',
      headers: {
        'X-Access-Token': 'leak-1', 'X-CSRFToken': 'leak-2', 'X-Session-Token': 'leak-3',
        'X-Client-Secret': 'leak-4', 'X-Amz-Credential': 'leak-5', 'Authorization': 'leak-6',
        'X-Request-Id': 'keep-me', 'Content-Type': 'application/json',
      },
    },
  });
  const detail = await controller.execute('network', { tabId: 7, requestId: 'r1', headers: true });
  for (const name of ['x-access-token', 'x-csrftoken', 'x-session-token', 'x-client-secret', 'x-amz-credential', 'authorization']) {
    assert.equal(detail.requestHeaders[name], '[redacted]', `${name} leaked`);
  }
  assert.equal(detail.requestHeaders['x-request-id'], 'keep-me');
  assert.equal(detail.requestHeaders['content-type'], 'application/json');
});

test('a request with more headers than the cap says so instead of dropping them silently', async () => {
  const { controller, listeners } = fixture();
  await controller.execute('claim', { tabId: 7 });
  const headers = {};
  for (let i = 0; i < 45; i += 1) headers[`x-h${i}`] = 'v';
  listeners.event({ tabId: 7 }, 'Network.requestWillBeSent', { requestId: 'r1', request: { method: 'GET', url: 'https://example.com/', headers } });
  const detail = await controller.execute('network', { tabId: 7, requestId: 'r1', headers: true });
  assert.equal(detail.headersTruncated, true);
  assert.equal(Object.keys(detail.requestHeaders).length, 40);
});

test('a redirect keeps one entry, the final request headers and the original start time', async () => {
  const { controller, listeners } = fixture();
  await controller.execute('claim', { tabId: 7 });
  listeners.event({ tabId: 7 }, 'Network.requestWillBeSent', { requestId: 'r2', request: { method: 'GET', url: 'https://example.com/old', headers: { Authorization: 'a' } } });
  listeners.event({ tabId: 7 }, 'Network.requestWillBeSent', { requestId: 'r2', request: { method: 'GET', url: 'https://example.com/new', headers: { Authorization: 'b' } } });
  const list = await controller.execute('network', { tabId: 7 });
  assert.deepEqual(list.requests.map(r => r.url), ['https://example.com/new']);
  const detail = await controller.execute('network', { tabId: 7, requestId: 'r2', headers: true });
  assert.equal(detail.requestHeaders.authorization, '[redacted]');
});

test('a reused request ID cannot inherit response headers, timings or ordering from an earlier request', async () => {
  const { controller, listeners } = fixture();
  await controller.execute('claim', { tabId: 7 });
  const start = id => listeners.event({ tabId: 7 }, 'Network.requestWillBeSent', {
    requestId: id, request: { method: 'GET', url: `https://example.org/${id}` },
  });
  start('reuse');
  listeners.event({ tabId: 7 }, 'Network.responseReceived', {
    requestId: 'reuse', response: { status: 200, headers: { 'X-Old': 'old' } },
  });
  listeners.event({ tabId: 7 }, 'Network.loadingFinished', { requestId: 'reuse' });
  for (let i = 0; i < 199; i++) start(String(i));
  start('reuse');
  const fresh = await controller.execute('network', { tabId: 7, requestId: 'reuse', headers: true });
  assert.deepEqual(fresh.responseHeaders, {});
  assert.equal(fresh.ttfbMs, undefined);
  assert.equal(fresh.durationMs, undefined);
  start('last');
  const history = await controller.execute('network', { tabId: 7, limit: 2 });
  assert.equal(history.total, 200);
  assert.deepEqual(history.requests.map(row => row.requestId), ['reuse', 'last']);
  await assert.rejects(controller.execute('network', { tabId: 7, requestId: '0', headers: true }), /REQUEST_NOT_FOUND/);
});

test('a body read must not return data after its attachment or request ID changes', async () => {
  for (const detach of [false, true]) {
    const { controller, listeners } = fixture({ 'Network.getResponseBody': () => {
      if (detach) listeners.detach({ tabId: 7 }, 'target_closed');
      else start();
      return { body: 'discard this body' };
    } });
    const start = () => listeners.event({ tabId: 7 }, 'Network.requestWillBeSent', {
      requestId: 'one', request: { method: 'GET', url: 'https://example.org/new' },
    });
    await controller.execute('claim', { tabId: 7 });
    start();
    await assert.rejects(controller.execute('network', { tabId: 7, requestId: 'one' }),
      detach ? /TAB_NOT_ATTACHED/ : /NETWORK_BODY_UNAVAILABLE/);
  }
});

test('select sets the option through the page and reports its label', async () => {
  const { controller } = fixture();
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  const result = await controller.execute('select', { tabId: 7, ref: snapshot.elements[0].ref, value: 'b' });
  assert.deepEqual(result, { tabId: 7, value: 'b', label: 'B' });
});

test('key combinations use modifiers and named keys keep their text', async () => {
  const { controller, calls } = fixture();
  await controller.execute('claim', { tabId: 7 });
  await controller.execute('key', { tabId: 7, key: 'meta+a' });
  let down = calls.filter(([method, params]) => method === 'Input.dispatchKeyEvent' && params.type === 'rawKeyDown').at(-1)[1];
  assert.equal(down.key, 'a');
  assert.equal(down.modifiers, 4);
  assert.equal(down.windowsVirtualKeyCode, 65);
  assert.equal(down.commands, undefined);
  calls.length = 0;
  await controller.execute('key', { tabId: 7, key: 'Enter' });
  down = calls.find(([method, params]) => method === 'Input.dispatchKeyEvent' && params.type === 'keyDown')[1];
  assert.equal(down.text, '\r');
});

test('edit shortcuts carry their browser editing command', async () => {
  const { controller, calls } = fixture();
  await controller.execute('claim', { tabId: 7 });
  for (const [key, command] of [['meta+v', 'paste'], ['ctrl+v', 'paste'], ['meta+c', 'copy'], ['ctrl+c', 'copy'], ['meta+x', 'cut'], ['ctrl+x', 'cut']]) {
    calls.length = 0;
    const result = await controller.execute('key', { tabId: 7, key });
    const downs = calls.filter(([method, params]) => method === 'Input.dispatchKeyEvent' && params.type === 'rawKeyDown');
    const ups = calls.filter(([method, params]) => method === 'Input.dispatchKeyEvent' && params.type === 'keyUp');
    assert.deepEqual(downs[0][1].commands, [command], `${key} sends ${command}`);
    assert.equal(ups[0][1].commands, undefined, 'the keyUp does not repeat the command');
    assert.equal(result.command, command);
  }
  calls.length = 0;
  const explicit = await controller.execute('key', { tabId: 7, key: 'ctrl+shift+v', command: 'paste' });
  let down = calls.find(([method, params]) => method === 'Input.dispatchKeyEvent' && params.type === 'rawKeyDown')[1];
  assert.deepEqual(down.commands, ['paste']);
  assert.equal(explicit.command, 'paste');
  calls.length = 0;
  await controller.execute('key', { tabId: 7, key: 'ctrl+shift+v' });
  down = calls.find(([method, params]) => method === 'Input.dispatchKeyEvent' && params.type === 'rawKeyDown')[1];
  assert.equal(down.commands, undefined, 'shift variants stay plain keys unless command is given');
});

test('a pending dialog is reported in the snapshot and can be accepted', async () => {
  const { controller, calls, listeners } = fixture();
  await controller.execute('claim', { tabId: 7 });
  listeners.event({ tabId: 7 }, 'Page.javascriptDialogOpening', { type: 'confirm', message: 'Sure?' });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  assert.deepEqual(snapshot.dialog, { type: 'confirm', message: 'Sure?', defaultPrompt: '' });
  const result = await controller.execute('dialog', { tabId: 7, accept: true });
  assert.equal(result.accepted, true);
  assert.ok(calls.some(([method, params]) => method === 'Page.handleJavaScriptDialog' && params.accept === true));
  assert.equal((await controller.execute('snapshot', { tabId: 7 })).dialog, null);
});

test('wait requires exactly one condition and returns as soon as it is visible', async () => {
  const { controller } = fixture();
  await controller.execute('claim', { tabId: 7 });
  await assert.rejects(controller.execute('wait', { tabId: 7 }), /WAIT_CONDITION/);
  await assert.rejects(controller.execute('wait', { tabId: 7, selector: '#ready', text: 'Ready' }), /WAIT_CONDITION/);
  const result = await controller.execute('wait', { tabId: 7, selector: '#ready', timeoutMs: 1000 });
  assert.equal(result.gone, false);
  assert.ok(result.waitedMs >= 0);
});

for (const timeoutMs of [999, 1000]) test(`selector throttle uses the requested ${timeoutMs}ms even across a clock tick`, async t => {
  const { controller } = fixture();
  await controller.execute('claim', { tabId: 7 });
  let now = 10000;
  // Two consecutive clock reads need not be in the same millisecond.
  t.mock.method(Date, 'now', () => now++);
  const scans = [];
  controller.condition = async (id, args, signal, cdp, objectId, deep) => { scans.push(deep); return false; };
  controller.pauseCondition = async () => { now += 50; };
  await assert.rejects(controller.execute('wait', { tabId: 7, selector: '#missing', timeoutMs }), /WAIT_TIMEOUT/);
  assert.equal(scans[0], true);
  assert.equal(scans[1], timeoutMs < 1000);
  assert.equal(scans.at(-1), true);
});

test('wait deep-scans shadow roots on a bounded rhythm while it keeps polling', async () => {
  const { controller, api, listeners } = fixture();
  await controller.execute('claim', { tabId: 7 });
  controller.attached.get(7).mainFrameId = 'main';
  const expressions = [];
  api.debugger.sendCommand = async (target, method, params) => {
    if (method === 'Page.createIsolatedWorld') return { executionContextId: 42 };
    if (method === 'Runtime.evaluate' && params.contextId === 42) return { result: { value: true } };
    if (method === 'Runtime.evaluate') {
      expressions.push(params.expression);
      return { result: { value: false } };
    }
    return {};
  };
  // A busy page wakes the poll every few milliseconds; before the rhythm existed
  // every one of those wakes ran the full shadow-root walk.
  const wake = setInterval(() => {
    listeners.event({ tabId: 7 }, 'Runtime.bindingCalled', { name: '__dshChromeDomChanged', executionContextId: 42, payload: controller.attached.get(7).domObserver?.token });
  }, 5);
  try {
    await assert.rejects(
      controller.execute('wait', { tabId: 7, selector: '#missing', timeoutMs: 1000 }),
      /WAIT_TIMEOUT/,
    );
  } finally {
    clearInterval(wake);
  }
  const shallow = expressions.filter(text => text.includes('queryDeep(document, "#missing", false, true)'));
  const deep = expressions.filter(text => text.includes('queryDeep(document, "#missing", true, true)'));
  assert.ok(deep.length >= 1, 'the first round deep-scans');
  assert.ok(shallow.length > deep.length, `most polls stay on document.querySelector (shallow=${shallow.length}, deep=${deep.length})`);
  // timeoutMs 1000 is entirely inside the last-second tail, where a deep pass is
  // allowed at most once per 250ms: the first at 0ms, then at 250/500/750/1000,
  // so five at most even when the loop is woken every 5ms. The old code deep
  // scanned once per poll, which this wake rate turns into ~100+.
  assert.ok(deep.length <= 5, `deep scans stay bounded per wait (deep=${deep.length})`);
});

for (const action of ['wait', 'assert']) {
  test(`${action} checks shadow roots before timing out on a shallow miss`, async t => {
    const { controller, api } = fixture();
    await controller.execute('claim', { tabId: 7 });
    let elapsed = 0;
    const start = Date.now();
    t.mock.method(Date, 'now', () => start + elapsed);
    controller.observeDom = async () => undefined;
    controller.pauseCondition = async () => {
      elapsed = Math.min(elapsed + 250, action === 'wait' ? 1100 : 1099);
    };
    const scans = [];
    api.debugger.sendCommand = async (_, method, params) => {
      if (method !== 'Runtime.evaluate') return {};
      const deep = params.expression.includes('queryDeep(document, "#late", true, true)');
      if (elapsed === 1099) elapsed++; // The shallow CDP call crosses the deadline.
      if (deep) scans.push(elapsed);
      return { result: { value: deep && elapsed >= 1050 } };
    };
    const result = await controller.execute(action, { tabId: 7, selector: '#late', timeoutMs: 1100 });
    assert.equal(result.waitedMs, 1100);
    assert.deepEqual(scans, [0, 250, 500, 750, 1000, 1100]);
  });
}

test('a wait shorter than the poll gap still deep-scans after the first round', async () => {
  const { controller, api, listeners } = fixture();
  await controller.execute('claim', { tabId: 7 });
  controller.attached.get(7).mainFrameId = 'main';
  const expressions = [];
  api.debugger.sendCommand = async (target, method, params) => {
    if (method === 'Page.createIsolatedWorld') return { executionContextId: 42 };
    if (method === 'Runtime.evaluate' && params.contextId === 42) return { result: { value: true } };
    if (method === 'Runtime.evaluate') {
      expressions.push(params.expression);
      return { result: { value: false } };
    }
    return {};
  };
  const wake = setInterval(() => {
    listeners.event({ tabId: 7 }, 'Runtime.bindingCalled', { name: '__dshChromeDomChanged', executionContextId: 42, payload: controller.attached.get(7).domObserver?.token });
  }, 5);
  try {
    await assert.rejects(
      controller.execute('wait', { tabId: 7, selector: '#late', timeoutMs: 200 }),
      /WAIT_TIMEOUT/,
    );
  } finally {
    clearInterval(wake);
  }
  const deep = expressions.filter(text => text.includes('queryDeep(document, "#late", true, true)'));
  // 200ms is shorter than the 250ms gap itself, so on the throttled path only the
  // first round could ever deep-scan.
  // after the first: a shadow-root element appearing at 100ms would be missed and
  // the wait would time out even though it was there. Only waits at least one
  // tail long pay the gap.
  assert.ok(deep.length >= 2, `a short wait keeps deep-scanning (deep=${deep.length})`);
});

test('wait gone never decides absence from a shallow selector pass', async () => {
  const { controller, api } = fixture();
  await controller.execute('claim', { tabId: 7 });
  const expressions = [];
  api.debugger.sendCommand = async (target, method, params) => {
    if (method === 'Runtime.evaluate') {
      expressions.push(params.expression);
      // Present for the first polls, then gone, so the loop really iterates.
      return { result: { value: expressions.length <= 2 } };
    }
    return {};
  };
  const result = await controller.execute('wait', { tabId: 7, selector: '#gone', gone: true, timeoutMs: 2000 });
  assert.equal(result.gone, true);
  assert.ok(expressions.length >= 3, `the absence wait polled more than once (polls=${expressions.length})`);
  // "Gone" is decided by a miss, so a shallow pass would call a live shadow-root
  // element gone. Every poll of an absence wait has to take the deep pass.
  for (const expression of expressions) assert.match(expression, /queryDeep\(document, "#gone", true, true\)/);
});

test('the text digest notices a same-length change in the middle', async () => {
  const { TEXT_DIGEST_JS } = await import('../extension/controller.js');
  const digestOf = text => new Function('el', `${TEXT_DIGEST_JS} return digest;`)({ innerText: text, isConnected: true });
  const padded = middle => `${'x'.repeat(300)}${middle}${'y'.repeat(300)}`;
  // Sampling only the two ends, the way the first cut did, misses this change.
  assert.notEqual(digestOf(padded('AAA')), digestOf(padded('BBB')));
  assert.equal(digestOf(padded('AAA')), digestOf(padded('AAA')));
});

test('wait changed returns as soon as the watched text differs', async () => {
  const { controller, api } = fixture();
  await controller.execute('claim', { tabId: 7 });
  const seen = ['Loading', 'Loading', 'Done'];
  let index = 0;
  api.debugger.sendCommand = async (target, method) => (method === 'Runtime.evaluate' ? { result: { value: { digest: seen[Math.min(index++, seen.length - 1)], preview: seen[Math.max(0, index - 1)] } } } : {});
  const result = await controller.execute('wait', { tabId: 7, selector: '#status', changed: true, timeoutMs: 3000 });
  assert.equal(result.changed, true);
  assert.equal(result.before, 'Loading');
  assert.equal(result.after, 'Done');
  assert.equal(result.changeNote, undefined);
});

test('wait changed keeps watching a replacement that carries the same text', async () => {
  const { controller, api } = fixture();
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  const base = api.debugger.sendCommand;
  let originalCalls = 0;
  let freshCalls = 0;
  api.debugger.sendCommand = async (target, method, params) => {
    if (method === 'Runtime.callFunctionOn' && String(params.functionDeclaration).includes('innerText')) {
      if (params.objectId === 'remote-2') {
        freshCalls += 1;
        // The node that replaced the old one starts with the same text.
        return { result: { value: freshCalls === 1 ? { connected: true, digest: 'old', preview: 'old' } : { connected: true, digest: 'new', preview: 'new' } } };
      }
      originalCalls += 1;
      return { result: { value: originalCalls === 1 ? { connected: true, digest: 'old', preview: 'old' } : { connected: false, digest: 'old', preview: 'old' } } };
    }
    return base(target, method, params);
  };
  controller.element = async () => 'remote-1';
  controller.healRef = async () => 'remote-2';
  const result = await controller.execute('wait', { tabId: 7, ref: snapshot.elements[0].ref, changed: true, timeoutMs: 3000 });
  assert.equal(result.changed, true);
  assert.equal(result.after, 'new');
  // The text really changed on the new node, so this is not the rebind shortcut.
  assert.equal(result.changeNote, undefined);
  assert.ok(freshCalls >= 2);
});

test('wait changed reports the text carried by the replacement node', async () => {
  const { controller, api } = fixture();
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  const base = api.debugger.sendCommand;
  let calls = 0;
  api.debugger.sendCommand = async (target, method, params) => {
    if (method === 'Runtime.callFunctionOn' && String(params.functionDeclaration).includes('innerText')) {
      if (params.objectId === 'remote-2') return { result: { value: { connected: true, digest: 'new', preview: 'new' } } };
      calls += 1;
      return { result: { value: calls === 1 ? { connected: true, digest: 'old', preview: 'old' } : { connected: false, digest: 'old', preview: 'old' } } };
    }
    return base(target, method, params);
  };
  controller.element = async () => 'remote-1';
  controller.healRef = async () => 'remote-2';
  const result = await controller.execute('wait', { tabId: 7, ref: snapshot.elements[0].ref, changed: true, timeoutMs: 3000 });
  assert.equal(result.changed, true);
  assert.equal(result.after, 'new');
  assert.match(result.changeNote, /replaced the element/);
});

test('wait changed says why it gave up when the replaced ref cannot be re-bound', async () => {
  const { controller, api } = fixture();
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  const base = api.debugger.sendCommand;
  api.debugger.sendCommand = async (target, method, params) => {
    if (method === 'Runtime.callFunctionOn') return { result: { value: { connected: false, digest: 'gone', preview: 'gone' } } };
    return base(target, method, params);
  };
  controller.element = async () => 'remote-1';
  controller.healRef = async () => null;
  await assert.rejects(
    () => controller.execute('wait', { tabId: 7, ref: snapshot.elements[0].ref, changed: true, timeoutMs: 3000 }),
    error => /WAIT_CHANGED_SOURCE_MISSING/.test(error.message) && /pass a selector/.test(error.message),
  );
});

test('wait changed reports a change that happened past the visible preview', async () => {
  const { controller, api } = fixture();
  await controller.execute('claim', { tabId: 7 });
  const head = 'log line\n'.repeat(200);
  const seen = [
    { digest: `${head.length}:${head}`, preview: head.slice(0, 500) },
    { digest: `${head.length + 4}:${head}`, preview: head.slice(0, 500) },
  ];
  let index = 0;
  api.debugger.sendCommand = async (target, method) => (method === 'Runtime.evaluate' ? { result: { value: seen[Math.min(index++, seen.length - 1)] } } : {});
  const result = await controller.execute('wait', { tabId: 7, selector: '#log', changed: true, timeoutMs: 3000 });
  assert.equal(result.changed, true);
  assert.equal(result.before, result.after);
  assert.match(result.changeNote, /outside the returned preview/);
});

test('wait changed rejects a missing watch target and a contradictory gone', async () => {
  const { controller, api } = fixture();
  await controller.execute('claim', { tabId: 7 });
  await assert.rejects(controller.execute('wait', { tabId: 7, changed: true, text: 'Ready' }), /WAIT_CONDITION: changed needs selector or ref/);
  await assert.rejects(controller.execute('wait', { tabId: 7, changed: true, gone: true, selector: '#a' }), /WAIT_CONDITION: changed and gone/);
  api.debugger.sendCommand = async (target, method) => (method === 'Runtime.evaluate' ? { result: { value: null } } : {});
  await assert.rejects(controller.execute('wait', { tabId: 7, selector: '#missing', changed: true, timeoutMs: 500 }), /WAIT_CHANGED_SOURCE_MISSING/);
});

test('wait changed compares the ref text through callFunctionOn', async () => {
  const { controller, api } = fixture();
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  const seen = ['a', 'b'];
  let index = 0;
  const base = api.debugger.sendCommand;
  api.debugger.sendCommand = async (target, method, params) => {
    if (method === 'Runtime.callFunctionOn' && String(params.functionDeclaration).includes('innerText')) {
      const value = seen[Math.min(index++, seen.length - 1)];
      return { result: { value: { digest: value, preview: value } } };
    }
    return base(target, method, params);
  };
  const result = await controller.execute('wait', { tabId: 7, ref: snapshot.elements[0].ref, changed: true, timeoutMs: 3000 });
  assert.deepEqual([result.changed, result.before, result.after], [true, 'a', 'b']);
});

test('upload sends the checked file paths to the file input', async () => {
  const { controller, calls } = fixture();
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  const result = await controller.execute('upload', { tabId: 7, ref: snapshot.elements[0].ref, path: '/tmp/report.txt' });
  assert.deepEqual(result.files, ['report.txt']);
  const call = calls.find(([method]) => method === 'DOM.setFileInputFiles');
  assert.deepEqual(call[1], { files: ['/tmp/report.txt'], backendNodeId: 42 });

  const multiple = await controller.execute('upload', { tabId: 7, ref: snapshot.elements[0].ref, paths: ['/tmp/a.txt', '/tmp/b.txt'] });
  assert.deepEqual(multiple.files, ['a.txt', 'b.txt']);
  assert.deepEqual(calls.filter(([method]) => method === 'DOM.setFileInputFiles').at(-1)[1].files, ['/tmp/a.txt', '/tmp/b.txt']);
  await assert.rejects(controller.execute('upload', { tabId: 7, ref: snapshot.elements[0].ref }), /UPLOAD_TARGET/);
  await assert.rejects(controller.execute('upload', { tabId: 7, ref: snapshot.elements[0].ref, path: '/tmp/a.txt', paths: ['/tmp/b.txt'] }), /UPLOAD_TARGET/);
});

test('click arms file-chooser interception before the mouse events', async () => {
  const { controller, calls } = fixture();
  controller.chooserWaitMs = 20;
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  calls.length = 0;
  const result = await controller.execute('click', { tabId: 7, ref: snapshot.elements[0].ref, chooser: true });
  const armed = calls.findIndex(([method]) => method === 'Page.setInterceptFileChooserDialog');
  const clicked = calls.findIndex(([method]) => method === 'Input.dispatchMouseEvent');
  assert.ok(armed >= 0 && armed < clicked);
  assert.deepEqual(calls[armed][1], { enabled: true });
  assert.equal(result.chooserArmed, true);
  assert.equal(result.chooserMode, null);
  await controller.detachTab(7);
});

test('upload with chooser injects files into the detached input behind the chooser', async () => {
  const { controller, calls, listeners } = fixture();
  await controller.execute('claim', { tabId: 7 });
  listeners.event({ tabId: 7 }, 'Page.fileChooserOpened', { frameId: 'frame-1', mode: 'selectSingle', backendNodeId: 99 });
  const result = await controller.execute('upload', { tabId: 7, chooser: true, paths: ['/tmp/a.diag'] });
  assert.deepEqual(result, { tabId: 7, files: ['a.diag'], chooserMode: 'selectSingle', frameId: 'frame-1' });
  assert.deepEqual(calls.find(([method]) => method === 'DOM.setFileInputFiles')[1], { files: ['/tmp/a.diag'], backendNodeId: 99 });
  assert.deepEqual(calls.filter(([method]) => method === 'Page.setInterceptFileChooserDialog').at(-1)[1], { enabled: false });
  // The consumed chooser must not linger: a second upload has nothing to consume.
  await assert.rejects(controller.execute('upload', { tabId: 7, chooser: true, paths: ['/tmp/a.diag'], timeoutMs: 100 }), /FILE_CHOOSER_NOT_OPEN/);
});

test('upload with chooser injects every file of a multiple chooser', async () => {
  const { controller, calls, listeners } = fixture();
  await controller.execute('claim', { tabId: 7 });
  listeners.event({ tabId: 7 }, 'Page.fileChooserOpened', { frameId: 'frame-2', mode: 'selectMultiple', backendNodeId: 7 });
  const result = await controller.execute('upload', { tabId: 7, chooser: true, paths: ['/tmp/a.diag', '/tmp/b.diag'] });
  assert.deepEqual(result.files, ['a.diag', 'b.diag']);
  assert.equal(result.chooserMode, 'selectMultiple');
  assert.deepEqual(calls.find(([method]) => method === 'DOM.setFileInputFiles')[1].files, ['/tmp/a.diag', '/tmp/b.diag']);
});

test('upload can cancel a pending chooser without injecting files', async () => {
  const { controller, calls, listeners } = fixture();
  await controller.execute('claim', { tabId: 7 });
  listeners.event({ tabId: 7 }, 'Page.fileChooserOpened', { frameId: 'frame-3', mode: 'selectSingle', backendNodeId: 5 });
  const result = await controller.execute('upload', { tabId: 7, chooser: true, cancel: true });
  assert.deepEqual(result, { tabId: 7, canceled: true, chooserMode: 'selectSingle', frameId: 'frame-3' });
  assert.ok(!calls.some(([method]) => method === 'DOM.setFileInputFiles'));
  assert.deepEqual(calls.filter(([method]) => method === 'Page.setInterceptFileChooserDialog').at(-1)[1], { enabled: false });
});

test('upload without a pending chooser fails fast instead of hanging', async () => {
  const { controller } = fixture();
  await controller.execute('claim', { tabId: 7 });
  await assert.rejects(controller.execute('upload', { tabId: 7, chooser: true, paths: ['/tmp/a.diag'], timeoutMs: 100 }), /FILE_CHOOSER_NOT_OPEN/);
  await assert.rejects(controller.execute('upload', { tabId: 7, chooser: true, paths: ['/tmp/a.diag'], ref: 'r1' }), /UPLOAD_TARGET/);
});

test('a pending chooser nobody consumes is canceled by its timeout', async () => {
  const { controller, calls, listeners } = fixture();
  controller.chooserPendingMs = 20;
  await controller.execute('claim', { tabId: 7 });
  listeners.event({ tabId: 7 }, 'Page.fileChooserOpened', { frameId: 'frame-4', mode: 'selectSingle', backendNodeId: 3 });
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.deepEqual(calls.filter(([method]) => method === 'Page.setInterceptFileChooserDialog').at(-1)[1], { enabled: false });
  await assert.rejects(controller.execute('upload', { tabId: 7, chooser: true, paths: ['/tmp/a.diag'], timeoutMs: 100 }), /FILE_CHOOSER_NOT_OPEN/);
});

test('a chooser this session cannot address reports FILE_CHOOSER_INJECT_FAILED', async () => {
  const { controller, api, listeners } = fixture();
  await controller.execute('claim', { tabId: 7 });
  const original = api.debugger.sendCommand;
  api.debugger.sendCommand = async (target, method, params) => method === 'DOM.setFileInputFiles'
    ? Promise.reject(new Error('No node with given id found'))
    : original(target, method, params);
  listeners.event({ tabId: 7 }, 'Page.fileChooserOpened', { frameId: 'oopif-frame', mode: 'selectSingle', backendNodeId: 8 });
  await assert.rejects(controller.execute('upload', { tabId: 7, chooser: true, paths: ['/tmp/a.diag'] }), /FILE_CHOOSER_INJECT_FAILED.*oopif-frame/);
});

test('wait can pause until the network has been quiet for 500 ms', async () => {
  const { controller } = fixture();
  await controller.execute('claim', { tabId: 7 });
  const started = Date.now();
  const result = await controller.execute('wait', { tabId: 7, networkIdle: true, timeoutMs: 2000 });
  assert.equal(result.gone, false);
  assert.ok(Date.now() - started >= 450);
});

test('pdf prints the page with background and orientation options', async () => {
  const { controller, calls } = fixture({ 'Page.printToPDF': () => ({ data: 'JVBERi0xLjQK' }) });
  await controller.execute('claim', { tabId: 7 });
  const result = await controller.execute('pdf', { tabId: 7, landscape: true, paperWidth: 11 });
  assert.equal(result.data, 'JVBERi0xLjQK');
  const call = calls.find(([method]) => method === 'Page.printToPDF')[1];
  assert.equal(call.printBackground, true);
  assert.equal(call.landscape, true);
  assert.equal(call.paperWidth, 11);
  assert.equal(call.paperHeight, undefined);
});

test('drag sends a full press-move-release sequence for mouse drags', async () => {
  const plan = { a: { x: 10, y: 20 }, b: { x: 110, y: 220 }, native: false, aIn: true, bIn: true };
  const { controller, calls } = fixture({
    'Runtime.evaluate': params => params.expression.includes('aIn') ? { result: { value: plan } } : { result: { value: true } },
  });
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  await controller.execute('drag', { tabId: 7, fromRef: snapshot.elements[0].ref, toX: 110, toY: 220, steps: 3 });
  const mouse = calls.filter(([method]) => method === 'Input.dispatchMouseEvent').map(([, params]) => params.type);
  assert.deepEqual(mouse, ['mouseMoved', 'mousePressed', 'mouseMoved', 'mouseMoved', 'mouseMoved', 'mouseReleased']);
  assert.equal(calls.find(([method, params]) => method === 'Input.dispatchMouseEvent' && params.type === 'mouseReleased')[1].x, 110);
});

test('background mode makes the tab current without focusing its window and never dispatches after a failed activation', async () => {
  const { controller, calls, api } = fixture();
  controller.foregroundMode = false;
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  for (const [action, args] of [
    ['click', { ref: snapshot.elements[0].ref }],
    ['fill', { ref: snapshot.elements[1].ref, text: 'test' }],
    ['key', { key: 'Tab' }],
    ['scroll', { deltaY: 100 }],
  ]) {
    calls.length = 0;
    await controller.execute(action, { tabId: 7, ...args });
    assert.deepEqual(calls.find(([method]) => method === 'tabs.update'), ['tabs.update', { id: 7, active: true }]);
    assert.ok(calls.some(([method, params]) => method === 'Runtime.evaluate' && params.expression === 'document.visibilityState'));
    assert.ok(calls.some(([method]) => method.startsWith('Input.')));
    assert.ok(!calls.some(([method]) => method === 'Page.bringToFront' || method === 'windows.update'));
  }
  calls.length = 0;
  api.tabs.update = async () => { throw new Error('TAB_CLOSED'); };
  await assert.rejects(controller.execute('scroll', { tabId: 7, deltaY: 100 }), /TAB_CLOSED/);
  assert.ok(!calls.some(([method]) => method.startsWith('Input.')));
});
test('explicit foreground preference raises the window for trusted input', async () => {
  const { controller, calls } = fixture();
  controller.foregroundMode = true;
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  calls.length = 0;
  await controller.execute('click', { tabId: 7, ref: snapshot.elements[0].ref, mode: 'trusted' });
  assert.ok(calls.some(([method]) => method === 'Page.bringToFront'));
  assert.ok(!calls.some(([method]) => method === 'tabs.update'));
  assert.ok(calls.some(([method]) => method === 'Input.dispatchMouseEvent'));
});
test('a tab still hidden after both activation attempts fails without clicking', async () => {
  const { controller, calls } = fixture({
    'Runtime.evaluate': params => params.expression === 'document.visibilityState' ? { result: { value: 'hidden' } } : { result: { value: true } },
  });
  controller.foregroundMode = false;
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  calls.length = 0;
  await assert.rejects(controller.execute('click', { tabId: 7, ref: snapshot.elements[0].ref }), /PAGE_HIDDEN/);
  assert.ok(!calls.some(([method]) => method.startsWith('Input.')));
  assert.ok(calls.some(([method]) => method === 'Page.bringToFront'));
});
test('trusted input automatically raises Chrome when in-window activation leaves the tab hidden', async () => {
  let raised = false;
  const { controller, calls } = fixture({
    'Page.bringToFront': () => { raised = true; return {}; },
    'Runtime.evaluate': params => ({
      result: { value: params.expression === 'document.visibilityState' ? raised ? 'visible' : 'hidden' : true },
    }),
  });
  controller.foregroundMode = false;
  await controller.execute('claim', { tabId: 7 });
  const { elements } = await controller.execute('snapshot', { tabId: 7 });
  await controller.execute('click', { tabId: 7, ref: elements[0].ref, mode: 'trusted' });
  const actions = calls.map(([method]) => method).filter(method => ['tabs.update', 'Page.bringToFront', 'Input.dispatchMouseEvent'].includes(method));
  assert.deepEqual(actions, ['tabs.update', 'Page.bringToFront', 'Input.dispatchMouseEvent', 'Input.dispatchMouseEvent', 'Input.dispatchMouseEvent']);
  assert.equal(controller.attached.get(7).tabSwitches, 1);
});
test('a successful DOM click neither acquires the input lock nor reveals the tab', async () => {
  const { controller, calls } = fixture({
    'Runtime.callFunctionOn': () => ({ result: { value: { performed: true } } }),
  });
  controller.foregroundMode = false;
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  const result = await controller.execute('click', { tabId: 7, ref: snapshot.elements[0].ref }, undefined, {
    withInput() { assert.fail('A DOM click must stay off the trusted-input queue'); },
  });
  assert.equal(result.inputMode, 'dom');
  assert.ok(!calls.some(([method]) => /^(Input\.|Page\.bringToFront|tabs\.update)/.test(method)));
});
test('the default mode still clicks with the real mouse instead of an in-page click', async () => {
  const { controller, calls } = fixture();
  assert.equal(controller.foregroundMode, true, '0.25.0 must keep the 0.24.0 default');
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  await controller.execute('click', { tabId: 7, ref: snapshot.elements[0].ref });
  assert.ok(calls.some(([method]) => method === 'Input.dispatchMouseEvent'), 'the trusted path sends real mouse events');
  assert.ok(!calls.some(([method, params]) => method === 'Runtime.callFunctionOn'
    && String(params.functionDeclaration).includes('HTMLElement.prototype.click')), 'no in-page click while the foreground mode is on');
});
test('disabled/obscured element failure never sends a click', async () => {
  const { controller, api, calls } = fixture();
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  const original = api.debugger.sendCommand;
  api.debugger.sendCommand = async (target, method, params) => method === 'Runtime.callFunctionOn' ? { exceptionDetails: { exception: { description: 'ELEMENT_DISABLED' } } } : original(target, method, params);
  await assert.rejects(controller.execute('click', { tabId: 7, ref: snapshot.elements[0].ref }), /ELEMENT_DISABLED/);
  assert.ok(!calls.some(([method]) => method === 'Input.dispatchMouseEvent'));
});
test('logs are bounded and omit network query strings, headers and bodies', async () => {
  const { controller, listeners } = fixture();
  await controller.execute('claim', { tabId: 7 });
  for (let i = 0; i < 110; i++) listeners.event({ tabId: 7 }, 'Network.responseReceived', { type: 'Fetch', response: { status: 500, url: 'https://example.com/error?token=secret#private', headers: { Authorization: 'secret' } } });
  const logs = await controller.execute('logs', { tabId: 7 });
  assert.equal(logs.entries.length, 100);
  assert.equal(logs.entries[0].url, 'https://example.com/error');
  assert.ok(!JSON.stringify(logs).includes('secret'));
});
test('cancellation before execution has no side effect and reset detaches everything', async () => {
  const { controller, calls } = fixture();
  const abort = new AbortController(); abort.abort();
  await assert.rejects(controller.execute('open', { url: 'https://example.com' }, abort.signal));
  assert.equal(calls.length, 0);
  await controller.execute('claim', { tabId: 7 });
  await controller.reset();
  assert.equal(controller.attached.size, 0);
  assert.ok(calls.some(([method]) => method === 'detach'));
});
test('an attachment that completes after its timeout is detached', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { controller, api, calls } = fixture();
  let finishAttach;
  let started;
  const ready = new Promise(resolve => { started = resolve; });
  api.debugger.attach = () => { started(); return new Promise(resolve => { finishAttach = resolve; }); };
  const claim = controller.execute('claim', { tabId: 7 });
  const rejected = assert.rejects(claim, /CHROME_TIMEOUT: attach/);
  await ready;
  t.mock.timers.tick(7001);
  await rejected;
  finishAttach();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(controller.attached.size, 0);
  assert.ok(calls.some(([method]) => method === 'detach'));
});


test('an abandoned native attach cannot race a later claim', async () => {
  const { controller, api } = fixture();
  let finishAttach;
  let markStarted;
  const started = new Promise(resolve => { markStarted = resolve; });
  let attempts = 0;
  api.debugger.attach = () => {
    attempts++;
    if (attempts > 1) return Promise.resolve();
    markStarted();
    return new Promise(resolve => { finishAttach = resolve; });
  };
  const cancellation = new AbortController();
  const old = controller.execute('claim', { tabId: 7 }, cancellation.signal);
  await started;
  cancellation.abort();
  await assert.rejects(old, /COMMAND_CANCELED/);
  try {
    await assert.rejects(controller.execute('claim', { tabId: 7 }, AbortSignal.timeout(20)), /COMMAND_CANCELED/);
    assert.equal(attempts, 1);
  } finally { finishAttach(); }
  await controller.execute('claim', { tabId: 7 });
  assert.equal(attempts, 2);
});

test('activate brings the tab forward and focuses its window', async () => {
  const { controller, calls } = fixture();
  await controller.execute('claim', { tabId: 7 });
  const result = await controller.execute('activate', { tabId: 7 });
  assert.deepEqual(result, { tabId: 7, active: true, windowId: 1, windowFocused: true });
  assert.deepEqual(calls.find(([method]) => method === 'tabs.update'), ['tabs.update', { id: 7, active: true }]);
  assert.deepEqual(calls.find(([method]) => method === 'windows.update'), ['windows.update', { id: 1, focused: true }]);
});

test('scroll_to aligns a ref or selector and reports the final position', async () => {
  const { controller, calls } = fixture();
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  const byRef = await controller.execute('scroll_to', { tabId: 7, ref: snapshot.elements[0].ref, block: 'end' });
  assert.equal(byRef.top, 120);
  assert.equal(byRef.pageHeight, 3000);
  const scrollCall = calls.find(([method, params]) => method === 'Runtime.callFunctionOn' && params.functionDeclaration.includes('scrollIntoView'));
  assert.equal(scrollCall[1].arguments[0].value, 'end');
  await assert.rejects(controller.execute('scroll_to', { tabId: 7 }), /SCROLL_TARGET/);
  await assert.rejects(controller.execute('scroll_to', { tabId: 7, ref: 'r', selector: 'main' }), /SCROLL_TARGET/);
});

test('scroll_to accepts a selector without needing a snapshot ref', async () => {
  const { controller, calls } = fixture({
    'Runtime.evaluate': () => ({ result: { value: { x: 0, y: 400, top: 500, left: 0, width: 20, height: 10, pageHeight: 2000 } } }),
  });
  await controller.execute('claim', { tabId: 7 });
  const result = await controller.execute('scroll_to', { tabId: 7, selector: '#target', block: 'start' });
  assert.equal(result.y, 400);
  const expression = calls.find(([method, params]) => method === 'Runtime.evaluate' && params.expression.includes('scrollIntoView'))[1].expression;
  assert.match(expression, /"start"|'start'/);
  assert.match(expression, /#target/);
  assert.match(expression, /queryDeep\(document, "#target"\)/);
});

test('history goes back and forward by entry id and waits for the load event', async () => {
  const history = { currentIndex: 1, entries: [{ id: 10 }, { id: 11 }, { id: 12 }] };
  const { controller, calls, listeners } = fixture({ 'Page.getNavigationHistory': () => history });
  await controller.execute('claim', { tabId: 7 });
  const back = controller.execute('history', { tabId: 7, action: 'back' });
  await new Promise(resolve => setTimeout(resolve, 20));
  listeners.event({ tabId: 7 }, 'Page.loadEventFired', {});
  assert.equal((await back).loaded, true);
  assert.equal(calls.find(([method]) => method === 'Page.navigateToHistoryEntry')[1].entryId, 10);

  history.currentIndex = 0;
  await assert.rejects(controller.execute('history', { tabId: 7, action: 'back' }), /NO_BACK_HISTORY/);
  history.currentIndex = 2;
  await assert.rejects(controller.execute('history', { tabId: 7, action: 'forward' }), /NO_FORWARD_HISTORY/);
});

test('reload waits for load and reports the refreshed tab', async () => {
  const { controller, calls, listeners } = fixture();
  await controller.execute('claim', { tabId: 7 });
  const reload = controller.execute('history', { tabId: 7, action: 'reload' });
  await new Promise(resolve => setTimeout(resolve, 20));
  listeners.event({ tabId: 7 }, 'Page.loadEventFired', {});
  const result = await reload;
  assert.equal(result.action, 'reload');
  assert.equal(result.loaded, true);
  assert.ok(calls.some(([method]) => method === 'Page.reload'));
});

test('screenshot captures the full page or one element with a page clip', async () => {
  const { controller, calls } = fixture({
    'Runtime.evaluate': params => {
      if (params.expression.includes('#shot')) return { result: { value: { x: 5, y: 6, width: 50, height: 60 } } };
      return { result: { value: true } };
    },
    'Page.getLayoutMetrics': () => ({ cssContentSize: { width: 1200, height: 3000 }, cssLayoutViewport: { clientWidth: 1200, clientHeight: 800 } }),
    'Page.captureScreenshot': () => ({ data: 'png' }),
  });
  await controller.execute('claim', { tabId: 7 });
  await controller.execute('screenshot', { tabId: 7, fullPage: true });
  let shot = calls.filter(([method]) => method === 'Page.captureScreenshot').at(-1)[1];
  assert.deepEqual(shot.clip, { x: 0, y: 0, width: 1200, height: 3000, scale: 1 });
  assert.equal(shot.captureBeyondViewport, true);

  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  await controller.execute('screenshot', { tabId: 7, ref: snapshot.elements[0].ref });
  shot = calls.filter(([method]) => method === 'Page.captureScreenshot').at(-1)[1];
  assert.deepEqual(shot.clip, { x: 10, y: 20, width: 100, height: 50, scale: 1 });

  await assert.rejects(controller.execute('screenshot', { tabId: 7, fullPage: true, ref: 'r' }), /SCREENSHOT_TARGET/);

  await controller.execute('screenshot', { tabId: 7, selector: '#shot' });
  const selectorCall = calls.find(([method, params]) => method === 'Runtime.evaluate' && params.expression.includes('"#shot"'));
  assert.match(selectorCall[1].expression, /queryDeep\(document, "#shot"\)/);
});

test('screenshot downscales with maxWidth and passes jpeg options through', async () => {
  const { controller, calls } = fixture({
    'Page.getLayoutMetrics': () => ({ cssContentSize: { width: 1200, height: 3000 }, cssLayoutViewport: { clientWidth: 1200, clientHeight: 800 } }),
    'Page.captureScreenshot': params => ({ data: 'png', format: params.format }),
  });
  await controller.execute('claim', { tabId: 7 });
  const full = await controller.execute('screenshot', { tabId: 7, fullPage: true, maxWidth: 600, format: 'jpeg', quality: 80 });
  let shot = calls.filter(([method]) => method === 'Page.captureScreenshot').at(-1)[1];
  assert.deepEqual(shot.clip, { x: 0, y: 0, width: 1200, height: 3000, scale: 0.5 });
  assert.equal(shot.format, 'jpeg');
  assert.equal(shot.quality, 80);
  assert.equal(full.scale, 0.5);
  assert.equal(full.format, 'jpeg');

  await controller.execute('screenshot', { tabId: 7 });
  shot = calls.filter(([method]) => method === 'Page.captureScreenshot').at(-1)[1];
  assert.equal(shot.clip, undefined, 'a plain PNG viewport still captures beyond no clip');

  const viewport = await controller.execute('screenshot', { tabId: 7, format: 'jpeg' });
  shot = calls.filter(([method]) => method === 'Page.captureScreenshot').at(-1)[1];
  assert.deepEqual(shot.clip, { x: 0, y: 0, width: 1200, height: 800, scale: 1 });
  assert.equal(shot.format, 'jpeg');
  assert.equal(viewport.format, 'jpeg');
});

test('preview budgets physical pixels, validates target modes and discards navigation during capture', async () => {
  let navigate = false;
  const { controller, calls, listeners } = fixture({
    'Runtime.evaluate': params => params.uniqueContextId ? { result: { value: { x: 10, y: 201, width: 1200, height: 800, dpr: 2, partial: false } } } : { result: { value: true } },
    'Page.captureScreenshot': ({ clip }) => {
      if (navigate) listeners.event({ tabId: 7 }, 'Page.navigatedWithinDocument', { frameId: 'main' });
      assert.ok(clip.scale <= 0.25);
      assert.equal(clip.y, 201);
      return { data: 'png' };
    },
  });
  await controller.execute('claim', { tabId: 7 });
  const state = controller.attached.get(7);
  Object.assign(state, { mainFrameId: 'main', domWorld: { id: 42, uniqueId: 'preview' }, domContext: 42 });
  const shoot = opts => controller.execute('screenshot', { tabId: 7, preview: true, maxWidth: 600, ...opts });
  for (const opts of [{ quality: 80 }, { fullPage: true }, { format: 'jpeg' }, { ref: 'x', selector: '#x' }]) {
    await assert.rejects(shoot(opts), /SCREENSHOT_TARGET/);
  }
  assert.equal(calls.filter(([method]) => method === 'Page.captureScreenshot').length, 0);
  const result = await shoot();
  assert.deepEqual(result.pageRect, { x: 10, y: 201, width: 1200, height: 800 });
  navigate = true;
  await assert.rejects(shoot(), /PAGE_CHANGED/);
  assert.equal(calls.filter(([method]) => method === 'Page.captureScreenshot').length, 2);
});

test('explicit same-page click skips tab observation; unsafe batches fail before input', async () => {
  const { controller, api, calls } = fixture();
  await controller.execute('claim', { tabId: 7 });
  const { elements } = await controller.execute('snapshot', { tabId: 7 });
  const args = { ref: elements[0].ref, waitForNewTab: false };
  const click = { action: 'click', args };
  const before = calls.length;
  for (const plan of [true, false]) {
    await assert.rejects(controller.execute('batch', { tabId: 7, plan, steps: [click, click] }), /only plan assertions/);
  }
  assert.equal(calls.length, before);
  api.tabs.onCreated = { addListener() { assert.fail('unexpected listener'); } };
  for (const mode of ['auto', 'trusted']) {
    const result = await controller.execute('click', { tabId: 7, ...args, mode });
    assert.equal(result.completed, true);
    assert.equal(result.openedTabId, undefined);
  }
});

test('only a matching new tab ends the observation window early', async t => {
  const { controller, api } = fixture();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let listener;
  api.tabs.onCreated = {
    addListener(fn) { listener = fn; },
    removeListener(fn) { assert.equal(fn, listener); listener = undefined; },
  };
  const pending = controller.watchOpenedTab(7, async () => 'sent');
  await Promise.resolve();
  listener({ openerTabId: 8, id: 50 });
  await Promise.resolve();
  assert.ok(listener);
  listener({ openerTabId: 7, id: 51 });
  await Promise.resolve();
  assert.equal(listener, undefined);
  assert.deepEqual(await pending, { result: 'sent', openedTabId: 51 });
  const quiet = controller.watchOpenedTab(7, async () => 'sent');
  await Promise.resolve();
  t.mock.timers.tick(199);
  await Promise.resolve();
  assert.ok(listener);
  t.mock.timers.tick(1);
  assert.deepEqual(await quiet, { result: 'sent', openedTabId: undefined });
  assert.equal(listener, undefined);
});

test('a click reports the tab it opened and stops listening afterwards', async () => {
  const { controller, api } = fixture();
  let created;
  api.tabs.onCreated = {
    addListener(fn) { created = fn; },
    removeListener(fn) { if (created === fn) created = undefined; },
  };
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  const click = controller.execute('click', { tabId: 7, ref: snapshot.elements[0].ref });
  setTimeout(() => created?.({ id: 99, openerTabId: 7 }), 30);
  const result = await click;
  assert.equal(result.openedTabId, 99);
  assert.equal(created, undefined, 'the listener is removed after the click');
});

test('click hit-testing accepts the shadow host that renders the target', async () => {
  const { controller, calls } = fixture();
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  await controller.execute('click', { tabId: 7, ref: snapshot.elements[0].ref });
  const locate = calls.find(([method, params]) => method === 'Runtime.callFunctionOn' && params.functionDeclaration.includes('ELEMENT_OBSCURED_OR_IN_FRAME'));
  assert.match(locate[1].functionDeclaration, /getRootNode/);
});

test('snapshot skips static text nodes that cannot be scrolled or clicked', async () => {
  const { controller } = fixture();
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  assert.deepEqual(snapshot.elements.map(e => e.name), ['Go', 'Password']);
  assert.ok(snapshot.elements.every(e => e.ref));
});

test('click returns once a page dialog opens, even if the mouse command is still blocked', async () => {
  const { controller, api, listeners } = fixture();
  await controller.execute('claim', { tabId: 7 });
  const original = api.debugger.sendCommand;
  api.debugger.sendCommand = async (target, method, params) => {
    if (method === 'Input.dispatchMouseEvent' && params.type === 'mouseReleased') {
      setTimeout(() => listeners.event({ tabId: 7 }, 'Page.javascriptDialogOpening', { type: 'alert', message: 'blocked' }), 20);
      return new Promise(() => {}); // A real renderer blocks until the dialog is handled.
    }
    return original(target, method, params);
  };
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  const result = await controller.execute('click', { tabId: 7, ref: snapshot.elements[0].ref });
  assert.equal(result.completed, true);
  assert.equal(result.dialog.type, 'alert');
  const during = await controller.execute('snapshot', { tabId: 7 });
  assert.equal(during.dialog.message, 'blocked');
  assert.deepEqual(during.elements, []);
  await controller.execute('dialog', { tabId: 7, accept: true });
});

test('networkIdle waits for in-flight requests instead of relying on a quiet gap', async () => {
  const { controller, listeners } = fixture();
  await controller.execute('claim', { tabId: 7 });
  listeners.event({ tabId: 7 }, 'Network.requestWillBeSent', { requestId: 'r1', request: { url: 'https://example.com/slow' } });
  await assert.rejects(controller.execute('wait', { tabId: 7, networkIdle: true, timeoutMs: 700 }), /WAIT_TIMEOUT: 700ms \(inFlight=1/);
  listeners.event({ tabId: 7 }, 'Network.loadingFinished', { requestId: 'r1' });
  const quiet = await controller.execute('wait', { tabId: 7, networkIdle: true, timeoutMs: 2000 });
  assert.equal(quiet.gone, false);
  assert.ok(quiet.waitedMs >= 450);
});

test('snapshot text and markdown modes return page content and keep refs valid', async () => {
  const view = { 'Runtime.evaluate': params => {
    if (params.expression.startsWith('(() =>')) return { result: { value: 'Hello\nWorld' } };
    if (params.expression.startsWith('(function')) return { result: { value: { value: '# Title\n\nBody [link](https://example.com/a)', truncated: false } } };
    return { result: { value: true } };
  } };
  const { controller, calls } = fixture(view);
  await controller.execute('claim', { tabId: 7 });
  const ax = await controller.execute('snapshot', { tabId: 7 });
  const text = await controller.execute('snapshot', { tabId: 7, format: 'text' });
  assert.equal(text.format, 'text');
  assert.equal(text.content, 'Hello\nWorld');
  assert.equal(text.elements, undefined);
  const markdown = await controller.execute('snapshot', { tabId: 7, format: 'markdown' });
  assert.match(markdown.content, /^# Title/);
  assert.ok(calls.some(([method, params]) => method === 'Runtime.evaluate' && params.expression.startsWith('(function')));
  // A text snapshot does not clear refs: the old ref still clicks.
  await controller.execute('click', { tabId: 7, ref: ax.elements[0].ref });
  assert.ok(calls.some(([method]) => method === 'Input.dispatchMouseEvent'));
  await assert.rejects(controller.execute('snapshot', { tabId: 7, format: 'html' }), /INVALID_ARGUMENT/);
});

test('snapshot rejects unreadable text and a stale result after a frame change', async () => {
  const { controller, listeners } = fixture({ 'Runtime.evaluate': ({ expression }) => {
    if (expression.includes('cloudflare-challenge')) return { result: { value: null } };
    if (expression.includes('walk(document, 0)')) {
      listeners.event({ tabId: 7 }, 'Page.frameDetached', { frameId: 'child' });
      return { result: { value: 'previous document' } };
    }
    return { result: { value: true } };
  } });
  await controller.execute('claim', { tabId: 7 });
  await assert.rejects(controller.execute('snapshot', { tabId: 7, format: 'markdown' }), /SNAPSHOT_MARKDOWN_FAILED/);
  await assert.rejects(controller.execute('snapshot', { tabId: 7, format: 'text' }), /PAGE_CHANGED/);
});

test('snapshot text and Markdown mask a protected value crossing the cut without sending it to page code', async () => {
  const secret = 'synthetic-private';
  const text = 'x'.repeat(99996) + secret + 'tail';
  const document = { body: { nodeType: 3, innerText: text, nodeValue: text }, querySelectorAll: () => [] };
  const { controller } = fixture({ 'Runtime.evaluate': ({ expression }) => {
    if (expression.includes('cloudflare-challenge')) return { result: { value: null } };
    assert.ok(!expression.includes(secret));
    return { result: { value: new Function('document', `return ${expression}`)(document) } };
  } });
  await controller.execute('claim', { tabId: 7 });
  controller.rememberSecret(7, secret);
  for (const format of ['text', 'markdown']) {
    const result = await controller.execute('snapshot', { tabId: 7, format });
    assert.equal(result.content.length, 99996);
    assert.equal(result.content.endsWith('xxxx'), true);
    assert.equal(result.truncated, true);
  }
});

test('failed page checks never prove absence for wait or assert', async () => {
  const { controller } = fixture({ 'Runtime.evaluate': ({ expression }) => {
    if (expression.includes('cloudflare-challenge')) return { result: { value: null } };
    const document = { querySelector() { throw new DOMException('invalid selector', 'SyntaxError'); } };
    try { return { result: { value: new Function('document', `return ${expression}`)(document) } }; }
    catch (error) { return { exceptionDetails: { text: error.message } }; }
  } });
  await controller.execute('claim', { tabId: 7 });
  for (const action of ['wait', 'assert']) {
    await assert.rejects(controller.execute(action, { tabId: 7, selector: '[', gone: true }), /WAIT_SELECTOR_ERROR/);
    await assert.rejects(controller.execute(action, { tabId: 7, predicate: 'missingCheck()', gone: true }), /WAIT_PREDICATE_ERROR/);
  }
});

test('an assertion cannot pair an old DOM hit with the new tab URL', async () => {
  const { controller, api, listeners } = fixture();
  await controller.execute('claim', { tabId: 7 });
  let lookups = 0;
  api.tabs.get = async () => {
    if (++lookups === 2) listeners.event({ tabId: 7 }, 'Page.navigatedWithinDocument', { frameId: 'main' });
    return { url: lookups === 1 ? 'https://example.com/before' : 'https://example.com/after' };
  };
  await assert.rejects(controller.execute('assert', { tabId: 7, selector: '#ready' }), /PAGE_CHANGED/);
});

test('a wait rechecks the current document after a navigation during evaluation', async () => {
  let checks = 0;
  const { controller, listeners } = fixture({ 'Runtime.evaluate': () => {
    if (++checks === 1) listeners.event({ tabId: 7 }, 'DOM.documentUpdated', {});
    return { result: { value: true } };
  } });
  await controller.execute('claim', { tabId: 7 });
  await controller.execute('wait', { tabId: 7, text: 'ready', timeoutMs: 1000 });
  assert.equal(checks, 2);
});

test('find searches the whole tree by name and role and returns usable refs', async () => {
  const nodes = [
    { role: { value: 'link' }, name: { value: 'Docs home' }, backendDOMNodeId: 51 },
    { role: { value: 'link' }, name: { value: 'Pricing' }, backendDOMNodeId: 52 },
    { role: { value: 'textbox' }, name: { value: 'Email' }, backendDOMNodeId: 53 },
    { role: { value: 'StaticText' }, name: { value: 'Docs body' }, backendDOMNodeId: 54 },
  ];
  const { controller, calls } = fixture({ 'Accessibility.getFullAXTree': () => ({ nodes }) });
  await controller.execute('claim', { tabId: 7 });
  const byName = await controller.execute('find', { tabId: 7, name: 'docs' });
  assert.equal(byName.matched, 1);
  assert.deepEqual(byName.elements.map(e => [e.role, e.name]), [['link', 'Docs home']]);
  await controller.execute('click', { tabId: 7, ref: byName.elements[0].ref });
  assert.ok(calls.some(([method]) => method === 'Input.dispatchMouseEvent'));
  const byRole = await controller.execute('find', { tabId: 7, role: 'textbox' });
  assert.deepEqual(byRole.elements.map(e => e.name), ['Email']);
  const capped = await controller.execute('find', { tabId: 7, role: 'link', maxResults: 1 });
  assert.deepEqual([capped.matched, capped.elements.length, capped.truncated], [2, 1, true]);
  await assert.rejects(controller.execute('find', { tabId: 7 }), /FIND_QUERY/);
});

test('logs return only entries newer than the cursor', async () => {
  const { controller, listeners } = fixture();
  await controller.execute('claim', { tabId: 7 });
  const consoleEvent = text => listeners.event({ tabId: 7 }, 'Runtime.consoleAPICalled', { type: 'log', args: [{ value: text }] });
  consoleEvent('one');
  consoleEvent('two');
  const first = await controller.execute('logs', { tabId: 7 });
  assert.deepEqual(first.entries.map(e => e.text), ['one', 'two']);
  assert.equal(first.nextSeq, 2);
  consoleEvent('three');
  const next = await controller.execute('logs', { tabId: 7, after: first.nextSeq });
  assert.deepEqual(next.entries.map(e => e.text), ['three']);
  assert.equal(next.nextSeq, 3);
  assert.equal(next.dropped, 0);
  const none = await controller.execute('logs', { tabId: 7, after: next.nextSeq });
  assert.deepEqual(none.entries, []);
});

test('network lists requests and returns a text response body', async () => {
  const { controller, listeners, calls } = fixture({ 'Network.getResponseBody': () => ({ body: '{"ok":true}', base64Encoded: false }) });
  await controller.execute('claim', { tabId: 7 });
  listeners.event({ tabId: 7 }, 'Network.requestWillBeSent', { requestId: 'r1', type: 'XHR', request: { method: 'GET', url: 'https://example.com/api?token=secret' } });
  listeners.event({ tabId: 7 }, 'Network.responseReceived', { requestId: 'r1', type: 'XHR', response: { status: 200, mimeType: 'application/json', url: 'https://example.com/api?token=secret' } });
  listeners.event({ tabId: 7 }, 'Network.requestWillBeSent', { requestId: 'r2', type: 'Fetch', request: { method: 'POST', url: 'https://example.com/fail' } });
  listeners.event({ tabId: 7 }, 'Network.loadingFailed', { requestId: 'r2', errorText: 'net::ERR_FAILED' });
  const list = await controller.execute('network', { tabId: 7 });
  assert.deepEqual(list.requests.map(r => [r.requestId, r.url, r.status]), [['r1', 'https://example.com/api', 200], ['r2', 'https://example.com/fail', null]]);
  assert.equal(list.requests[1].failed, true);
  assert.ok(!JSON.stringify(list).includes('secret'));
  const failed = await controller.execute('network', { tabId: 7, failedOnly: true });
  assert.deepEqual(failed.requests.map(r => r.requestId), ['r2']);
  const body = await controller.execute('network', { tabId: 7, requestId: 'r1' });
  assert.equal(body.text, '{"ok":true}');
  assert.equal(body.mimeType, 'application/json');
  const call = calls.find(([method]) => method === 'Network.getResponseBody');
  assert.deepEqual(call[1], { requestId: 'r1' });
  await assert.rejects(controller.execute('network', { tabId: 7, requestId: 'gone' }), /REQUEST_NOT_FOUND/);
});

test('network bodies that Chrome cannot read fail with a clear error', async () => {
  const { controller, listeners } = fixture({ 'Network.getResponseBody': () => { throw new Error('No resource with given identifier'); } });
  await controller.execute('claim', { tabId: 7 });
  listeners.event({ tabId: 7 }, 'Network.requestWillBeSent', { requestId: 'r1', request: { method: 'GET', url: 'https://example.com/api' } });
  await assert.rejects(controller.execute('network', { tabId: 7, requestId: 'r1' }), /NETWORK_BODY_UNAVAILABLE/);
});

test('wait accepts a page predicate and reports a broken expression', async () => {
  const { controller } = fixture({ 'Runtime.evaluate': params => {
    if (params.expression === 'Boolean(bad())') return { exceptionDetails: { text: 'ReferenceError', exception: { description: 'ReferenceError: bad is not defined' } } };
    return { result: { value: true } };
  } });
  await controller.execute('claim', { tabId: 7 });
  const result = await controller.execute('wait', { tabId: 7, predicate: 'document.readyState === "complete"' });
  assert.equal(result.gone, false);
  await assert.rejects(controller.execute('wait', { tabId: 7, predicate: 'bad()' }), /WAIT_PREDICATE_ERROR/);
  await assert.rejects(controller.execute('wait', { tabId: 7 }), /WAIT_CONDITION/);
});

test('fill types into contenteditable elements', async () => {
  const { controller, calls } = fixture({ 'Runtime.callFunctionOn': params => {
    if (params.functionDeclaration.includes('getBoundingClientRect')) return { result: { value: { x: 5, y: 6, tag: 'DIV', readOnly: false, editable: true } } };
    if (params.functionDeclaration.includes('JSON.stringify({ value:')) {
      const typed = calls.some(([method]) => method === 'Input.insertText');
      return { result: { value: JSON.stringify({ value: typed ? 'rich text' : '', type: '' }) } };
    }
    return { result: { value: true } };
  } });
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  await controller.execute('fill', { tabId: 7, ref: snapshot.elements[0].ref, text: 'rich text' });
  assert.ok(calls.some(([method, params]) => method === 'Input.insertText' && params.text === 'rich text'));
  const select = calls.find(([method, params]) => method === 'Runtime.callFunctionOn' && params.functionDeclaration.includes('selectNodeContents'));
  assert.ok(select, 'contenteditable selection uses a Range');
});

test('fill reports INPUT_SYNTHETIC_REJECTED without replaying a dropped keystroke', async () => {
  const { controller, calls } = fixture({ 'Runtime.callFunctionOn': params => {
    if (params.functionDeclaration.includes('getBoundingClientRect')) return { result: { value: { x: 5, y: 6, tag: 'DIV', readOnly: false, editable: true } } };
    // The editor re-renders from its own model, so the text never sticks.
    if (params.functionDeclaration.includes('JSON.stringify({ value:')) return { result: { value: JSON.stringify({ value: '', type: '' }) } };
    return { result: { value: true } };
  } });
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  await assert.rejects(controller.execute('fill', { tabId: 7, ref: snapshot.elements[0].ref, text: 'hello' }), /INPUT_SYNTHETIC_REJECTED/);
  assert.equal(calls.filter(([method]) => method === 'Input.insertText').length, 1);
  assert.ok(!calls.some(([method, params]) => method === 'Runtime.callFunctionOn' && params.functionDeclaration.includes('execCommand')));
});

test('truncation stops a batch before Enter, and an ignored Backspace is not a successful clear', async () => {
  const { controller, calls } = fixture({ 'Runtime.callFunctionOn': ({ functionDeclaration: fn }) => {
    if (fn.includes('getBoundingClientRect')) return { result: { value: { tag: 'INPUT', type: 'text' } } };
    if (fn.includes('JSON.stringify({ value:')) return { result: { value: JSON.stringify({ value: calls.some(([m]) => m === 'Input.insertText') ? 'abc' : 'old', type: 'text' }) } };
    return { result: { value: true } };
  } });
  await controller.execute('claim', { tabId: 7 });
  const ref = (await controller.execute('snapshot', { tabId: 7 })).elements[1].ref;
  const steps = [{ action: 'fill', args: { ref, text: 'abcdef' } }, { action: 'key', args: { key: 'Enter' } }];
  const verify = e => e.failure.code === 'INPUT_SYNTHETIC_REJECTED' && e.failure.actionSent === true && e.failure.retry === 'inspect';
  await assert.rejects(controller.execute('batch', { tabId: 7, steps }), verify);
  await assert.rejects(controller.execute('fill', { tabId: 7, ref, text: '' }), verify);
  assert.deepEqual(calls.filter(([m]) => m === 'Input.dispatchKeyEvent').map(([, p]) => p.key), ['Backspace', 'Backspace']);
  assert.equal(calls.filter(([m]) => m === 'Input.insertText').length, 1);
});

test('fill transport loss is unknown and never retried', async () => {
  const { controller, calls } = fixture({ 'Input.insertText': () => { throw new Error('lost input reply'); } });
  await controller.execute('claim', { tabId: 7 });
  const ref = (await controller.execute('snapshot', { tabId: 7 })).elements[1].ref;
  await assert.rejects(controller.execute('fill', { tabId: 7, ref, text: 'sample' }), e => e.failure.actionSent === null && e.failure.retry === 'inspect');
  assert.equal(calls.filter(([m]) => m === 'Input.insertText').length, 1);
});

test('fill fails when a field that already held text drops the keystroke', async () => {
  const { controller } = fixture({ 'Runtime.callFunctionOn': params => {
    if (params.functionDeclaration.includes('getBoundingClientRect')) return { result: { value: { x: 5, y: 6, tag: 'INPUT', type: 'text', readOnly: false, editable: false } } };
    // The value never changes, so a "non-empty therefore typed" check would pass.
    if (params.functionDeclaration.includes('JSON.stringify({ value:')) return { result: { value: JSON.stringify({ value: 'already here', type: 'text' }) } };
    return { result: { value: true } };
  } });
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  await assert.rejects(controller.execute('fill', { tabId: 7, ref: snapshot.elements[0].ref, text: 'new text' }), /INPUT_SYNTHETIC_REJECTED/);
});

test('fill accepts whitespace-only text when the browser inserted it', async () => {
  const { controller, calls } = fixture({ 'Runtime.callFunctionOn': params => {
    if (params.functionDeclaration.includes('getBoundingClientRect')) return { result: { value: { x: 5, y: 6, tag: 'INPUT', type: 'text', readOnly: false, editable: false } } };
    if (params.functionDeclaration.includes('JSON.stringify({ value:')) {
      const typed = calls.some(([method]) => method === 'Input.insertText');
      return { result: { value: JSON.stringify({ value: typed ? '   ' : '', type: 'text' }) } };
    }
    return { result: { value: true } };
  } });
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  await controller.execute('fill', { tabId: 7, ref: snapshot.elements[0].ref, text: '   ' });
  assert.ok(calls.some(([method, params]) => method === 'Input.insertText' && params.text === '   '));
});

test('a date input is filled through the native setter instead of typing', async () => {
  const { controller, calls } = fixture({ 'Runtime.callFunctionOn': params => {
    if (params.functionDeclaration.includes('getBoundingClientRect')) return { result: { value: { x: 5, y: 6, tag: 'INPUT', type: 'date', readOnly: false, editable: false } } };
    if (params.functionDeclaration.includes('JSON.stringify({ value:')) return { result: { value: JSON.stringify({ value: '2000-01-01', type: 'date' }) } };
    if (params.functionDeclaration.includes('descriptor.set.call')) return { result: { value: '2026-12-03' } };
    return { result: { value: true } };
  } });
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  await controller.execute('fill', { tabId: 7, ref: snapshot.elements[0].ref, text: '2026-12-03' });
  assert.ok(!calls.some(([method]) => method === 'Input.insertText'), 'a date input cannot take typing');
  assert.ok(calls.some(([method, params]) => method === 'Runtime.callFunctionOn' && params.functionDeclaration.includes('descriptor.set.call') && params.functionDeclaration.includes('2026-12-03')));
});

test('a date input that rejects the value says so instead of pretending to type', async () => {
  const { controller } = fixture({ 'Runtime.callFunctionOn': params => {
    if (params.functionDeclaration.includes('getBoundingClientRect')) return { result: { value: { x: 5, y: 6, tag: 'INPUT', type: 'date', readOnly: false, editable: false } } };
    if (params.functionDeclaration.includes('JSON.stringify({ value:')) return { result: { value: JSON.stringify({ value: '', type: 'date' }) } };
    if (params.functionDeclaration.includes('descriptor.set.call')) return { result: { value: '' } };
    return { result: { value: true } };
  } });
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  await assert.rejects(controller.execute('fill', { tabId: 7, ref: snapshot.elements[0].ref, text: '03/12/2026' }), /INPUT_VALUE_REJECTED/);
});

test('downloads lists recent items and can wait for one to settle', async () => {
  const item = { id: 3, filename: '/Users/me/Downloads/a.pdf', url: 'https://example.com/a.pdf?token=secret', state: 'complete', bytesReceived: 10, totalBytes: 10, exists: true, startTime: Date.now() };
  let callsToSearch = 0;
  const { controller, calls } = fixture({ 'downloads.search': () => { callsToSearch++; return callsToSearch < 2 ? [] : [item]; } });
  const listed = await controller.execute('downloads', {});
  assert.deepEqual(listed.downloads, []);
  const waited = await controller.execute('downloads', { wait: true, timeoutMs: 2000 });
  assert.equal(waited.timedOut, false);
  assert.deepEqual(waited.downloads.map(d => [d.id, d.url, d.state, d.exists]), [[3, 'https://example.com/a.pdf', 'complete', true]]);
  assert.ok(!JSON.stringify(waited).includes('secret'));
  assert.equal(calls.filter(([method]) => method === 'downloads.search').length >= 2, true);
});

test('downloads reports a missing API instead of hanging', async () => {
  const { controller, api } = fixture();
  delete api.downloads;
  await assert.rejects(controller.execute('downloads', {}), /DOWNLOADS_UNSUPPORTED/);
});

test('a redirect updates one network entry instead of duplicating it', async () => {
  const { controller, listeners } = fixture();
  await controller.execute('claim', { tabId: 7 });
  listeners.event({ tabId: 7 }, 'Network.requestWillBeSent', { requestId: 'r1', request: { method: 'GET', url: 'https://example.com/start' } });
  listeners.event({ tabId: 7 }, 'Network.requestWillBeSent', { requestId: 'r1', request: { method: 'GET', url: 'https://example.com/end' } });
  const list = await controller.execute('network', { tabId: 7 });
  assert.deepEqual(list.requests.map(r => [r.requestId, r.url]), [['r1', 'https://example.com/end']]);
});

test('evaluate awaits a promise result instead of returning an empty object', async () => {
  const { controller, calls } = fixture({ 'Runtime.evaluate': () => ({ result: { value: 42, type: 'number' } }) });
  await controller.execute('claim', { tabId: 7 });
  const result = await controller.execute('evaluate', { tabId: 7, expression: '(async () => 42)()' });
  assert.deepEqual(result, { value: 42, type: 'number' });
  const [, params] = calls.find(([method]) => method === 'Runtime.evaluate');
  assert.equal(params.awaitPromise, true);
  assert.equal(params.returnByValue, true);
});

test('cdp refuses methods that would break the session and passes the rest through', async () => {
  const { controller, calls } = fixture();
  await controller.execute('claim', { tabId: 7 });
  const blocked = [
    'Target.closeTarget', 'Browser.close', 'Debugger.enable', 'Network.disable', 'Emulation.setDeviceMetricsOverride', 'Fetch.enable',
    'Network.setCookies', 'Network.clearBrowserCookies', 'Page.crash', 'Page.addScriptToEvaluateOnNewDocument', 'Storage.clearDataForOrigin',
    'DOM.setAttributeValue', 'DOM.setOuterHTML', 'DOM.removeNode', 'DOM.setFileInputFiles', 'CSS.setStyleTexts', 'Page.setDocumentContent', 'Network.setExtraHTTPHeaders',
  ];
  for (const method of blocked) await assert.rejects(controller.execute('cdp', { tabId: 7, method }), /CDP_METHOD_BLOCKED/, method);
  assert.equal(calls.filter(([method]) => method === 'Browser.close').length, 0);
  const result = await controller.execute('cdp', { tabId: 7, method: 'DOM.getBoxModel', params: { backendNodeId: 42 } });
  assert.deepEqual(result, { tabId: 7, method: 'DOM.getBoxModel', result: {} });
  assert.deepEqual(calls.find(([method]) => method === 'DOM.getBoxModel'), ['DOM.getBoxModel', { backendNodeId: 42 }]);
});

test('cdp truncates a result that would exceed the bridge message limit', async () => {
  const { controller } = fixture({ 'DOM.getDocument': () => ({ root: { nodeValue: 'x'.repeat(200000) } }) });
  await controller.execute('claim', { tabId: 7 });
  const result = await controller.execute('cdp', { tabId: 7, method: 'DOM.getDocument' });
  assert.equal(result.truncated, true);
  assert.equal(typeof result.result, 'string');
  assert.ok(result.result.length <= 100000);
});

test('a failed attach names the tab and keeps the Chrome reason', async () => {
  const { controller, api } = fixture();
  api.debugger.attach = async () => { throw new Error('Cannot access a chrome-extension:// URL of different extension'); };
  await assert.rejects(
    controller.execute('claim', { tabId: 7 }),
    /ATTACH_FAILED at attach: tab 7 \(https:\/\/example\.com\) Cannot access a chrome-extension:\/\/ URL of different extension; Chrome blocked debugging because the tab exposes another extension's URL/,
  );
  assert.equal(controller.attached.has(7), false);
});

test('attach failures without the extension wording keep the message plain', async () => {
  const { controller, api } = fixture();
  api.debugger.attach = async () => { throw new Error('Another debugger is already attached to the tab with id: 7'); };
  await assert.rejects(
    controller.execute('claim', { tabId: 7 }),
    error => /^ATTACH_FAILED at attach: tab 7 \(https:\/\/example\.com\) Another debugger is already attached/.test(error.message) && !/chrome-extension/.test(error.message),
  );
});

test('a blocked attach names the embedded extension frame when Chrome exposes it', async () => {
  const { controller, api } = fixture();
  api.runtime = { id: 'self' };
  const other = 'b'.repeat(32);
  api.webNavigation = {
    getAllFrames: async () => [
      { frameId: 0, parentFrameId: -1, url: 'https://example.com/' },
      { frameId: 3, parentFrameId: 0, url: `chrome-extension://${other}/inject.html?x=1` },
      { frameId: 4, parentFrameId: 0, url: 'chrome-extension://self/own.html' },
    ],
  };
  api.debugger.attach = async () => { throw new Error('Cannot access a chrome-extension:// URL of different extension'); };
  await assert.rejects(controller.execute('claim', { tabId: 7 }), error => {
    assert.match(error.message, /embedded frame belongs to another extension/);
    assert.match(error.message, new RegExp(`chrome-extension://${other}/inject.html \\(frame 3, parent 0\\)`));
    assert.match(error.message, new RegExp(`chrome://extensions/\\?id=${other}`));
    assert.doesNotMatch(error.message, /own\.html/);
    return true;
  });
});

test('a blocked attach with no frame tree says the frame list could not be read', async () => {
  const { controller, api } = fixture();
  api.webNavigation = { getAllFrames: async () => { throw new Error('No tab with id: 7.'); } };
  api.debugger.attach = async () => { throw new Error('Cannot access a chrome-extension:// URL of different extension'); };
  await assert.rejects(
    controller.execute('claim', { tabId: 7 }),
    /the frame list could not be read, so check chrome:\/\/extensions/,
  );
});


test('a blocked attach with no extension frames in the tree asks for a reload', async () => {
  const { controller, api } = fixture();
  api.webNavigation = { getAllFrames: async () => [{ frameId: 0, parentFrameId: -1, url: 'https://example.com/' }] };
  api.debugger.attach = async () => { throw new Error('Cannot access a chrome-extension:// URL of different extension'); };
  await assert.rejects(
    controller.execute('claim', { tabId: 7 }),
    /no longer shows that frame; it may have navigated away, so reload the page and retry/,
  );
});

test('tabLocation reports only the scheme and host', () => {
  assert.equal(tabLocation('https://dba.example.com/path?token=1#x'), 'https://dba.example.com');
  assert.equal(tabLocation('chrome-extension://abcdefghijklmnop/newtab.html'), 'chrome-extension://abcdefghijklmnop');
  assert.equal(tabLocation('about:blank'), 'about:');
  assert.equal(tabLocation('not a url'), 'unparseable');
});

test('a failing domain enable names the stage instead of the bare attach step', async () => {
  const { controller, calls } = fixture({ 'Page.enable': () => { throw new Error('CDP_NOT_SUPPORTED'); } });
  await assert.rejects(
    controller.execute('claim', { tabId: 7 }),
    error => /^ATTACH_FAILED at Page\.enable: tab 7 \(https:\/\/example\.com\) CDP_NOT_SUPPORTED$/.test(error.message),
  );
  assert.equal(controller.attached.has(7), false);
  assert.ok(calls.some(([method]) => method === 'attach'));
  assert.ok(calls.some(([method]) => method === 'detach'));
});

test('a Chrome initiated detach passes its reason to the listener', async () => {
  const { api, listeners } = fixture();
  const notifications = [];
  const controller = new BrowserController(api, (tabId, reason, details) => notifications.push([tabId, reason, details]));
  await controller.execute('claim', { tabId: 7 });
  listeners.detach({ tabId: 7 }, 'replaced_with_devtools');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(notifications, [[7, 'replaced_with_devtools', { tabExists: true }]]);
  assert.equal(controller.attached.has(7), false);
});

test('a Chrome detach reports a tab that no longer exists', async () => {
  const { api, listeners } = fixture();
  const notifications = [];
  const controller = new BrowserController(api, (tabId, reason, details) => notifications.push([tabId, reason, details]));
  await controller.execute('claim', { tabId: 7 });
  api.tabs.get = async () => { throw new Error('No tab with id: 7.'); };
  listeners.detach({ tabId: 7 }, 'target_closed');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(notifications, [[7, 'target_closed', { tabExists: false }]]);
});

test('wait_response resolves a response that arrives after the call started', async () => {
  const { controller, api, calls, listeners } = fixture();
  await controller.execute('claim', { tabId: 7 });
  api.debugger.sendCommand = async (target, method, params) => {
    calls.push([method, params]);
    if (method === 'Network.getResponseBody') return { body: '{"ok":true}' };
    if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
    return {};
  };
  const pending = controller.execute('wait_response', { tabId: 7, urlContains: '/api/items', includeBody: true });
  await new Promise(resolve => setTimeout(resolve, 20));
  listeners.event({ tabId: 7 }, 'Network.requestWillBeSent', { requestId: 'r1', request: { url: 'https://example.com/api/items', method: 'GET' }, type: 'XHR' });
  listeners.event({ tabId: 7 }, 'Network.responseReceived', { requestId: 'r1', response: { status: 200, mimeType: 'application/json' }, type: 'XHR' });
  await Promise.resolve();
  assert.equal(calls.some(([method]) => method === 'Network.getResponseBody'), false);
  listeners.event({ tabId: 7 }, 'Network.loadingFinished', { requestId: 'r1' });
  const response = await pending;
  assert.equal(response.status, 200);
  assert.equal(response.method, 'GET');
  assert.equal(response.text, '{"ok":true}');
  assert.ok(response.waitedMs >= 0);
});

test('network and wait_response share UTF-8 decoding and private input masking', async () => {
  const secret = '示例口令';
  const text = `你好😀 ${secret}`;
  let body = { body: Buffer.from(text).toString('base64'), base64Encoded: true };
  const { controller, listeners } = fixture({ 'Network.getResponseBody': () => body });
  await controller.execute('claim', { tabId: 7 });
  controller.rememberSecret(7, secret);
  const emit = (event, params) => listeners.event({ tabId: 7 }, `Network.${event}`, { requestId: 'r', ...params });
  const pending = controller.execute('wait_response', { tabId: 7, status: 200, includeBody: true });
  await new Promise(resolve => setImmediate(resolve));
  emit('requestWillBeSent', { request: { url: 'https://example.org/items', method: 'GET' } });
  emit('responseReceived', { response: { status: 200, mimeType: 'application/problem+json' } });
  emit('loadingFinished');
  assert.equal((await pending).text, '你好😀 ••••');
  const read = () => controller.execute('network', { tabId: 7, requestId: 'r' });
  const response = await read();
  assert.equal(response.text, '你好😀 ••••');
  assert.equal(response.bytes, Buffer.byteLength(text));
  body = { body: '你好😀' };
  assert.equal((await read()).bytes, 10);
  body = { body: Buffer.from('A'.repeat(199999) + '😀tail').toString('base64'), base64Encoded: true };
  const clipped = await read();
  assert.equal(clipped.text.length, 199999);
  assert.equal(clipped.truncated, true);
  body = { body: 'not-base64!', base64Encoded: true };
  await assert.rejects(read(), /NETWORK_BODY_UNAVAILABLE/);
});

test('network distinguishes an empty body from a malformed debugger response', async () => {
  let body = { body: '' };
  const { controller, listeners } = fixture({ 'Network.getResponseBody': () => body });
  await controller.execute('claim', { tabId: 7 });
  listeners.event({ tabId: 7 }, 'Network.requestWillBeSent', { requestId: 'r', request: { method: 'GET', url: 'https://example.org/' } });
  const read = () => controller.execute('network', { tabId: 7, requestId: 'r' });
  assert.equal((await read()).text, '');
  for (body of [null, {}, { body: 42 }, { body: '', base64Encoded: 'no' }]) {
    await assert.rejects(read(), /NETWORK_BODY_UNAVAILABLE/);
  }
});

test('a later request cannot finish an earlier binary response wait with the same ID', async () => {
  const { controller, listeners } = fixture();
  await controller.execute('claim', { tabId: 7 });
  const pending = controller.execute('wait_response', { tabId: 7, status: 200, includeBody: true });
  const emit = (event, params) => listeners.event({ tabId: 7 }, `Network.${event}`, { requestId: 'same', ...params });
  emit('requestWillBeSent', { request: { url: 'https://example.org/before', method: 'GET' } });
  emit('responseReceived', { response: { status: 200, mimeType: 'image/png' } });
  emit('requestWillBeSent', { request: { url: 'https://example.org/after', method: 'GET' } });
  emit('loadingFinished');
  await assert.rejects(pending, /NETWORK_BODY_UNAVAILABLE/);
});

test('waiting for a binary response never fetches its body and network counts padded bytes', async () => {
  const { controller, listeners, calls } = fixture({ 'Network.getResponseBody': () => ({ body: 'AA==', base64Encoded: true }) });
  await controller.execute('claim', { tabId: 7 });
  const pending = controller.execute('wait_response', { tabId: 7, status: 200, includeBody: true });
  await new Promise(resolve => setImmediate(resolve));
  const emit = (event, params) => listeners.event({ tabId: 7 }, `Network.${event}`, { requestId: 'img', ...params });
  emit('requestWillBeSent', { request: { url: 'https://example.org/pic', method: 'GET' } });
  emit('responseReceived', { response: { status: 200, mimeType: 'image/png' } });
  emit('loadingFinished');
  assert.equal((await pending).binary, true);
  assert.equal(calls.some(([method]) => method === 'Network.getResponseBody'), false);
  const meta = await controller.execute('network', { tabId: 7, requestId: 'img' });
  assert.equal(meta.bytes, 1);
  assert.equal(meta.binary, true);
  assert.equal(meta.text, undefined);
});

test('wait_response names the recent requests when nothing matches in time', async () => {
  const { controller } = fixture();
  await controller.execute('claim', { tabId: 7 });
  await assert.rejects(controller.execute('wait_response', { tabId: 7, urlContains: '/never', timeoutMs: 100 }), /WAIT_TIMEOUT: no matching response within 100ms/);
});

test('wait_response does not credit a response whose request started before the call', async () => {
  const { controller, listeners } = fixture();
  await controller.execute('claim', { tabId: 7 });
  listeners.event({ tabId: 7 }, 'Network.requestWillBeSent', { requestId: 'poll', request: { url: 'https://example.com/api/items', method: 'GET' }, type: 'XHR' });
  const stale = controller.execute('wait_response', { tabId: 7, urlContains: '/api/items', timeoutMs: 120 });
  listeners.event({ tabId: 7 }, 'Network.responseReceived', { requestId: 'poll', response: { status: 200, url: 'https://example.com/api/items' }, type: 'XHR' });
  await assert.rejects(stale, /WAIT_TIMEOUT/);
  const fresh = controller.execute('wait_response', { tabId: 7, urlContains: '/api/items', timeoutMs: 500 });
  listeners.event({ tabId: 7 }, 'Network.requestWillBeSent', { requestId: 'fresh', request: { url: 'https://example.com/api/items', method: 'GET' }, type: 'XHR' });
  listeners.event({ tabId: 7 }, 'Network.responseReceived', { requestId: 'fresh', response: { status: 200, url: 'https://example.com/api/items' }, type: 'XHR' });
  assert.equal((await fresh).requestId, 'fresh');
});

test('click expectation catches a synchronous response and matches its query without returning it', async () => {
  const { controller, api, listeners } = fixture();
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  const dispatch = api.debugger.sendCommand;
  let clicks = 0;
  api.debugger.sendCommand = async (target, method, params) => {
    if (method === 'Input.dispatchMouseEvent' && params.type === 'mouseReleased') {
      clicks++;
      const url = 'https://example.com/api/items?case=fast';
      listeners.event(target, 'Network.requestWillBeSent', { requestId: 'fast', request: { url, method: 'POST' }, type: 'XHR' });
      listeners.event(target, 'Network.responseReceived', { requestId: 'fast', response: { url, status: 200 }, type: 'XHR' });
    }
    return dispatch(target, method, params);
  };
  const args = { tabId: 7, ref: snapshot.elements[0].ref, mode: 'trusted' };
  const result = await controller.execute('click', { ...args, expect: { response: { urlContains: '?case=fast', method: 'post', status: 200 } } });
  assert.equal(result.expectation.matched, true);
  assert.equal(result.expectation.url, 'https://example.com/api/items');
  assert.equal(clicks, 1);
  assert.equal(controller.attached.get(7).waitEvents.size, 0);

  await assert.rejects(controller.execute('click', { ...args, expect: { response: {} } }), /WAIT_CONDITION/);
  assert.equal(clicks, 1);
  await assert.rejects(
    controller.execute('click', { ...args, expect: { response: { urlContains: '/never', timeoutMs: 100 } } }),
    error => error.failure.actionSent === true && error.failure.retry === 'inspect',
  );
  assert.equal(clicks, 2);
  assert.equal(controller.attached.get(7).waitEvents.size, 0);

  const waitingForInput = Promise.withResolvers();
  const inputAvailable = Promise.withResolvers();
  const queued = controller.execute('click', { ...args, expect: { response: { status: 200, timeoutMs: 100 } } }, undefined, {
    async withInput(work) {
      waitingForInput.resolve();
      await inputAvailable.promise;
      return work();
    },
  });
  await waitingForInput.promise;
  const url = 'https://example.com/api/unrelated';
  listeners.event({ tabId: 7 }, 'Network.requestWillBeSent', { requestId: 'before-click', request: { url, method: 'POST' } });
  listeners.event({ tabId: 7 }, 'Network.responseReceived', { requestId: 'before-click', response: { url, status: 200 } });
  assert.equal(controller.attached.get(7).waitEvents.size, 0);
  await new Promise(resolve => setTimeout(resolve, 120));
  inputAvailable.resolve();
  const afterQueue = await queued;
  assert.equal(afterQueue.expectation.requestId, 'fast');
  assert.equal(clicks, 3);
});

test('click expectation compares the new text to the pre-click baseline', async () => {
  const { controller, api } = fixture();
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  const dispatch = api.debugger.sendCommand;
  let saved = false;
  api.debugger.sendCommand = async (target, method, params) => {
    if (method === 'Runtime.evaluate' && params.expression.includes('digest, preview:')) {
      const value = saved ? 'Saved' : 'Ready';
      return { result: { value: { connected: true, digest: value, preview: value } } };
    }
    if (method === 'Input.dispatchMouseEvent' && params.type === 'mouseReleased') saved = true;
    return dispatch(target, method, params);
  };
  const result = await controller.execute('click', { tabId: 7, ref: snapshot.elements[0].ref, mode: 'trusted', expect: { change: { selector: '#status' } } });
  assert.deepEqual([result.expectation.matched, result.expectation.before, result.expectation.after], [true, 'Ready', 'Saved']);
});

test('DOM agent reuses only the current world, rejects old wakeups and stops before release', async () => {
  let worlds = 0;
  const { controller, calls, listeners } = fixture({
    'Page.getFrameTree': () => ({ frameTree: { frame: { id: 'main' } } }),
    'Page.createIsolatedWorld': () => {
      const id = ++worlds;
      listeners.event({ tabId: 7 }, 'Runtime.executionContextCreated', { context: { id, uniqueId: `world-${id}`, name: 'dsh-chrome-use-wait', auxData: { type: 'isolated', frameId: 'main' } } });
      return { executionContextId: id };
    },
  });
  await controller.execute('claim', { tabId: 7 });
  const state = controller.attached.get(7);
  const start = () => controller.observeDom(7, state, new AbortController().signal);
  assert.equal(worlds, 0);
  const first = await start();
  await controller.stopObservingDom(7, state);
  const second = await start();
  assert.equal(worlds, 1);
  assert.equal(calls.filter(([method, params]) => method === 'Runtime.evaluate' && params.uniqueContextId === 'world-1').length, 3);
  assert.equal(calls.filter(([method]) => method === 'Runtime.addBinding').length, 1);
  const wake = payload => listeners.event({ tabId: 7 }, 'Runtime.bindingCalled', { name: '__dshChromeDomChanged', executionContextId: 1, payload });
  wake(first.token);
  assert.equal(second.generation, 0);
  wake(second.token);
  assert.equal(second.generation, 1);
  listeners.event({ tabId: 7 }, 'Runtime.executionContextDestroyed', { executionContextId: 1 });
  assert.equal(state.domObserver, null);
  assert.equal((await start()).contextId, 2);
  await controller.execute('release', { tabId: 7 });
  assert.equal(state.domObserver, null);
  const removed = calls.findIndex(([method]) => method === 'Runtime.removeBinding');
  assert.ok(removed > 0 && removed < calls.findIndex(([method]) => method === 'detach'));
});

test('DOM agent does not reuse bare numeric IDs and an install error leaves polling usable', async () => {
  let worlds = 0;
  let checks = 0;
  const { controller } = fixture({
    'Page.getFrameTree': () => ({ frameTree: { frame: { id: 'main' } } }),
    'Page.createIsolatedWorld': () => ({ executionContextId: ++worlds }),
    'Runtime.evaluate': params => {
      if (params.contextId === 2 && params.expression.includes('MutationObserver')) throw new Error('context lost');
      return { result: { value: Boolean(params.contextId) || ++checks === 2 } };
    },
  });
  await controller.execute('claim', { tabId: 7 });
  const state = controller.attached.get(7);
  const first = await controller.observeDom(7, state, new AbortController().signal);
  assert.equal(first.contextId, 1);
  await controller.stopObservingDom(7, state, first);
  const result = await controller.execute('wait', { tabId: 7, selector: '#ready', timeoutMs: 1000 });
  assert.equal(result.gone, false);
  assert.equal(checks, 2);
  assert.equal(worlds, 2);
  assert.equal(state.domObserver, null);
  assert.equal(state.domContext, null);
});

test('DOM agent never installs into a world returned after navigation', async () => {
  const { controller, calls, listeners } = fixture({
    'Page.getFrameTree': () => ({ frameTree: { frame: { id: 'main' } } }),
    'Page.createIsolatedWorld': () => {
      listeners.event({ tabId: 7 }, 'Page.frameNavigated', { frame: { id: 'new' } });
      return { executionContextId: 42 };
    },
  });
  await controller.execute('claim', { tabId: 7 });
  const state = controller.attached.get(7);
  assert.equal(await controller.observeDom(7, state, new AbortController().signal), null);
  assert.ok(!calls.some(([method, params]) => method === 'Runtime.addBinding' || params?.contextId === 42));
});

test('DOM mutations wake a pending condition and cancellation removes the observer', async () => {
  const { controller, api, calls, listeners } = fixture();
  await controller.execute('claim', { tabId: 7 });
  const state = controller.attached.get(7);
  state.mainFrameId = 'main';
  let waiting;
  let read;
  const checked = new Promise(resolve => { read = resolve; });
  api.debugger.sendCommand = async (target, method, params) => {
    calls.push([method, params]);
    if (method === 'Page.createIsolatedWorld') return { executionContextId: 42 };
    if (method === 'Runtime.evaluate' && params.contextId === 42) return { result: { value: true } };
    if (method === 'Runtime.evaluate') {
      if (state.domObserver) read();
      return { result: { value: false } };
    }
    return {};
  };
  const signal = new AbortController();
  waiting = controller.execute('wait', { tabId: 7, selector: '#status', timeoutMs: 1000 }, signal.signal);
  await checked;
  // Let the check's CDP promise finish so the event reaches the paused loop.
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(state.waitEvents.size, 1);
  const wake = new Promise(resolve => { read = resolve; });
  const token = state.domObserver.token;
  listeners.event({ tabId: 7 }, 'Runtime.bindingCalled', { name: '__dshChromeDomChanged', executionContextId: 42, payload: token });
  await wake;
  signal.abort();
  await assert.rejects(waiting, /CANCELED|AbortError|aborted/i);
  assert.equal(state.waitEvents.size, 0);
  assert.equal(state.domObserver, null);
  assert.ok(calls.some(([method, params]) => method === 'Runtime.evaluate' && params.expression === `globalThis.__dshStopObserver?.("${token}")`));
});

test('assert passes at once and fails with the page still readable', async () => {
  const { controller, api } = fixture();
  await controller.execute('claim', { tabId: 7 });
  assert.equal((await controller.execute('assert', { tabId: 7, selector: '#ready' })).passed, true);
  api.debugger.sendCommand = async (target, method, params) => {
    if (method === 'Runtime.evaluate') return { result: { value: false } };
    return {};
  };
  await assert.rejects(controller.execute('assert', { tabId: 7, text: 'Saved' }), /ASSERT_FAILED: the condition was false after \d+ms/);
});

test('content reads one region, the body or a JSON outline', async () => {
  const { controller, api, calls } = fixture();
  await controller.execute('claim', { tabId: 7 });
  api.debugger.sendCommand = async (target, method, params) => {
    calls.push([method, params]);
    if (method === 'Runtime.evaluate') {
      assert.match(params.expression, /queryDeep/);
      const value = params.expression.includes('const format = "json"') ? '[{"tag":"h1","text":"Title"}]' : '# Title\n\nBody';
      return { result: { value: { value, chars: value.length, truncated: false } } };
    }
    return {};
  };
  const markdown = await controller.execute('content', { tabId: 7, selector: 'main' });
  assert.equal(markdown.format, 'markdown');
  assert.equal(markdown.selector, 'main');
  assert.match(markdown.content, /^# Title/);
  const outline = await controller.execute('content', { tabId: 7, format: 'json' });
  assert.deepEqual(outline.content, '[{"tag":"h1","text":"Title"}]');
  api.debugger.sendCommand = async () => ({ result: { value: { error: 'SELECTOR_NOT_FOUND' } } });
  await assert.rejects(controller.execute('content', { tabId: 7, selector: '#missing' }), /SELECTOR_NOT_FOUND/);
});

test('paged content masks before splitting, keeps a stable document and rejects a different tab or navigation', async () => {
  let text = 'a'.repeat(99) + '😀' + 'b'.repeat(97) + 'secret-value' + '尾'.repeat(120);
  let reads = 0;
  const { controller, listeners } = fixture({ 'Runtime.evaluate': ({ expression }) => {
    reads++;
    return { result: { value: new Function('document', `return ${expression}`)({ body: { innerText: text } }) } };
  } });
  await controller.execute('claim', { tabId: 7 });
  await controller.execute('claim', { tabId: 8 });
  controller.rememberSecret(7, 'secret-value');
  const expected = text.replace('secret-value', '••••');
  const read = (args = {}) => controller.execute('content', { tabId: 7, maxChars: 100, ...args });
  const first = await read({ format: 'text', contentId: 'new' });
  assert.equal(first.nextOffset, 99);
  assert.equal(first.chars, expected.length);
  const next = { contentId: first.contentId, offset: first.nextOffset };
  await assert.rejects(read({ ...next, tabId: 8 }), /CONTENT_EXPIRED/);
  await assert.rejects(read({ ...next, selector: 'other' }), /INVALID_ARGUMENT/);
  await assert.rejects(read({ ...next, offset: 100 }), /INVALID_ARGUMENT/);
  const count = reads;
  text = 'changed';
  let row = first;
  let combined = row.content;
  while (row.truncated) {
    row = await read({ contentId: row.contentId, offset: row.nextOffset });
    combined += row.content;
  }
  assert.equal(combined, expected);
  assert.equal(reads, count);
  listeners.event({ tabId: 7 }, 'Page.navigatedWithinDocument', { frameId: 'main', url: 'https://example.com/new' });
  await assert.rejects(read(next), /CONTENT_EXPIRED/);
});

test('paged JSON preserves long labels and all blocks; ordinary caps are explicit', async () => {
  const items = Array.from({ length: 510 }, (_, i) => ({ tagName: 'P', innerText: i ? `row ${i}` : '界'.repeat(2100) }));
  const { controller } = fixture({ 'Runtime.evaluate': ({ expression }) => {
    const body = { querySelectorAll: selector => selector.startsWith('p,') ? items : [] };
    return { result: { value: new Function('document', `return ${expression}`)({ body }) } };
  } });
  await controller.execute('claim', { tabId: 7 });
  const read = contentId => controller.execute('content', { tabId: 7, format: 'json', ...(contentId ? { contentId } : {}) });
  const limited = await read();
  assert.equal(limited.truncated, true);
  assert.equal(limited.charsExact, false);
  const all = await read('new');
  const blocks = JSON.parse(all.content);
  assert.equal(blocks.length, 510);
  assert.equal(blocks[0].text.length, 2100);
});

test('long HTML is limited before it is returned by the page evaluation', async () => {
  const markup = '<article>' + 'body'.repeat(50000) + '</article>';
  const { controller } = fixture({
    'Runtime.evaluate': ({ expression }) => {
      const document = { body: { outerHTML: markup } };
      const value = new Function('document', `return ${expression}`)(document);
      assert.equal(value.value.length, 100);
      return { result: { value } };
    },
  });
  await controller.execute('claim', { tabId: 7 });
  const read = await controller.execute('content', { tabId: 7, format: 'html', maxChars: 100 });
  assert.equal(read.content, markup.slice(0, 100));
  assert.equal(read.chars, markup.length);
  assert.equal(read.truncated, true);
});

test('scrape turns field specs into one object or one object per container', async () => {
  const { controller, api, calls } = fixture();
  await controller.execute('claim', { tabId: 7 });
  api.debugger.sendCommand = async (target, method, params) => {
    calls.push([method, params]);
    if (method === 'Runtime.evaluate') {
      const specs = JSON.parse(params.expression.match(/const specs = (\[.*?\]);/)[1]);
      assert.deepEqual(specs[0], { name: 'title', selector: 'h1' });
      assert.deepEqual(specs[1], { name: 'link', selector: 'a', attr: 'href' });
      return { result: { value: { items: [{ title: 'A', link: '/a' }], matched: 1 } } };
    }
    return {};
  };
  const result = await controller.execute('scrape', { tabId: 7, selector: '.card', fields: ['title: h1', 'link: a@href'] });
  assert.deepEqual(result.items, [{ title: 'A', link: '/a' }]);
  assert.equal(result.matched, 1);
});

async function scrapeFixture(document) {
  const { controller } = fixture({
    'Runtime.evaluate': ({ expression }) => ({ result: { value: new Function('document', `return ${expression}`)(document) } }),
  });
  await controller.execute('claim', { tabId: 7 });
  return (fields, options) => controller.execute('scrape', { tabId: 7, fields, ...options });
}

test('scrape keeps direct and breadth-first priority, nulls, and fresh data per call', async () => {
  let scans = 0;
  const scope = (values, children = []) => ({
    querySelector(selector) {
      if (selector === '[') throw new SyntaxError('bad selector');
      return Object.hasOwn(values, selector) ? { textContent: values[selector] } : null;
    },
    querySelectorAll() { scans++; return children; },
  });
  const first = { shadowRoot: scope({ h1: 'shadow', a: 'first' }, [
    { shadowRoot: scope({ b: 'deep', c: 'nested' }) },
  ]) };
  const scrape = await scrapeFixture({ body: scope({ h1: ' light  DOM ' }, [first, { shadowRoot: scope({ b: 'shallow' }) }]) });
  assert.deepEqual((await scrape(['title: h1', 'other: h1'])).items, [{ title: 'light DOM', other: 'light DOM' }]);
  assert.equal(scans, 0);
  const fields = ['first: a', 'invalid: [', 'nested: c', 'level: b', 'direct: h1', 'absent: d', 'again: a'];
  assert.deepEqual((await scrape(fields)).items, [{ first: 'first', invalid: null, nested: 'nested', level: 'shallow',
    direct: 'light DOM', absent: null, again: 'first' }]);
  first.shadowRoot = scope({ a: 'updated' });
  assert.deepEqual((await scrape(['current: a', 'gone: c'])).items, [{ current: 'updated', gone: null }]);
});

test('scrape discovers each container once and stops as soon as its fields are found', async () => {
  let scans = 0, extra = 0;
  const card = name => ({
    querySelector: () => null,
    querySelectorAll() {
      scans++;
      const shadowRoot = { querySelector: () => ({ textContent: name, getAttribute: attr => `${name}-${attr}` }) };
      return [{ shadowRoot }, { get shadowRoot() { extra++; return null; } }];
    },
  });
  const scrape = await scrapeFixture({ querySelectorAll: () => [card('A'), card('B')] });
  const result = await scrape(['title: h2', 'price: span@price'], { selector: '.card', limit: 2 });
  assert.deepEqual(result.items, [{ title: 'A', price: 'A-price' }, { title: 'B', price: 'B-price' }]);
  assert.equal(result.truncated, true);
  assert.equal(extra, 0);
  assert.equal(scans, 2);
});

test('scrape shares the 20000-node discovery budget without extending or repeating it on misses', async () => {
  let visits = 0;
  const host = { get shadowRoot() { visits++; return null; } };
  const at = name => ({ querySelector: selector => selector === name ? { textContent: name } : null, querySelectorAll: () => [] });
  const nodes = Array(19999).fill(host).concat({ shadowRoot: at('last') }, { shadowRoot: at('outside') });
  const scrape = await scrapeFixture({ body: { querySelector: () => null, querySelectorAll: () => nodes } });
  assert.deepEqual((await scrape(['a: missing', 'b: last', 'c: outside'])).items, [{ a: null, b: 'last', c: null }]);
  assert.equal(visits, 19999);
});

test('scrape applies one search budget across shadow levels, including the last allowed node', async () => {
  let beyond = 0;
  const last = { querySelector: s => s === 'ok' ? { textContent: 'last' } : null, querySelectorAll: () => [] };
  const child = { querySelector: () => null, querySelectorAll: () => [
    { shadowRoot: last }, { get shadowRoot() { beyond++; return last; } },
  ] };
  const nodes = Array(19998).fill({}).concat({ shadowRoot: child });
  const scrape = await scrapeFixture({ body: { querySelector: () => null, querySelectorAll: () => nodes } });
  assert.deepEqual((await scrape(['a: absent', 'b: ok', 'c: absent'])).items, [{ a: null, b: 'last', c: null }]);
  assert.equal(beyond, 0);
});

test('scrape does not read a detached shadow tree after a page getter replaces its host', async () => {
  const fresh = { querySelector: () => ({ textContent: 'fresh' }) };
  const old = { isConnected: true, querySelector: selector => selector === 'first'
    ? { get innerText() { old.isConnected = false; host.shadowRoot = fresh; return 'initial'; } }
    : { textContent: 'detached' } };
  const host = { shadowRoot: old };
  const scrape = await scrapeFixture({ body: { querySelector: () => null, querySelectorAll: () => [host] } });
  assert.deepEqual((await scrape(['a: first', 'b: second'])).items, [{ a: 'initial', b: 'fresh' }]);
});

test('scrape discards a paused static NodeList when a later host was replaced', async () => {
  const old = { isConnected: true, querySelector: () => ({ textContent: 'detached' }) };
  const fresh = { querySelector: () => ({ textContent: 'fresh' }) };
  let second = { shadowRoot: old };
  const first = { shadowRoot: { querySelector: selector => selector === 'first'
    ? { get innerText() { old.isConnected = false; second = { shadowRoot: fresh }; return 'initial'; } }
    : null } };
  const scrape = await scrapeFixture({ body: { querySelector: () => null, querySelectorAll: () => [first, second] } });
  assert.deepEqual((await scrape(['a: first', 'b: second'])).items, [{ a: 'initial', b: 'fresh' }]);
});

test('doctor works without a tab and reports page health with one', async () => {
  const { controller } = fixture();
  assert.equal((await controller.execute('doctor', {})).attached, false);
  await controller.execute('claim', { tabId: 7 });
  const report = await controller.execute('doctor', { tabId: 7 });
  assert.equal(report.attached, true);
  assert.equal(report.url, 'https://example.com/');
  assert.equal(report.revision, 0);
  assert.deepEqual(report.network.pending, 0);
});

test('doctor explains an unattached tab and lists blocking extension frames', async () => {
  const { controller, api } = fixture();
  const other = 'c'.repeat(32);
  api.webNavigation = { getAllFrames: async () => [{ frameId: 3, parentFrameId: 0, url: `chrome-extension://${other}/inject.html` }] };
  const report = await controller.execute('doctor', { tabId: 7 });
  assert.equal(report.attached, false);
  assert.equal(report.exists, true);
  assert.equal(report.extensionFrames[0].extensionId, other);
  assert.match(report.note, /Claim it again/);
  api.tabs.get = async () => { throw new Error('No tab with id: 7.'); };
  assert.deepEqual(
    await controller.execute('doctor', { tabId: 7 }),
    { tabId: 7, exists: false, attached: false, note: 'This tab no longer exists. Claim another tab; if the page reopened, Chrome gave it a new tab id.' },
  );
});

test('history lists recorded actions and their failures without typed text', async () => {
  const { controller } = fixture();
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  await controller.execute('click', { tabId: 7, ref: snapshot.elements[0].ref });
  await assert.rejects(controller.execute('click', { tabId: 7, ref: 'missing' }), /STALE_ELEMENT/);
  const history = await controller.execute('history', { tabId: 7 });
  assert.ok(history.total >= 3);
  assert.equal(history.actions.at(-1).ok, false);
  assert.equal(history.actions.at(-1).failure.code, 'STALE_ELEMENT');
  assert.equal(history.actions.at(-2).action, 'click');
  assert.equal(history.actions.at(-2).ref, snapshot.elements[0].ref);
  assert.ok(!JSON.stringify(history).includes('secret'));
});

test('snapshot flags subframe elements so a model knows where they live', async () => {
  const { controller, api } = fixture();
  api.debugger.sendCommand = async (target, method) => {
    if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
    if (method === 'Accessibility.getFullAXTree') return { nodes: [
      { role: { value: 'button' }, name: { value: 'Top' }, backendDOMNodeId: 42, frameId: 'main' },
      { role: { value: 'button' }, name: { value: 'Inner' }, backendDOMNodeId: 43, frameId: 'child' },
    ] };
    if (method === 'DOM.resolveNode') return { object: { objectId: 'object' } };
    if (method === 'Runtime.evaluate') return { result: { value: null } };
    return {};
  };
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  assert.equal(snapshot.elements.find(element => element.name === 'Inner').frame, true);
  assert.equal(snapshot.elements.find(element => element.name === 'Top').frame, undefined);
  assert.match(snapshot.frameNote, /subframe/);
});

test('the click point is translated from a same-origin frame into top-level coordinates', () => {
  const run = new Function('window', 'document', `return (${POINT_FN}).call(this)`);
  const marker = { setAttribute() {}, style: {}, remove() {}, textContent: '' };
  const topDocument = {
    elementFromPoint: () => null,
    documentElement: { append(target) { target.appended = true; } },
    createElement: () => marker,
    // The arrow is looked up before creating one so repeat clicks reuse it.
    getElementById: () => null,
  };
  const style = { visibility: 'visible', display: 'block', opacity: '1', paddingLeft: '0px', paddingTop: '0px' };
  const topWindow = { getComputedStyle: () => style };
  topWindow.top = topWindow; topWindow.document = topDocument;

  const element = {
    matches: () => false,
    isConnected: true, disabled: false, tagName: 'BUTTON', type: 'button', readOnly: false, isContentEditable: false,
    ownerDocument: { defaultView: topWindow },
    getAttribute: () => null,
    scrollIntoView() {},
    getBoundingClientRect: () => ({ x: 100, y: 50, left: 100, top: 50, width: 20, height: 10 }),
    getRootNode: () => ({}),
    contains: node => node === element,
  };
  topDocument.elementFromPoint = () => element;
  const top = run.call(element, topWindow, topDocument);
  assert.deepEqual([top.x, top.y], [110, 55]);
  assert.equal(top.frame, false);
  assert.equal(marker.appended, true);

  const frameElement = {
    ownerDocument: { defaultView: topWindow },
    getBoundingClientRect: () => ({ left: 200, top: 100 }),
    clientLeft: 1, clientTop: 2, scrollIntoView() {},
  };
  const childWindow = { getComputedStyle: () => style, frameElement };
  childWindow.top = topWindow;
  topDocument.elementFromPoint = () => frameElement;
  const child = { ...element, ownerDocument: { defaultView: childWindow } };
  const inner = run.call(child, topWindow, topDocument);
  assert.deepEqual([inner.x, inner.y], [311, 157]);
  assert.equal(inner.frame, true);
});

test('stable refs follow unchanged AX nodes, never a label, position or retired id', async () => {
  const nodes = [1, 2].map(backendDOMNodeId => ({ backendDOMNodeId, role: { value: 'button' }, name: { value: 'Twin' } }));
  const { controller, listeners } = fixture({ 'Accessibility.getFullAXTree': () => ({ nodes }) });
  await controller.execute('claim', { tabId: 7 });
  const read = async (tabId = 7) => (await controller.execute('snapshot', { tabId })).elements.map(row => row.ref);
  const [first, second] = await read();
  assert.notEqual(first, second);
  nodes.reverse();
  assert.deepEqual(await read(), [second, first]);
  const found = await controller.execute('find', { tabId: 7, name: 'Twin' });
  assert.deepEqual(found.elements.map(row => row.ref), [second, first]);
  nodes.pop();
  assert.deepEqual(await read(), [second]);
  const refs = () => controller.attached.get(7).refs;
  assert.equal(refs().has(first), false);
  nodes[0].name.value = 'Different';
  const [renamed] = await read();
  assert.notEqual(renamed, second);
  assert.equal(refs().has(second), false);
  nodes[0].name.value = 'Twin';
  const [restored] = await read();
  assert.notEqual(restored, second);
  await controller.execute('claim', { tabId: 8 });
  assert.notEqual((await read(8))[0], restored);
  listeners.event({ tabId: 7 }, 'DOM.documentUpdated', {});
  const [newDocument] = await read();
  assert.notEqual(newDocument, restored);
  await controller.execute('release', { tabId: 7 });
  await controller.execute('claim', { tabId: 7 });
  assert.notEqual((await read())[0], newDocument);
});

test('find cannot lose an in-batch hit to eviction or evict snapshot refs', async () => {
  const nodes = [1, 2, 3].map(backendDOMNodeId => ({ backendDOMNodeId, role: { value: 'button' }, name: { value: 'Twin' } }));
  const { controller } = fixture({ 'Accessibility.getFullAXTree': () => ({ nodes }) });
  await controller.execute('claim', { tabId: 7 });
  const first = await controller.execute('snapshot', { tabId: 7, maxElements: 1 });
  const refs = controller.attached.get(7).refs;
  const oldest = (await controller.execute('find', { tabId: 7, name: 'Twin', maxResults: 2 })).elements[1].ref;
  for (let i = 0; i < 4999; i++) refs.issue({ backendNodeId: 20 + i }, undefined, true);
  const found = await controller.execute('find', { tabId: 7, name: 'Twin' });
  assert.equal(found.elements[0].ref, first.elements[0].ref);
  assert.equal(found.elements[1].ref, oldest);
  for (const row of found.elements) assert.ok(refs.has(row.ref));
  assert.equal(refs.size, 5001);
});

test('old pagination cannot overwrite a renamed target discovered by find', async () => {
  const nodes = [1, 2].map(backendDOMNodeId => ({ backendDOMNodeId, role: { value: 'button' }, name: { value: 'Before' } }));
  const { controller } = fixture({ 'Accessibility.getFullAXTree': () => ({ nodes }) });
  await controller.execute('claim', { tabId: 7 });
  const first = await controller.execute('snapshot', { tabId: 7, maxElements: 1 });
  nodes[0].name.value = 'After';
  const found = await controller.execute('find', { tabId: 7, name: 'After' });
  await assert.rejects(controller.execute('snapshot', { tabId: 7, snapshotId: first.snapshotId, offset: 0 }), /STALE_SNAPSHOT/);
  const refs = controller.attached.get(7).refs;
  assert.equal(refs.has(first.elements[0].ref), false);
  assert.equal(refs.get(found.elements[0].ref).name, 'After');
});

test('navigation retires the pagination cursor before any document event arrives', async () => {
  const { controller } = fixture();
  await controller.execute('claim', { tabId: 7 });
  const { snapshotId } = await controller.execute('snapshot', { tabId: 7, maxElements: 1 });
  assert.ok(snapshotId);
  await controller.execute('navigate', { tabId: 7, url: 'https://example.org/next' });
  await assert.rejects(controller.execute('snapshot', { tabId: 7, snapshotId, offset: 1 }), /STALE_SNAPSHOT/);
});

test('explicit AX baselines round-trip changes, insertions, deletions and unchanged reads', async () => {
  const nodes = Array.from({ length: 80 }, (_, i) => ({ backendDOMNodeId: i + 1, role: { value: 'button' }, name: { value: `Item ${i}` } }));
  const { controller } = fixture({ 'Accessibility.getFullAXTree': () => ({ nodes }),
    'Page.getFrameTree': () => ({ frameTree: { frame: { id: 'main' } } }) });
  await controller.execute('claim', { tabId: 7 });
  const read = baselineId => controller.execute('snapshot', { tabId: 7, baselineId });
  let result = await read('new');
  assert.ok(result.baselineId);
  const rows = structuredClone(result.elements);
  for (const change of [() => {}, () => { nodes[2].properties = [{ name: 'disabled', value: { value: false } }]; },
    () => nodes.splice(3, 1), () => nodes.splice(7, 0, { backendDOMNodeId: 200, role: { value: 'link' }, name: { value: 'New' } }),
    () => { nodes[4].name.value = 'Changed'; nodes[69].name.value = 'Changed'; }]) {
    change();
    const old = result.baselineId;
    result = await read(old);
    assert.equal(result.delta.from, old);
    assert.notEqual(result.baselineId, old);
    assert.equal(result.elements, undefined);
    for (const { at, remove, insert } of result.delta.splices) rows.splice(at, remove, ...insert);
    assert.equal(rows.length, result.delta.count);
    const state = controller.attached.get(7);
    assert.deepEqual(rows.map(row => state.refs.get(row.ref).backendNodeId), nodes.map(n => n.backendDOMNodeId));
    assert.deepEqual(rows.map(row => row.name), nodes.map(n => n.name.value));
    assert.equal(rows[2].disabled, nodes[2].properties?.[0].value.value);
  }
  assert.deepEqual(rows, (await controller.execute('snapshot', { tabId: 7 })).elements);
});

test('AX delta fails back to full on mismatch, scope change, navigation, churn and expired state', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  const nodes = Array.from({ length: 30 }, (_, i) => ({ backendDOMNodeId: i + 1, role: { value: 'button' }, name: { value: `Item ${i}` } }));
  const { controller, listeners } = fixture({ 'Accessibility.getFullAXTree': () => ({ nodes }),
    'Page.getFrameTree': () => ({ frameTree: { frame: { id: 'main' } } }) });
  await controller.execute('claim', { tabId: 7 });
  const read = (baselineId, extra) => controller.execute('snapshot', { tabId: 7, baselineId, ...extra });
  const full = async (id, extra) => {
    const result = await read(id, extra);
    assert.ok(result.elements && result.baselineId && !result.delta);
    return result.baselineId;
  };
  const start = await full('new');
  const newer = await full('missing');
  await full(start);
  const fresh = await full(newer);
  await full(fresh, { includeFrames: false });
  const next = await full('new');
  listeners.event({ tabId: 7 }, 'DOM.documentUpdated', {});
  const nav = await full(next);
  nodes.reverse();
  const churn = await full(nav);
  t.mock.timers.tick(60001);
  const timed = await full(churn);
  const plain = await controller.execute('snapshot', { tabId: 7 });
  assert.ok(plain.elements && !plain.baselineId && !plain.delta);
  await full(timed);
});

test('AX delta cannot cross tabs, pagination cursors, or navigation during tabs.get', async () => {
  const nodes = Array.from({ length: 40 }, (_, i) => ({ backendDOMNodeId: i + 1, role: { value: 'button' }, name: { value: `Item ${i}` } }));
  const { controller, api, listeners } = fixture({ 'Accessibility.getFullAXTree': () => ({ nodes }) });
  for (const tabId of [7, 8]) await controller.execute('claim', { tabId });
  const read = (tabId, baselineId) => controller.execute('snapshot', { tabId, maxElements: 20, includeFrames: false, baselineId });
  const first = await read(7, 'new');
  const foreign = await read(8, first.baselineId);
  assert.ok(foreign.elements && foreign.baselineId !== first.baselineId);
  const repeated = await read(7, first.baselineId);
  assert.deepEqual(repeated.delta.splices, []);
  assert.notEqual(repeated.snapshotId, first.snapshotId);
  assert.equal(repeated.nextOffset, 20);
  await assert.rejects(controller.execute('snapshot', { tabId: 7, offset: 20, snapshotId: first.snapshotId }), /STALE_SNAPSHOT/);
  const get = api.tabs.get;
  api.tabs.get = id => {
    listeners.event({ tabId: id }, 'Page.navigatedWithinDocument', { frameId: 'main' });
    return get(id);
  };
  await assert.rejects(read(7, repeated.baselineId), /PAGE_CHANGED/);
  assert.equal(controller.attached.get(7).axBaseline, null);
});

test('AX delta requires complete, bounded, unchallenged reads and never echoes removed secrets', async () => {
  let challenge = null;
  const nodes = Array.from({ length: 300 }, (_, i) => ({ backendDOMNodeId: i + 1, role: { value: 'button' }, name: { value: `Item ${i}` } }));
  const { controller } = fixture({ 'Accessibility.getFullAXTree': () => ({ nodes }),
    'Runtime.evaluate': () => ({ result: { value: challenge } }) });
  await controller.execute('claim', { tabId: 7 });
  const read = (baselineId, extra) => controller.execute('snapshot', { tabId: 7, includeFrames: false, baselineId, ...extra });
  const skipped = await read('new', { includeFrames: true });
  assert.ok(skipped.skippedFrames && !skipped.baselineId);
  challenge = { type: 'captcha' };
  assert.equal((await read('new')).baselineId, undefined);
  challenge = null;
  controller.rememberSecret(7, 'hidden-word');
  nodes[0].name.value = 'hidden-word';
  const first = await read('new');
  assert.doesNotMatch(JSON.stringify(controller.attached.get(7).axBaseline.rows), /hidden-word/);
  nodes.shift();
  const removed = await read(first.baselineId);
  assert.deepEqual(removed.delta.splices, [{ at: 0, remove: 1, insert: [] }]);
  assert.doesNotMatch(JSON.stringify(removed), /hidden-word/);
  for (const row of nodes) row.name.value = 'x'.repeat(1000);
  const huge = await read(removed.baselineId);
  assert.ok(huge.elements && !huge.baselineId && !huge.delta);
  assert.equal(controller.attached.get(7).axBaseline, null);
  await assert.rejects(read('new', { snapshotId: 'old' }), /SNAPSHOT_SCOPE/);
  await assert.rejects(read('new', { format: 'text' }), /SNAPSHOT_SCOPE/);
});

test('snapshot retention expires while idle without clearing newer pages or direct refs', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  const { controller } = fixture();
  const read = () => controller.execute('snapshot', { tabId: 7, maxElements: 1 });
  await controller.execute('claim', { tabId: 7 });
  const state = controller.attached.get(7);
  await read();
  t.mock.timers.tick(1000);
  const newer = await read();
  t.mock.timers.tick(59000);
  assert.equal(state.snapshot.id, newer.snapshotId);
  t.mock.timers.tick(1000);
  assert.ok(!state.snapshot);
  assert.ok(state.refs.has(newer.elements[0].ref));
  await read();
  await controller.execute('release', { tabId: 7 });
  assert.ok(!state.snapshot && !state.snapshotTimer);
});

test('snapshot retention preserves earlier tabs and signals live pagination on text pressure', async () => {
  const nodes = Array.from({ length: 8192 }, (_, i) => ({ backendDOMNodeId: i + 1, name: { value: 'a'.repeat(1024) }, role: { value: 'button' } }));
  const { controller } = fixture({ 'Accessibility.getFullAXTree': () => ({ nodes }) });
  for (const tabId of [7, 8]) await controller.execute('claim', { tabId });
  const first = await controller.execute('snapshot', { tabId: 7, maxElements: 1 });
  assert.ok(first.snapshotId);
  const live = await controller.execute('snapshot', { tabId: 8, maxElements: 1 });
  assert.equal(live.snapshotId, undefined);
  assert.equal(live.nextOffset, 1);
  assert.equal(live.truncated, true);
  assert.match(live.paginationNote, /live/);
  assert.ok(!controller.attached.get(8).snapshot);
  const next = await controller.execute('snapshot', { tabId: 7, snapshotId: first.snapshotId, offset: 1 });
  assert.equal(next.elements.length, 500);
  await controller.execute('release', { tabId: 7 });
  assert.ok((await controller.execute('snapshot', { tabId: 8 })).snapshotId);
});

test('snapshot retention rechecks expiry after asynchronous frame reads even if timers stall', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  const { controller } = fixture();
  await controller.execute('claim', { tabId: 7 });
  const { snapshotId } = await controller.execute('snapshot', { tabId: 7, maxElements: 1 });
  const state = controller.attached.get(7);
  controller.readSnapshotFrames = async () => { t.mock.timers.setTime(70001); return []; };
  await assert.rejects(controller.execute('snapshot', { tabId: 7, snapshotId, offset: 1 }), /STALE_SNAPSHOT/);
  assert.equal(state.refs.size, 1);
  assert.equal(state.snapshot, null);
});

test('reference label pressure fails closed and frame removal restores space', async () => {
  const { controller } = fixture();
  await controller.execute('claim', { tabId: 7 });
  const { refs } = controller.attached.get(7);
  const name = 'x'.repeat(1024 * 1024);
  for (let i = 1; i <= 32; i++) refs.issue({ backendNodeId: i, axFrame: 'child', name });
  assert.throws(() => refs.issue({ backendNodeId: 33, role: 'b' }), /REFERENCE_LIMIT/);
  assert.equal(refs.size, 32);
  refs.removeFrame('child');
  assert.ok(refs.issue({ backendNodeId: 33, name }));
});

test('reference label pressure during find cannot leave an old cursor after a rename', async () => {
  const nodes = [1, 2].map(backendDOMNodeId => ({ backendDOMNodeId, name: { value: 'old' }, role: { value: 'button' } }));
  const { controller } = fixture({ 'Accessibility.getFullAXTree': () => ({ nodes }) });
  await controller.execute('claim', { tabId: 7 });
  const first = await controller.execute('snapshot', { tabId: 7, maxElements: 1 });
  const state = controller.attached.get(7);
  nodes[0].name.value = 'new';
  nodes[1].name.value = 'x'.repeat(32 * 1024 * 1024);
  await assert.rejects(controller.execute('find', { tabId: 7, role: 'button' }), /REFERENCE_LIMIT/);
  assert.equal(state.snapshot, null);
  assert.equal(state.refs.has(first.elements[0].ref), false);
});

test('snapshot retention never emits an unusable offset past the protocol ceiling', async () => {
  const nodes = Array.from({ length: 100002 }, (_, i) => ({ backendDOMNodeId: i + 1, role: { value: 'button' } }));
  const { controller } = fixture({ 'Accessibility.getFullAXTree': () => ({ nodes }) });
  await controller.execute('claim', { tabId: 7 });
  const last = await controller.execute('snapshot', { tabId: 7, offset: 100000, maxElements: 1 });
  assert.equal(last.truncated, true);
  assert.equal(last.nextOffset, undefined);
  assert.match(last.paginationNote, /region/);
  assert.ok(!controller.attached.get(7).snapshot);
});

test('snapshot pages through the accessibility tree', async () => {
  const nodes = [
    { role: { value: 'button' }, name: { value: 'One' }, backendDOMNodeId: 1 },
    { role: { value: 'button' }, name: { value: 'Two' }, backendDOMNodeId: 2 },
    { role: { value: 'button' }, name: { value: 'Three' }, backendDOMNodeId: 3 },
  ];
  const { controller, calls, listeners } = fixture({ 'Accessibility.getFullAXTree': () => ({ nodes }) });
  await controller.execute('claim', { tabId: 7 });
  const first = await controller.execute('snapshot', { tabId: 7, maxElements: 2 });
  assert.deepEqual(first.elements.map(entry => entry.name), ['One', 'Two']);
  assert.equal(first.truncated, true);
  assert.equal(first.nextOffset, 2);
  assert.match(first.snapshotId, /^[A-Za-z0-9_-]{22}$/);
  assert.match(first.elements[0].ref, /^r[A-Za-z0-9_-]{16}\d+$/);
  assert.ok(!first.elements[0].ref.includes(first.snapshotId));
  const second = await controller.execute('snapshot', { tabId: 7, maxElements: 2, offset: first.nextOffset, snapshotId: first.snapshotId });
  assert.deepEqual(second.elements.map(entry => entry.name), ['Three']);
  assert.equal(second.truncated, false);
  assert.equal(second.nextOffset, undefined);
  assert.equal(calls.filter(([method]) => method === 'Accessibility.getFullAXTree').length, 1);
  assert.ok(controller.attached.get(7).refs.has(first.elements[0].ref));
  listeners.event({ tabId: 7 }, 'DOM.documentUpdated', {});
  await assert.rejects(controller.execute('snapshot', { tabId: 7, snapshotId: first.snapshotId }), /STALE_SNAPSHOT/);
});

test('snapshot region lists only the accessibility nodes inside one element', async () => {
  const nodes = [
    { nodeId: 'a', role: { value: 'form' }, name: { value: '' }, backendDOMNodeId: 100, childIds: ['b'] },
    { nodeId: 'b', role: { value: 'button' }, name: { value: 'Inside' }, backendDOMNodeId: 2, childIds: [] },
    { nodeId: 'c', role: { value: 'button' }, name: { value: 'Outside' }, backendDOMNodeId: 3, childIds: [] },
  ];
  const { controller, calls } = fixture({
    'Accessibility.getFullAXTree': () => { throw new Error('unexpected full AX tree'); },
    'Accessibility.queryAXTree': params => {
      assert.deepEqual(params, { backendNodeId: 100 });
      return { nodes: nodes.slice(0, 2) };
    },
    'DOM.getDocument': () => ({ root: { nodeId: 1 } }),
    'DOM.querySelector': () => ({ nodeId: 10 }),
    'DOM.describeNode': () => ({ node: { backendNodeId: 100 } }),
  });
  await controller.execute('claim', { tabId: 7 });
  const result = await controller.execute('snapshot', { tabId: 7, region: '#checkout' });
  assert.deepEqual(result.elements.map(entry => entry.name), ['Inside']);
  assert.match(result.regionNote, /#checkout/);
  assert.equal(calls.filter(([method]) => method === 'Accessibility.queryAXTree').length, 1);
  const missing = fixture({ 'Accessibility.getFullAXTree': () => ({ nodes }), 'DOM.getDocument': () => ({ root: { nodeId: 1 } }), 'DOM.querySelector': () => ({ nodeId: 0 }) });
  await missing.controller.execute('claim', { tabId: 7 });
  await assert.rejects(missing.controller.execute('snapshot', { tabId: 7, region: '#gone' }), /REGION_NOT_FOUND/);
});

test('a ref invalidated by a re-render is rebound when role and name stay unique', async () => {
  let tree = [{ role: { value: 'button' }, name: { value: 'Submit' }, backendDOMNodeId: 42 }];
  const { controller, calls } = fixture({
    'Accessibility.getFullAXTree': () => ({ nodes: tree }),
    'DOM.resolveNode': params => {
      if (params.backendNodeId === 42) throw new Error('No node with given id found');
      return { object: { objectId: 'object' } };
    },
  });
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  const ref = snapshot.elements[0].ref;
  // The page re-rendered: the old node is gone, the same button has a new id.
  tree = [{ role: { value: 'button' }, name: { value: 'Submit' }, backendDOMNodeId: 77 }];
  await controller.execute('click', { tabId: 7, ref });
  assert.ok(calls.some(([method]) => method === 'Input.dispatchMouseEvent'));
  const after = await controller.execute('snapshot', { tabId: 7 });
  assert.equal(after.healed, 1);

  const ambiguous = fixture({
    'Accessibility.getFullAXTree': () => ({ nodes: tree }),
    'DOM.resolveNode': params => {
      if (params.backendNodeId === 77) throw new Error('No node with given id found');
      return { object: { objectId: 'object' } };
    },
  });
  await ambiguous.controller.execute('claim', { tabId: 7 });
  const saved = await ambiguous.controller.execute('snapshot', { tabId: 7 });
  tree = [
    { role: { value: 'button' }, name: { value: 'Submit' }, backendDOMNodeId: 90 },
    { role: { value: 'button' }, name: { value: 'Submit' }, backendDOMNodeId: 91 },
  ];
  ambiguous.calls.length = 0;
  await assert.rejects(ambiguous.controller.execute('click', { tabId: 7, ref: saved.elements[0].ref }), /STALE_ELEMENT/);
});

for (const action of ['snapshot', 'find']) {
  test(`${action} never rebinds a deleted duplicate to its surviving sibling outside the result limit`, async () => {
    const nodes = [41, 42].map(backendDOMNodeId => ({ backendDOMNodeId, role: { value: 'button' }, name: { value: 'Delete' } }));
    const { controller, calls } = fixture({
      'Accessibility.getFullAXTree': () => ({ nodes }),
      'DOM.resolveNode': ({ backendNodeId }) => backendNodeId === 41 ? {} : { object: { objectId: 'wrong' } },
    });
    await controller.execute('claim', { tabId: 7 });
    const result = await controller.execute(action, action === 'find' ? { tabId: 7, name: 'Delete', maxResults: 1 } : { tabId: 7, maxElements: 1 });
    nodes.shift();
    await assert.rejects(controller.execute('click', { tabId: 7, ref: result.elements[0].ref }), /STALE_ELEMENT/);
    assert.equal(calls.filter(([method]) => method === 'DOM.resolveNode').length, 1);
    assert.ok(!calls.some(([method]) => method === 'Input.dispatchMouseEvent'));
  });
}

for (const expired of [false, true]) {
  test(`last page rebind requires its original uniqueness evidence (expired=${expired})`, async () => {
    let nodes = ['First', 'Second'].map((value, i) => ({ backendDOMNodeId: i + 1, role: { value: 'button' }, name: { value } }));
    const { controller } = fixture({
      'Accessibility.getFullAXTree': () => ({ nodes }),
      'DOM.resolveNode': ({ backendNodeId }) => backendNodeId === 3 ? { object: { objectId: 'new' } } : {},
    });
    await controller.execute('claim', { tabId: 7 });
    const { snapshotId } = await controller.execute('snapshot', { tabId: 7, maxElements: 1 });
    const { elements } = await controller.execute('snapshot', { tabId: 7, snapshotId, offset: 1 });
    if (expired) controller.attached.get(7).snapshot.expiresAt = 0;
    nodes = [{ ...nodes[1], backendDOMNodeId: 3 }];
    const resolved = controller.element(7, elements[0].ref, new AbortController().signal);
    if (expired) await assert.rejects(resolved, /STALE_ELEMENT/);
    else assert.equal(await resolved, 'new');
  });
}

for (const boundary of ['resolve', 'search', 'replacement']) {
  test(`navigation during ${boundary} cannot resurrect a ref or return a new document object`, async () => {
    let reads = 0;
    const navigate = () => listeners.event({ tabId: 7 }, 'DOM.documentUpdated', {});
    const { controller, listeners } = fixture({
      'Accessibility.getFullAXTree': () => {
        if (++reads === 2 && boundary === 'search') navigate();
        return { nodes: [{ backendDOMNodeId: reads, role: { value: 'button' }, name: { value: 'Buy' } }] };
      },
      'DOM.resolveNode': ({ backendNodeId }) => {
        if (backendNodeId === 1 && boundary !== 'resolve') return {};
        if (boundary !== 'search') navigate();
        return { object: { objectId: 'new-document' } };
      },
    });
    await controller.execute('claim', { tabId: 7 });
    const { elements } = await controller.execute('snapshot', { tabId: 7 });
    await assert.rejects(controller.element(7, elements[0].ref, new AbortController().signal), /STALE_ELEMENT|PAGE_CHANGED/);
    assert.equal(controller.attached.get(7).refs.size, 0);
  });
}

test('network lists can be filtered by method, status and URL text', async () => {
  const { controller, listeners } = fixture();
  await controller.execute('claim', { tabId: 7 });
  const send = (method, url, status) => {
    listeners.event({ tabId: 7 }, 'Network.requestWillBeSent', { requestId: `${method}-${url}`, request: { method, url }, type: 'Fetch' });
    listeners.event({ tabId: 7 }, 'Network.responseReceived', { requestId: `${method}-${url}`, response: { status }, type: 'Fetch' });
  };
  send('GET', 'https://example.com/api/users', 200);
  send('POST', 'https://example.com/api/users', 500);
  send('GET', 'https://example.com/static/app.js', 200);
  assert.equal((await controller.execute('network', { tabId: 7 })).requests.length, 3);
  const posts = await controller.execute('network', { tabId: 7, method: 'post' });
  assert.deepEqual(posts.requests.map(item => item.method), ['POST']);
  const failing = await controller.execute('network', { tabId: 7, status: 500 });
  assert.deepEqual(failing.requests.map(item => item.status), [500]);
  const api = await controller.execute('network', { tabId: 7, urlContains: '/api/' });
  assert.equal(api.requests.length, 2);
  assert.equal((await controller.execute('network', { tabId: 7, urlContains: '/api/', method: 'GET' })).requests.length, 1);
});

test('storage defaults to cookies for the tab origin and refuses another origin', async () => {
  const built = fixture({
    'Network.getCookies': params => ({ cookies: [{ name: 'sid', value: 'x', domain: 'example.com', path: '/', httpOnly: true, secure: true, session: true, size: 3 }].filter(() => String(params.urls[0]).startsWith('https://example.com')) }),
  });
  const { controller } = built;
  await controller.execute('claim', { tabId: 7 });
  const listed = await controller.execute('storage', { tabId: 7 });
  assert.equal(listed.kind, 'cookies');
  assert.equal(listed.cookies[0].name, 'sid');
  assert.equal(listed.cookies[0].value, '[redacted]');
  assert.equal(listed.valuesRedacted, true);
  await assert.rejects(controller.execute('storage', { tabId: 7, kind: 'cookies', url: 'https://evil.test/' }), /tab origin/);
});

test('storage reads only listed keys and never reads values by default', async () => {
  const keys = ['theme', '__proto__', 'other'];
  const lookups = [], reads = [];
  const store = {
    length: keys.length,
    key(i) { lookups.push(i); return keys[i]; },
    getItem(key) { reads.push(key); return key === 'theme' ? 'dark' : 'sample'; },
  };
  const { controller, calls } = fixture({ 'Runtime.evaluate': ({ expression }) => {
    const value = new Function('localStorage', 'sessionStorage', `return ${expression}`)(store, store);
    if (!reads.length) assert.doesNotMatch(JSON.stringify(value), /dark|sample/);
    return { result: { value } };
  } });
  await controller.execute('claim', { tabId: 7 });
  const local = await controller.execute('storage', { tabId: 7, kind: 'local', limit: 2 });
  assert.deepEqual(reads, []);
  assert.deepEqual(lookups, [0, 1]);
  assert.deepEqual(local.entries, { theme: '[redacted]', ['__proto__']: '[redacted]' });
  assert.equal(local.valuesRedacted, true);
  assert.equal(local.total, 3);
  assert.match(local.note, /redacted/);
  const revealed = await controller.execute('storage', { tabId: 7, kind: 'session', includeValues: true, limit: 2 });
  assert.deepEqual(reads, ['theme', '__proto__']);
  assert.deepEqual(revealed.entries, { theme: 'dark', ['__proto__']: 'sample' });
  assert.equal(revealed.valuesRedacted, false);
  const evaluate = calls.find(([method]) => method === 'Runtime.evaluate');
  assert.match(evaluate[1].expression, /localStorage/);
  assert.doesNotMatch(evaluate[1].expression, /setItem|removeItem|clear\(/);
  assert.match(calls.at(-1)[1].expression, /sessionStorage/);
});

test('storage rejects malformed results and discards responses from a replaced document', async () => {
  let value = { rows: [['unexpected']], total: 0 };
  const { controller, listeners } = fixture({
    'Runtime.evaluate': () => ({ result: { value } }),
    'Network.getCookies': () => {
      listeners.event({ tabId: 7 }, 'DOM.documentUpdated', {});
      return { cookies: [] };
    },
  });
  await controller.execute('claim', { tabId: 7 });
  await assert.rejects(controller.execute('storage', { tabId: 7, kind: 'local' }), /STORAGE_UNAVAILABLE/);
  value = { rows: [['key', 'unexpected value']], total: 1 };
  await assert.rejects(controller.execute('storage', { tabId: 7, kind: 'session' }), /STORAGE_UNAVAILABLE/);
  await assert.rejects(controller.execute('storage', { tabId: 7 }), /PAGE_CHANGED/);
});

test('paging walks the main document and subframes without repeating or losing elements', async () => {
  const built = fixture({
    'Accessibility.getFullAXTree': () => ({ nodes: ['Alpha', 'Beta', 'Gamma'].map((name, index) => ({ role: { value: 'button' }, name: { value: name }, backendDOMNodeId: 700 + index })) }),
    'Page.getFrameTree': () => ({ frameTree: { frame: { id: 'main', url: 'https://example.com/' }, childFrames: [{ frame: { id: 'child', url: 'https://widget.example/embed' } }] } }),
    'Page.createIsolatedWorld': () => ({ executionContextId: 7 }),
    'Runtime.evaluate': frameWorld(['Pay Now', 'Terms', 'Cancel']),
  });
  const { controller } = built;
  await controller.execute('claim', { tabId: 7 });
  const seen = [];
  let offset = 0;
  for (let page = 0; page < 6; page += 1) {
    const snapshot = await controller.execute('snapshot', { tabId: 7, maxElements: 2, offset });
    seen.push(...snapshot.elements.map(entry => entry.name));
    if (!snapshot.truncated) break;
    offset = snapshot.nextOffset;
  }
  assert.deepEqual(seen, ['Alpha', 'Beta', 'Gamma', 'Pay Now', 'Terms', 'Cancel']);
});

test('main-frame-only snapshots skip subframe queries', async () => {
  const { controller, calls } = fixture({
    'Page.getFrameTree': () => ({ frameTree: { frame: { id: 'main' }, childFrames: [{ frame: { id: 'child', url: 'https://example.com/frame' } }] } }),
  });
  await controller.execute('claim', { tabId: 7 });
  calls.length = 0;
  const snapshot = await controller.execute('snapshot', { tabId: 7, includeFrames: false });
  assert.ok(snapshot.elements.length > 0);
  assert.ok(!calls.some(([method]) => method === 'Page.getFrameTree' || method === 'Page.createIsolatedWorld'));
});

test('a long subframe list is paged like the main document, never capped or mislabelled', async () => {
  const names = Array.from({ length: 301 }, (_, index) => `Item ${index}`);
  const built = fixture({
    'Accessibility.getFullAXTree': () => ({ nodes: [] }),
    'Page.getFrameTree': () => ({ frameTree: { frame: { id: 'main', url: 'https://example.com/' }, childFrames: [{ frame: { id: 'child', url: 'https://widget.example/list' } }] } }),
    'Page.createIsolatedWorld': () => ({ executionContextId: 7 }),
    'Runtime.evaluate': frameWorld(names),
  });
  const { controller } = built;
  await controller.execute('claim', { tabId: 7 });
  const first = await controller.execute('snapshot', { tabId: 7, maxElements: 500 });
  assert.equal(first.elements.length, 301);
  assert.equal(first.truncated, false);
  assert.equal(first.elements.at(-1).name, 'Item 300');
  const seen = [];
  let offset = 0;
  for (let page = 0; page < 10; page += 1) {
    const snapshot = await controller.execute('snapshot', { tabId: 7, maxElements: 100, offset });
    seen.push(...snapshot.elements.map(entry => entry.name));
    if (!snapshot.truncated) break;
    assert.ok(snapshot.nextOffset > offset);
    offset = snapshot.nextOffset;
  }
  assert.deepEqual(seen, names);
});

test('subframe snapshots never read input values or editable contents as labels', () => {
  const nodes = ['INPUT', 'TEXTAREA', 'DIV'].map(tagName => ({
    tagName, isContentEditable: tagName === 'DIV',
    get value() { throw new Error('read a private value'); },
    get innerText() { throw new Error('read private text'); },
    getAttribute: key => key === 'aria-label' ? 'Account' : null,
  }));
  const rows = new Function('document', 'globalThis', `return ${frameCollect(0, 5)}`)({ querySelectorAll: () => nodes }, {});
  assert.deepEqual(JSON.parse(rows).map(row => row.name), ['Account', 'Account', 'Account']);
});

test('subframe click rejects a same-label replacement in the actual dispatch script', async () => {
  let clicks = 0;
  const button = () => ({ isConnected: true, tagName: 'BUTTON', innerText: 'Save', getAttribute: () => null, click() { clicks++; } });
  const nodes = [button(), button()];
  const world = {};
  const { controller, listeners } = fixture({
    'Accessibility.getFullAXTree': () => ({ nodes: [] }),
    'Page.getFrameTree': () => ({ frameTree: { frame: { id: 'main' }, childFrames: [{ frame: { id: 'child', url: 'https://widget.example/' } }] } }),
    'Page.createIsolatedWorld': () => ({ executionContextId: 7 }),
    'Runtime.evaluate': ({ contextId, expression }) => {
      if (contextId !== 7) return { result: { value: null } };
      const evaluate = new Function('document', 'globalThis', `return ${expression}`);
      return { result: { value: evaluate({ querySelectorAll: () => nodes }, world) } };
    },
  });
  await controller.execute('claim', { tabId: 7 });
  const { elements } = await controller.execute('snapshot', { tabId: 7 });
  const { ref } = elements[0];
  await controller.execute('click', { tabId: 7, ref });
  assert.equal(clicks, 1);
  nodes[0].getAttribute = key => key === 'role' ? 'link' : null;
  await assert.rejects(controller.execute('click', { tabId: 7, ref }), /STALE_ELEMENT/);
  nodes[0].getAttribute = () => null;
  nodes.reverse();
  await assert.rejects(controller.execute('click', { tabId: 7, ref }), /STALE_ELEMENT/);
  assert.equal(clicks, 1);
  listeners.event({ tabId: 7 }, 'Page.frameNavigated', { frame: { id: 'child', parentId: 'main' } });
  assert.equal(controller.attached.get(7).refs.has(ref), false);
});

test('a subframe label keeps every character, including s', () => {
  const expression = frameCollect(0, 5);
  const node = { tagName: 'BUTTON', innerText: 'save changes', value: '', getAttribute: () => null };
  const document = { querySelectorAll: () => [node] };
  const collected = JSON.parse(new Function('document', 'globalThis', `return ${expression}`)(document, {}));
  assert.equal(collected[0].name, 'save changes');
  assert.equal(collected[0].role, 'button');
  assert.ok(collected[0].id);
});

test('a subframe that cannot be read is reported instead of silently missing', async () => {
  const built = fixture({
    'Accessibility.getFullAXTree': () => ({ nodes: [] }),
    'Page.getFrameTree': () => ({ frameTree: { frame: { id: 'main' }, childFrames: [{ frame: { id: 'child', url: 'https://widget.example/embed' } }] } }),
    'Page.createIsolatedWorld': () => { throw new Error('Target closed'); },
  });
  const { controller } = built;
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  assert.equal(snapshot.skippedFrames, 1);
  assert.match(snapshot.skippedNote, /could not be read/);
  assert.equal(snapshot.elements.length, 0);
});

test('a subframe that loses focus before typing receives no input', async () => {
  const evaluate = frameWorld(['Save']);
  const built = fixture({
    'Accessibility.getFullAXTree': () => ({ nodes: [] }),
    'Page.getFrameTree': () => ({ frameTree: { frame: { id: 'main' }, childFrames: [{ frame: { id: 'child', url: 'https://widget.example/embed' } }] } }),
    'Page.createIsolatedWorld': () => ({ executionContextId: 7 }),
    'Runtime.evaluate': params => {
      const { expression } = params;
      if (expression.includes('document.visibilityState')) return { result: { value: 'visible' } };
      if (expression.includes('selectNodeContents')) return { result: { value: 'OK' } };
      if (expression.includes('window.__dshFillToken =')) return { result: { value: JSON.stringify({ before: '', type: 'text', token: 't' }) } };
      if (expression.includes('document.hasFocus()')) return { result: { value: false } };
      return evaluate(params);
    },
  });
  const { controller } = built;
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  const framed = snapshot.elements.find(entry => entry.frame);
  await assert.rejects(controller.execute('fill', { tabId: 7, ref: framed.ref, text: 'private' }), /STALE_ELEMENT/);
  assert.ok(!built.calls.some(([method]) => method === 'Input.insertText'));
});

test('a subframe fill types through the browser instead of assigning the value', async () => {
  const sent = [];
  const built = fixture({
    'Page.getFrameTree': () => ({ frameTree: { frame: { id: 'main', url: 'http://127.0.0.1:9101/' }, childFrames: [{ frame: { id: 'child', url: 'http://127.0.0.1:9102/inner' } }] } }),
    'Page.createIsolatedWorld': () => ({ executionContextId: 7 }),
    'Runtime.evaluate': params => {
      sent.push(params);
      const expression = String(params.expression);
      if (expression.includes('document.visibilityState')) return { result: { value: 'visible' } };
      if (expression.includes('window.__dshFillToken =')) return { result: { value: JSON.stringify({ before: '', type: 'text', token: 't1' }) } };
      if (expression.includes('selectNodeContents')) return { result: { value: 'OK' } };
      if (expression.includes('document.hasFocus()')) return { result: { value: true } };
      if (expression.includes('window.__dshFillToken')) return { result: { value: 'typed' } };
      return frameWorld(['Rich'])(params);
    },
  });
  const { controller, calls } = built;
  controller.foregroundMode = false;
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  const framed = snapshot.elements.find(entry => entry.name === 'Rich');
  await controller.execute('fill', { tabId: 7, ref: framed.ref, text: 'typed' });
  assert.ok(calls.some(([method, params]) => method === 'Input.insertText' && params.text === 'typed'), 'the frame fill types through the browser');
  const activation = calls.findIndex(([method]) => method === 'tabs.update');
  assert.ok(activation >= 0 && activation < calls.findIndex(([method]) => method === 'Input.insertText'), 'the frame is revealed before typing');
  assert.ok(!sent.some(params => /\.textContent\s*=|node\.value\s*=/.test(String(params.expression))), 'the frame fill never assigns textContent or value');
  assert.ok(!calls.some(([method, params]) => method === 'Runtime.evaluate' && params.expression.includes('execCommand')), 'no paste fallback when the text stuck');
  await assert.rejects(controller.execute('fill', { tabId: 7, ref: framed.ref, text: 'typed but truncated' }),
    e => e.failure.code === 'INPUT_SYNTHETIC_REJECTED' && e.failure.actionSent === true && e.failure.retry === 'inspect');
  assert.equal(calls.filter(([method]) => method === 'Input.insertText').length, 2);
  assert.ok(!sent.some(params => params.expression.includes('execCommand')));
});

test('a subframe fill of a date input uses the native setter', async () => {
  const built = fixture({
    'Page.getFrameTree': () => ({ frameTree: { frame: { id: 'main', url: 'http://127.0.0.1:9101/' }, childFrames: [{ frame: { id: 'child', url: 'http://127.0.0.1:9102/inner' } }] } }),
    'Page.createIsolatedWorld': () => ({ executionContextId: 7 }),
    'Runtime.evaluate': params => {
      const expression = String(params.expression);
      if (expression.includes('window.__dshFillToken =')) return { result: { value: JSON.stringify({ before: '2000-01-01', type: 'date', token: 't1' }) } };
      if (expression.includes('descriptor.set.call')) return { result: { value: '2026-12-03' } };
      if (expression.includes('selectNodeContents')) return { result: { value: 'OK' } };
      return frameWorld(['Due'])(params);
    },
  });
  const { controller, calls } = built;
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  const framed = snapshot.elements.find(entry => entry.name === 'Due');
  await controller.execute('fill', { tabId: 7, ref: framed.ref, text: '2026-12-03' });
  assert.ok(!calls.some(([method]) => method === 'Input.insertText'), 'a date field cannot be typed into');
  assert.ok(calls.some(([method, params]) => method === 'Runtime.evaluate' && params.expression.includes('descriptor.set.call')));
});

test('a subframe that navigates mid-fill reports a stale ref, not a rejected keystroke', async () => {
  const built = fixture({
    'Page.getFrameTree': () => ({ frameTree: { frame: { id: 'main', url: 'http://127.0.0.1:9101/' }, childFrames: [{ frame: { id: 'child', url: 'http://127.0.0.1:9102/inner' } }] } }),
    'Page.createIsolatedWorld': () => ({ executionContextId: 7 }),
    'Runtime.evaluate': params => {
      const expression = String(params.expression);
      if (expression.includes('document.visibilityState')) return { result: { value: 'visible' } };
      if (expression.includes('window.__dshFillToken =')) return { result: { value: JSON.stringify({ before: '', type: 'text', token: 't1' }) } };
      // The rebuilt document has no token, which is what a navigation looks like.
      if (expression.includes('__dshFillToken')) return { result: { value: null } };
      if (expression.includes('selectNodeContents')) return { result: { value: 'OK' } };
      if (expression.includes('document.hasFocus()')) return { result: { value: true } };
      return frameWorld(['Rich'])(params);
    },
  });
  const { controller } = built;
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  const framed = snapshot.elements.find(entry => entry.name === 'Rich');
  await assert.rejects(controller.execute('fill', { tabId: 7, ref: framed.ref, text: 'typed' }), error => {
    assert.match(error.message, /STALE_ELEMENT/);
    assert.equal(error.failure.actionSent, true);
    assert.equal(error.failure.retry, 'inspect');
    return true;
  });
});

test('a lost subframe click reply is unknown and never triggers a second click', async () => {
  const evaluate = frameWorld(['Save']);
  let attempts = 0;
  const { controller } = fixture({
    'Page.getFrameTree': () => ({ frameTree: { frame: { id: 'main' }, childFrames: [{ frame: { id: 'child', url: 'https://widget.example/' } }] } }),
    'Page.createIsolatedWorld': () => ({ executionContextId: 7 }),
    'Runtime.evaluate': params => {
      if (params.expression.includes('node.click()')) {
        attempts++;
        throw new Error('Execution context was destroyed');
      }
      return evaluate(params);
    },
  });
  await controller.execute('claim', { tabId: 7 });
  const { elements } = await controller.execute('snapshot', { tabId: 7 });
  await assert.rejects(controller.execute('click', { tabId: 7, ref: elements.find(item => item.frame).ref }), error => {
    assert.equal(error.failure.actionSent, null);
    assert.equal(error.failure.retry, 'inspect');
    return true;
  });
  assert.equal(attempts, 1);
});

test('a mock body that cannot be encoded is refused before interception starts', async () => {
  const built = fixture({ 'Fetch.enable': {}, 'Fetch.continueRequest': {} });
  const { controller } = built;
  await controller.execute('claim', { tabId: 7 });
  await assert.rejects(controller.execute('mock', { tabId: 7, rules: [{ urlContains: '/api', body: '\ud800' }] }), /cannot be sent/);
  assert.ok(!built.calls.some(([method]) => method === 'Fetch.enable'), 'interception never starts for a refused rule');
});

test('a cross-origin frame is read into the snapshot and clicked through its own world', async () => {
  const sent = [];
  const built = fixture({
    'Page.getFrameTree': () => ({ frameTree: { frame: { id: 'main', url: 'http://127.0.0.1:9101/' }, childFrames: [{ frame: { id: 'child', url: 'http://127.0.0.1:9102/inner' } }] } }),
    'Page.createIsolatedWorld': () => ({ executionContextId: 7 }),
    'Runtime.evaluate': params => {
      sent.push(params);
      if (String(params.expression).includes('node.click()')) return { result: { value: 'OK' } };
      return frameWorld(['Inner Button'])(params);
    },
  });
  const { controller } = built;
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  const framed = snapshot.elements.find(entry => entry.name === 'Inner Button');
  assert.equal(framed.frame, true);
  assert.equal(framed.frameUrl, 'http://127.0.0.1:9102/inner');
  await controller.execute('click', { tabId: 7, ref: framed.ref });
  const click = sent.find(params => params.contextId === 7 && String(params.expression).includes("node.click()"));
  assert.ok(click, 'the click runs inside the frame world');
  // Synthetic mouse events cannot reach the frame, and healing a frame ref
  // against the main document would silently act on the wrong node.
  await assert.rejects(controller.execute('hover', { tabId: 7, ref: framed.ref }), /FRAME_UNSUPPORTED/);
});

// chrome_paste reads the system clipboard through the offscreen document, so
// the tests stub the extension globals it uses and assert that the value never
// leaves the browser.
function clipboardChrome(text) {
  return {
    runtime: {
      id: 'test-extension',
      getURL: path => `chrome-extension://test-extension/${path}`,
      getContexts: async () => [{}],
      sendMessage: async message => (message?.type === 'dsh-chrome-use:clipboard-read' ? { ok: true, text } : undefined),
    },
    offscreen: { createDocument: async () => {} },
  };
}

async function withClipboard(text, run) {
  const original = globalThis.chrome;
  globalThis.chrome = clipboardChrome(text);
  try { return await run(); } finally {
    if (original === undefined) delete globalThis.chrome; else globalThis.chrome = original;
  }
}

test('subframe paste keeps status-like clipboard text private and refuses stolen focus', async () => {
  const world = {};
  let stolen = false;
  let writes = 0;
  const input = { tagName: 'INPUT', isConnected: true, value: '', getAttribute: () => null,
    focus() { doc.activeElement = stolen ? {} : input; }, select() {} };
  let focusChecks = 0;
  let loseFocusAfter = Infinity;
  const doc = { querySelectorAll: () => [input], hasFocus: () => ++focusChecks <= loseFocusAfter,
    execCommand(command, _, text) { writes++; input.value = text; return true; } };
  const { controller } = fixture({
    'Page.getFrameTree': () => ({ frameTree: { frame: { id: 'main' }, childFrames: [{ frame: { id: 'child', url: 'https://widget.example/' } }] } }),
    'Page.createIsolatedWorld': () => ({ executionContextId: 7 }),
    'Runtime.evaluate': ({ contextId, expression }) => {
      if (contextId !== 7) return { result: { value: expression.includes('document.visibilityState') ? 'visible' : null } };
      return { result: { value: new Function('document', 'globalThis', 'window', `return ${expression}`)(doc, world, world) } };
    },
  });
  await controller.execute('claim', { tabId: 7 });
  const { elements } = await controller.execute('snapshot', { tabId: 7 });
  const paste = () => withClipboard('MISSING', () => controller.execute('paste', { tabId: 7, ref: elements.find(item => item.frame).ref }));
  const result = await paste();
  assert.equal(result.length, 7);
  assert.doesNotMatch(JSON.stringify(result), /MISSING/);
  assert.equal(controller.secretMask(7)?.('MISSING'), '••••');
  stolen = true;
  await assert.rejects(paste(), /STALE_ELEMENT/);
  stolen = false;
  loseFocusAfter = 0;
  const unfocused = error => error.failure.code === 'INPUT_DOCUMENT_NOT_FOCUSED' && error.failure.actionSent === false;
  await assert.rejects(paste(), unfocused);
  for (loseFocusAfter of [0, 1]) {
    focusChecks = 0;
    await assert.rejects(controller.execute('fill', { tabId: 7, ref: elements.find(item => item.frame).ref, text: 'private' }), unfocused);
  }
  assert.equal(writes, 1);
});

const PASTE_VALUE_FN = 'isContentEditable ? this.innerText';
// The paste shortcut follows the platform: macOS uses meta, the others ctrl.
const pasteFixture = (readValue, extra = {}, os = 'mac') => {
  const built = fixture({
    'Page.getFrameTree': () => ({ frameTree: { frame: { id: 'main' } } }),
    'Page.createIsolatedWorld': () => {
      built.listeners.event({ tabId: 7 }, 'Runtime.executionContextCreated', { context: { id: 42, uniqueId: 'paste-world', name: 'dsh-chrome-use-wait', auxData: { type: 'isolated', frameId: 'main' } } });
      return { executionContextId: 42 };
    },
    'Runtime.callFunctionOn': params => {
      if (params.functionDeclaration.includes('getBoundingClientRect')) return { result: { value: { x: 20, y: 30, tag: 'INPUT', type: 'password' } } };
      if (params.functionDeclaration.includes(PASTE_VALUE_FN)) return { result: { value: readValue() } };
      if (params.functionDeclaration.includes('selectNodeContents')) return { result: { value: true } };
      return { result: { value: true } };
    },
    ...extra,
  });
  built.api.runtime = { getPlatformInfo: async () => ({ os }) };
  return built;
};

test('chrome_paste pastes from the clipboard and returns only the length', async () => {
  let field = '';
  const { controller, calls } = pasteFixture(() => field, {
    'Input.dispatchKeyEvent': params => {
      if (params.type === 'keyDown' && params.commands?.[0] === 'paste') field = 'tok-secret-123';
      return {};
    },
  });
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  const result = await withClipboard('tok-secret-123', () => controller.execute('paste', { tabId: 7, ref: snapshot.elements[1].ref }));
  assert.equal(result.action, 'paste');
  assert.equal(result.completed, true);
  assert.equal(result.inputMode, 'keys');
  assert.equal(result.length, 14);
  assert.ok(!JSON.stringify(result).includes('tok-secret'), 'the clipboard text must never reach the tool result');
  const pasteKey = calls.find(([name, params]) => name === 'Input.dispatchKeyEvent' && params.commands?.includes('paste'));
  assert.ok(pasteKey, 'a real paste shortcut is dispatched');
  assert.equal(pasteKey[1].modifiers, 4, 'macOS pastes with meta, everything else with ctrl');
  assert.deepEqual(calls.filter(([m]) => m === 'Input.dispatchKeyEvent').map(([, p]) => [p.type, p.key, p.commands]),
    [['keyDown', 'v', ['paste']], ['keyUp', 'v', undefined]]);
  assert.ok(!calls.some(([name]) => name === 'Input.insertText' || name === 'Input.dispatchMouseEvent'));
});

test('chrome_paste never inserts again after an unconfirmed paste', async () => {
  const { controller, calls } = pasteFixture(() => '');
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  await assert.rejects(withClipboard('tok-secret-123', () => controller.execute('paste', { tabId: 7, ref: snapshot.elements[1].ref })), error => {
    assert.equal(error.failure.actionSent, true);
    assert.equal(error.failure.retry, 'inspect');
    assert.doesNotMatch(JSON.stringify(error.failure), /tok-secret/);
    return true;
  });
  assert.equal(calls.filter(([name, p]) => name === 'Input.dispatchKeyEvent' && p.commands).length, 1);
  assert.ok(!calls.some(([name]) => name === 'Input.insertText'));
});

test('chrome_paste stops before key dispatch on stolen focus', async () => {
  const { controller, calls } = pasteFixture(() => '', {
    'Runtime.callFunctionOn': ({ functionDeclaration }) => ({ result: { value: functionDeclaration.includes('selectNodeContents') ? false : { tag: 'INPUT', type: 'password' } } }),
  });
  await controller.execute('claim', { tabId: 7 });
  const { elements } = await controller.execute('snapshot', { tabId: 7 });
  await assert.rejects(withClipboard('tok-secret-123', () => controller.execute('paste', { tabId: 7, ref: elements[1].ref })), /STALE_ELEMENT/);
  assert.ok(!calls.some(([name]) => name.startsWith('Input.')));
});

test('chrome_paste distinguishes document focus loss before and during selection without sending keys', async () => {
  for (const stage of ['focus', 'select']) {
    let focused = true;
    const doc = { hasFocus: () => focused };
    class Input {}
    const node = Object.assign(new Input(), {
      type: 'password', ownerDocument: doc, isConnected: true, checkVisibility: () => true,
      matches: () => false, getRootNode: () => doc,
      focus() { doc.activeElement = node; focused = stage !== 'focus'; },
      select() { focused = stage !== 'select'; },
    });
    const { controller, calls } = pasteFixture(() => '', {
      'Runtime.callFunctionOn': ({ functionDeclaration: fn }) => ({ result: { value: fn.includes('selectNodeContents')
        ? new Function('document', 'HTMLInputElement', 'HTMLTextAreaElement', `return (${fn})`)(doc, Input, class {})(node)
        : { tag: 'INPUT', type: 'password' } } }),
    });
    await controller.execute('claim', { tabId: 7 });
    const { elements } = await controller.execute('snapshot', { tabId: 7 });
    await assert.rejects(withClipboard('sample', () => controller.execute('paste', { tabId: 7, ref: elements[1].ref })),
      error => error.failure.code === 'INPUT_DOCUMENT_NOT_FOCUSED' && error.failure.actionSent === false);
    assert.ok(!calls.some(([name]) => name.startsWith('Input.')));
  }
});

test('chrome_paste reports an unknown dispatch without retry or spilling a transport error', async () => {
  const { controller, calls } = pasteFixture(() => '', {
    'Input.dispatchKeyEvent': () => { throw new Error('lost reply tok-secret-123'); },
  });
  await controller.execute('claim', { tabId: 7 });
  const { elements } = await controller.execute('snapshot', { tabId: 7 });
  await assert.rejects(withClipboard('tok-secret-123', () => controller.execute('paste', { tabId: 7, ref: elements[1].ref })), error => {
    assert.equal(error.failure.actionSent, null);
    assert.equal(error.failure.retry, 'inspect');
    assert.doesNotMatch(error.message + JSON.stringify(error.failure), /tok-secret/);
    return true;
  });
  assert.equal(calls.filter(([name, p]) => name === 'Input.dispatchKeyEvent' && p.commands).length, 1);
  assert.ok(!calls.some(([name]) => name === 'Input.insertText'));
});

test('paste never attaches a page diff that could echo the clipboard', async () => {
  const { controller } = pasteFixture(() => 'private-sample');
  await controller.execute('claim', { tabId: 7 });
  const { elements } = await controller.execute('snapshot', { tabId: 7 });
  let reads = 0;
  controller.observeDiff = async () => { reads++; return { text: 'private-sample' }; };
  const result = await withClipboard('private-sample', () => controller.execute('paste', { tabId: 7, ref: elements[1].ref, observe: 'diff' }));
  assert.equal(reads, 0);
  assert.equal(result.observed.obs, 'unavailable');
  assert.doesNotMatch(JSON.stringify(result), /private-sample/);
});

test('unconfirmed batch paste stops before the following Enter key', async () => {
  const { controller, calls } = pasteFixture(() => 'truncated');
  await controller.execute('claim', { tabId: 7 });
  const { elements } = await controller.execute('snapshot', { tabId: 7 });
  const steps = [{ action: 'paste', args: { ref: elements[1].ref } }, { action: 'key', args: { key: 'Enter' } }];
  await assert.rejects(withClipboard('truncated-value', () => controller.execute('batch', { tabId: 7, steps })), error => {
    assert.equal(error.failure.retry, 'inspect');
    assert.equal(error.failure.actionSent, true);
    assert.doesNotMatch(error.message, /truncated-value/);
    return true;
  });
  assert.deepEqual(calls.filter(([m]) => m.startsWith('Input.')).map(([, p]) => p.key), ['v', 'v']);
});

test('chrome_paste refuses an empty clipboard instead of clearing the field', async () => {
  const { controller } = pasteFixture(() => '');
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  await withClipboard('', async () => {
    await assert.rejects(controller.execute('paste', { tabId: 7, ref: snapshot.elements[1].ref }), /CLIPBOARD_EMPTY/);
  });
});

test('chrome_paste reports a hidden page instead of waiting on input that would be dropped', async () => {
  const { controller, calls } = pasteFixture(() => '', {
    'Runtime.evaluate': params => (params.expression === 'document.visibilityState' ? { result: { value: 'hidden' } } : { result: { value: true } }),
  });
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  calls.length = 0;
  await withClipboard('tok-secret-123', async () => {
    await assert.rejects(controller.execute('paste', { tabId: 7, ref: snapshot.elements[1].ref }), /PAGE_HIDDEN/);
  });
  assert.ok(!calls.some(([method]) => method.startsWith('Input.')), 'no input is sent to a hidden page');
});

test('chrome_paste is a tool with tabId and ref, and rejects the fill-only text argument', () => {
  const tool = TOOLS.find(entry => entry.name === 'chrome_paste');
  assert.ok(tool);
  assert.deepEqual(Object.keys(tool.parameters.properties), ['tabId', 'ref', 'observe']);
  validateArgs('chrome_paste', { tabId: 7, ref: 't1-e1' });
  assert.throws(() => validateArgs('chrome_paste', { tabId: 7, ref: 't1-e1', text: 'secret' }), /text/);
});

test('privacy window covers clipboard echoes without changing references or response IDs', async () => {
  const { controller } = pasteFixture(() => 'private-probe');
  await controller.execute('claim', { tabId: 7 });
  const state = controller.attached.get(7);
  const snap = await controller.execute('snapshot', { tabId: 7, maxElements: 1, baselineId: 'new' });
  assert.ok(state.snapshot);
  const ref = snap.elements[0].ref;
  await withClipboard('private-probe', () => controller.execute('paste', { tabId: 7, ref }));
  assert.ok(!state.snapshot && !state.axBaseline && state.refs.has(ref));
  const secret = 'private-probe';
  const result = controller.redactResult(7, 'batch', { results: [{ action: 'click', ref: secret,
    expectation: { requestId: secret, url: '/' + secret, body: secret, before: secret, after: secret } }] });
  assert.equal(result.results[0].ref, secret);
  const { requestId, ...echo } = result.results[0].expectation;
  assert.equal(requestId, secret);
  assert.doesNotMatch(JSON.stringify(echo), /private-probe/);
  controller.perform = async () => { throw new Error('WAIT_TIMEOUT: ' + secret); };
  await assert.rejects(controller.execute('wait', { tabId: 7, text: 'x' }), e => !e.message.includes(secret) && e.failure.code === 'WAIT_TIMEOUT');
});

test('private response, headers, tab titles and dialogs are masked per attachment', async () => {
  const secret = 'sample-private';
  const { controller, api, listeners } = fixture({ 'Network.getResponseBody': () => ({ body: 'x'.repeat(19997) + secret }) });
  await controller.execute('claim', { tabId: 7 });
  controller.rememberSecret(7, secret);
  const url = 'https://example.org/' + secret;
  api.tabs.query = async () => [7, 8].map(id => ({ id, title: secret, url }));
  const { tabs } = await controller.execute('tabs', {});
  assert.equal(tabs[0].title, '••••');
  assert.equal(tabs[1].title, secret);
  const pending = controller.execute('wait_response', { tabId: 7, status: 200, includeBody: true, timeoutMs: 1000 });
  await new Promise(resolve => setImmediate(resolve));
  const emit = (event, params) => listeners.event({ tabId: 7 }, event, { requestId: 'r1', ...params });
  emit('Network.requestWillBeSent', { request: { url, method: 'GET', headers: { 'x-label': secret } } });
  emit('Network.responseReceived', { response: { url, status: 200, mimeType: 'text/plain', headers: { 'x-label': secret } } });
  emit('Network.loadingFinished');
  const response = await pending;
  assert.equal(response.text, 'x'.repeat(19997));
  assert.equal(response.requestId, 'r1');
  assert.ok(!response.url.includes(secret));
  emit('Page.javascriptDialogOpening', { type: 'prompt', message: secret, defaultPrompt: secret });
  const { requests, logs, dialog } = controller.attached.get(7);
  assert.doesNotMatch(JSON.stringify({ requests: [...requests.values()], logs, dialog }), /sample-private/);
  assert.equal(dialog.message, '••••');
});

test('worker refuses oversized clipboard before input', async () => {
  const { controller, calls } = pasteFixture(() => '');
  await controller.execute('claim', { tabId: 7 });
  const ref = (await controller.execute('snapshot', { tabId: 7 })).elements[1].ref;
  await assert.rejects(withClipboard('x'.repeat(65537), () => controller.execute('paste', { tabId: 7, ref })), /CLIPBOARD_TOO_LARGE/);
  assert.ok(!calls.some(([m]) => m.startsWith('Input.')));
});

test('private values deduplicate, prefer long matches, reject overflow and clear on detach', async () => {
  const { controller } = fixture();
  await controller.execute('claim', { tabId: 7 });
  const state = controller.attached.get(7);
  for (const text of ['echo', 'echo', 'echo-long', '42']) controller.rememberSecret(7, text);
  assert.equal(controller.secretMask(7)('echo-long 42'), '•••• ••');
  assert.equal(state.secrets.length, 3);
  for (let i = 0; i < 13; i++) controller.rememberSecret(7, 'sample-' + i);
  assert.throws(() => controller.rememberSecret(7, 'new-value'), /PRIVATE_INPUT_LIMIT/);
  assert.equal(controller.secretMask(7)('echo'), '••••');
  await controller.execute('release', { tabId: 7 });
  assert.ok(!state.secrets && !state.secretTimer);
});

test('a cached page stays masked after expiry without changing the re-binding label', async () => {
  const { controller } = fixture();
  await controller.execute('claim', { tabId: 7 });
  controller.rememberSecret(7, 'Password');
  const first = await controller.execute('snapshot', { tabId: 7, maxElements: 1 });
  const state = controller.attached.get(7);
  state.secrets[0].expires = Date.now() - 1;
  const next = await controller.execute('snapshot', { tabId: 7, snapshotId: first.snapshotId, offset: first.nextOffset });
  assert.equal(next.elements[0].name, '••••');
  assert.equal(state.refs.get(next.elements[0].ref).name, 'Password');
});

test('observation only reads frame content when main entries leave room and never issues refs', async () => {
  const nodes = Array.from({ length: 200 }, (_, i) => ({ role: { value: 'button' }, name: { value: `Item ${i}` }, backendDOMNodeId: i + 1 }));
  const { controller, calls } = fixture({
    'Accessibility.getFullAXTree': () => ({ nodes }),
    'Page.getFrameTree': () => ({ frameTree: { frame: { id: 'main' }, childFrames: [{ frame: { id: 'child', url: 'https://example.com/embed' } }] } }),
    'Page.createIsolatedWorld': () => ({ executionContextId: 7 }),
    'Runtime.evaluate': frameWorld(['First', 'Second']),
  });
  await controller.execute('claim', { tabId: 7 });
  const signal = new AbortController().signal;
  await controller.observeDiff(7, signal);
  assert.ok(!calls.some(([method]) => method === 'Page.createIsolatedWorld'));
  nodes.pop();
  const diff = await controller.observeDiff(7, signal);
  assert.deepEqual(diff.lines, ['+ button "First"', '- button "Item 199"']);
  assert.equal(controller.attached.get(7).refs.size, 0);
});

test('snapshot and find expose the same allowed properties, not raw input values', async () => {
  const nodes = [{ role: { value: 'checkbox' }, backendDOMNodeId: 10, name: { value: 'News' },
    properties: [{ name: 'checked', value: { value: 'mixed' } }, { name: 'disabled', value: { value: false } },
      { name: 'value', value: { value: 'private' } }] }];
  const { controller } = fixture({ 'Accessibility.getFullAXTree': () => ({ nodes }) });
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  const found = await controller.execute('find', { tabId: 7, name: 'news', maxResults: 1 });
  for (const result of [snapshot, found]) {
    assert.equal(result.truncated, false);
    const [{ ref, ...entry }] = result.elements;
    assert.ok(controller.attached.get(7).refs.has(ref));
    assert.deepEqual(entry, { role: 'checkbox', name: 'News', checked: 'mixed', disabled: false });
  }
  const empty = await controller.execute('find', { tabId: 7, name: 'missing' });
  assert.equal(empty.matched, 0);
  assert.deepEqual(empty.elements, []);
});

test('observation preserves pagination and find refs but never restores them after navigation', async () => {
  let navigate = false;
  const nodes = Array.from({ length: 250 }, (_, i) => ({ role: { value: 'button' }, name: { value: `Item ${i}` }, backendDOMNodeId: i + 1 }));
  const { controller, listeners } = fixture({ 'Accessibility.getFullAXTree': () => {
    if (navigate) listeners.event({ tabId: 7 }, 'DOM.documentUpdated', {});
    return { nodes };
  } });
  await controller.execute('claim', { tabId: 7 });
  const first = await controller.execute('snapshot', { tabId: 7, maxElements: 1 });
  const found = await controller.execute('find', { tabId: 7, role: 'button', maxResults: 1 });
  const state = controller.attached.get(7);
  const signal = new AbortController().signal;
  assert.equal((await controller.observeDiff(7, signal)).elements, 200);
  assert.equal(found.elements[0].ref, first.elements[0].ref);
  assert.equal(state.refs.size, 1);
  const next = await controller.execute('snapshot', { tabId: 7, snapshotId: first.snapshotId, offset: 1 });
  assert.equal(next.elements[0].name, 'Item 1');
  const revision = state.revision;
  navigate = true;
  await assert.rejects(controller.observeDiff(7, signal), /PAGE_CHANGED/);
  assert.equal(state.revision, revision + 1);
  assert.equal(state.refs.size, 0);
  assert.equal(state.snapshot, null);
});

test('find counts all matches, evicts only returned refs and masks secrets in find and diff', async () => {
  const nodes = Array.from({ length: 10000 }, (_, i) => ({ role: { value: 'button' }, name: { value: `Item ${i}` }, backendDOMNodeId: i + 1 }));
  const { controller } = fixture({ 'Accessibility.getFullAXTree': () => ({ nodes }) });
  await controller.execute('claim', { tabId: 7 });
  const state = controller.attached.get(7);
  const old = Array.from({ length: 5000 }, (_, i) => state.refs.issue({ backendNodeId: 20000 + i }, undefined, true));
  const signal = new AbortController().signal;
  await controller.observeDiff(7, signal);
  controller.rememberSecret(7, 'hidden-word');
  nodes[0].name.value = 'hidden-word';
  const found = await controller.execute('find', { tabId: 7, role: 'BUTTON', maxResults: 2 });
  assert.equal(found.matched, 10000);
  assert.equal(found.truncated, true);
  assert.deepEqual(found.elements.map(e => e.name), ['••••', 'Item 1']);
  assert.equal(state.refs.size, 5000);
  assert.equal(state.refs.has(old[2]), true);
  assert.equal(state.refs.has(old[1]), false);
  assert.notEqual(state.refs.issue({ backendNodeId: 20001 }, undefined, true), old[1]);
  const diff = await controller.observeDiff(7, signal);
  assert.equal(diff.added, 1);
  assert.doesNotMatch(JSON.stringify(diff), /hidden-word/);
});

test('observe diff reports a baseline first and then only what changed', async () => {
  const { controller } = fixture();
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  const ref = snapshot.elements[0].ref;
  const first = await controller.execute('click', { tabId: 7, ref, mode: 'trusted', observe: 'diff' });
  assert.equal(first.observed.obs, 'baseline');
  const second = await controller.execute('click', { tabId: 7, ref, mode: 'trusted', observe: 'diff' });
  assert.equal(second.observed.obs, 'unchanged');
});

test('batch validates all steps before input and cannot switch tabs through arguments', async () => {
  const { controller, calls } = fixture();
  await controller.execute('claim', { tabId: 7 });
  const key = { action: 'key', args: { key: 'Tab' } };
  for (const invalid of [
    { action: 'key', args: { tabId: 8, key: 'Tab' } },
    { action: 'key', args: { key: 'unknown+Tab' } },
    { action: 'fill', args: { text: 'missing ref' } },
    { action: 'assert', args: { text: 'a', selector: 'b' } },
    { action: 'click', args: { ref: 'r', expect: {} } },
    { action: 'wait_response', args: {} },
    { ...key, when: false },
  ]) {
    await assert.rejects(controller.execute('batch', { tabId: 7, steps: [key, invalid] }), /step 1|steps\[1\]/);
    assert.ok(!calls.some(([method]) => method.startsWith('Input.')));
  }
});

test('batch holds input lock only for input and stops on partial form results', async () => {
  const { controller } = fixture();
  await controller.execute('claim', { tabId: 7 });
  let locked = false;
  const seen = [];
  const perform = controller.perform.bind(controller);
  controller.perform = async (action, ...rest) => {
    if (action === 'batch') return perform(action, ...rest);
    seen.push([action, locked]);
    return { completed: action !== 'fill_many' };
  };
  const key = { action: 'key', args: { key: 'Tab' } };
  const result = await controller.execute('batch', { tabId: 7, steps: [key,
    { action: 'assert', args: { text: 'ready' } },
    { action: 'fill_many', args: { fields: [{ ref: 'r', text: 'x' }] } }, key] }, undefined,
  { async withInput(work) { locked = true; try { return await work(); } finally { locked = false; } } });
  assert.deepEqual(seen, [['key', true], ['assert', false], ['fill_many', false]]);
  assert.equal(result.completed, false);
  assert.equal(result.stoppedAt, 2);
});

test('batch honors click verification and preserves uncertain prior writes on later failure', async () => {
  const { controller } = fixture();
  await controller.execute('claim', { tabId: 7 });
  let clicks = 0;
  controller.clickWithExpectation = async () => { clicks++; return { expectation: { matched: true } }; };
  const click = { action: 'click', args: { ref: 'r', expect: { change: { selector: '#result' } } } };
  await assert.rejects(controller.execute('batch', { tabId: 7, steps: [click, { action: 'fill', args: { ref: 'missing', text: 'x' } }, click] }),
    error => /step 1/.test(error.message) && error.failure.retry === 'inspect' && error.failure.actionSent !== false);
  assert.equal(clicks, 1);
});

test('local plan skips missing conditions and accepts only one exact main-frame target before action', async () => {
  const button = (id, name) => ({ backendDOMNodeId: id, role: { value: 'button' }, name: { value: name } });
  const nodes = Array.from({ length: 60 }, (_, i) => button(i + 1, 'Save as'));
  nodes.push(button(61, 'Save'));
  const { controller } = fixture({
    'Runtime.evaluate': p => ({ result: { value: p.expression.includes('location.href') ? 'doc' : !p.expression.includes('missing') } }),
    'Accessibility.getFullAXTree': () => ({ nodes }),
  });
  await controller.execute('claim', { tabId: 7 });
  const clicked = [];
  const perform = controller.perform.bind(controller);
  controller.perform = async (action, args, ...rest) => {
    if (action !== 'click') return perform(action, args, ...rest);
    clicked.push(controller.attached.get(7).refs.get(args.ref).backendNodeId);
    return { tabId: 7 };
  };
  const click = { action: 'click', target: { role: 'button', name: 'Save' } };
  const run = () => controller.execute('batch', { tabId: 7, plan: true, steps: [{ ...click, when: { text: 'missing' } }, click] });
  const result = await run();
  assert.equal(result.results[0].skipped, true);
  assert.deepEqual(clicked, [61]);
  nodes.push(button(62, 'Save'));
  await assert.rejects(run(), /PLAN_TARGET/);
  nodes.pop();
  nodes[60].frameId = 'child';
  await assert.rejects(run(), /PLAN_TARGET/);
  nodes.pop();
  await assert.rejects(run(), /PLAN_TARGET/);
  assert.deepEqual(clicked, [61]);
});

test('batch stops at the step that navigated', async () => {
  let token = 'A';
  const { controller } = fixture({
    'Runtime.evaluate': params => ({ result: { value: String(params.expression).includes('location.href') ? token : true } }),
    'Input.dispatchKeyEvent': () => { token = 'B'; return {}; },
  });
  await controller.execute('claim', { tabId: 7 });
  const result = await controller.execute('batch', {
    tabId: 7,
    steps: [{ action: 'key', args: { key: 'Tab' } }, { action: 'key', args: { key: 'Tab' } }],
  });
  assert.equal(result.completed, false);
  assert.equal(result.stopped, 'navigated');
  assert.equal(result.stoppedAt, 1);
  assert.equal(result.results.length, 1);
});

test('handoff blocks other actions until the user presses its banner button', async () => {
  const { controller } = fixture({ 'Runtime.evaluate': () => ({ result: { value: true } }) });
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  const ref = snapshot.elements[0].ref;
  const running = controller.execute('handoff', { tabId: 7, reason: 'log in with 2FA', focus: false, timeoutSec: 10 });
  await new Promise(resolve => setTimeout(resolve, 20));
  await assert.rejects(controller.execute('click', { tabId: 7, ref, mode: 'trusted' }), /HANDOFF_ACTIVE/);
  const result = await running;
  assert.equal(result.done, true);
  const after = await controller.execute('click', { tabId: 7, ref, mode: 'trusted' });
  assert.equal(after.completed, true);
});

test('handoff banner shows a full 300-unit reason with quotes, backslashes and newlines', async t => {
  const reason = `${'a"b\\c\nd'.repeat(25)}${'x'.repeat(125)}`;
  assert.equal(reason.length, 300);
  const appended = [];
  const clickListeners = [];
  const makeElement = tagName => ({
    tagName,
    id: '',
    textContent: '',
    style: {},
    attributes: {},
    children: [],
    setAttribute(name, value) { this.attributes[name] = value; },
    addEventListener(type, listener) { if (type === 'click') clickListeners.push(listener); },
    append(...nodes) { this.children.push(...nodes); },
    remove() {
      const at = appended.indexOf(this);
      if (at >= 0) appended.splice(at, 1);
    },
  });
  const page = {
    createElement: makeElement,
    getElementById: id => appended.find(element => element.id === id) ?? null,
    body: { append: element => appended.push(element) },
    documentElement: { append: element => appended.push(element) },
  };
  const view = {};
  const { controller } = fixture({
    'Runtime.evaluate': params => ({
      result: { value: new Function('document', 'window', `return ${params.expression}`)(page, view) },
    }),
  });
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  await controller.execute('claim', { tabId: 7 });
  const running = controller.execute('handoff', { tabId: 7, reason, focus: false, timeoutSec: 10 });
  await flushWait();
  const box = appended.find(element => element.id === '__dsh_handoff__');
  if (clickListeners.length) clickListeners[0]();
  else view.__dshHandoffDone = true;
  t.mock.timers.tick(500);
  await flushWait();
  const result = await running;
  assert.equal(result.done, true);
  assert.equal(box?.id, '__dsh_handoff__');
  assert.equal(box?.textContent, reason);
});

test('a protected origin asks the user once and then allows the action', async () => {
  const { controller, calls } = fixture();
  await controller.execute('claim', { tabId: 7 });
  const { origins } = await controller.execute('protect', { tabId: 7, action: 'add', url: 'https://example.com/secret' });
  assert.deepEqual(origins, ['https://example.com']);
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  const ref = snapshot.elements[0].ref;
  await assert.rejects(controller.execute('click', { tabId: 7, ref, mode: 'trusted' }), /PROTECTED_SITE_CONFIRM/);
  assert.ok(calls.some(([name, options]) => name === 'windows.create' && String(options.url).includes('confirm.html')));
  const nonce = [...controller.pendingProtections.keys()][0];
  await controller.resolveProtection(nonce, true);
  const allowed = await controller.execute('click', { tabId: 7, ref, mode: 'trusted' });
  assert.equal(allowed.completed, true);
});

test('the emergency pause rejects page changes until resumed', async () => {
  const { controller } = fixture();
  await controller.execute('claim', { tabId: 7 });
  const snapshot = await controller.execute('snapshot', { tabId: 7 });
  const ref = snapshot.elements[0].ref;
  controller.setPaused(true, 'shortcut');
  await assert.rejects(controller.execute('click', { tabId: 7, ref, mode: 'trusted' }), /PAUSED/);
  await controller.execute('protect', { tabId: 7, action: 'resume' });
  const resumed = await controller.execute('click', { tabId: 7, ref, mode: 'trusted' });
  assert.equal(resumed.completed, true);
});

test('remembered secrets are masked in network and snapshot output', async () => {
  const { controller } = fixture();
  await controller.execute('claim', { tabId: 7 });
  controller.rememberSecret(7, 'hunter2-secret');
  const snapshot = controller.redactResult(7, 'snapshot', { content: 'token hunter2-secret here', elements: [{ ref: 'a', name: 'hunter2-secret' }] });
  assert.equal(snapshot.content, 'token •••• here');
  assert.equal(snapshot.elements[0].name, '••••');
  const network = controller.redactResult(7, 'network', { text: 'value=hunter2-secret' });
  assert.equal(network.text, 'value=••••');
});

test('diffEntries falls back to role and name when a snapshot renumbers refs', () => {
  const { controller } = fixture();
  const diff = controller.diffEntries(
    [{ ref: 'e1', role: 'button', name: 'Save' }, { ref: 'e2', role: 'textbox', name: 'Query' }],
    [{ ref: 'e9', role: 'button', name: 'Save' }, { ref: 'e10', role: 'button', name: 'Cancel' }],
  );
  assert.equal(diff.added, 1);
  assert.equal(diff.removed, 1);
  assert.equal(diff.updated, 0);
  assert.deepEqual(diff.lines, ['+ button "Cancel"', '- textbox "Query"']);
});

test('viewport clicks are exclusive, bounded and trusted without an AX ref', async () => {
  const { controller, calls } = fixture({ 'Page.getLayoutMetrics': () => ({ cssVisualViewport: { clientWidth: 50, clientHeight: 30 } }) });
  await controller.execute('claim', { tabId: 7 });
  for (const args of [{}, { x: 1 }, { y: 1 }, { x: 0, y: 0, ref: 'r1' }, { x: -1, y: 0 }, { x: 50, y: 1 }, { x: 0, y: 30 }]) {
    await assert.rejects(controller.execute('click', { tabId: 7, ...args }), /ARGUMENT/);
  }
  await controller.execute('click', { tabId: 7, x: 0, y: 5.5, waitForNewTab: false });
  const events = calls.filter(([method]) => method === 'Input.dispatchMouseEvent').map(([, p]) => [p.type, p.x, p.y]);
  assert.deepEqual(events, ['mouseMoved', 'mousePressed', 'mouseReleased'].map(t => [t, 0, 5.5]));
  assert.ok(!calls.some(([method]) => method === 'DOM.resolveNode'));
});

test('Base target sends only the claimed Feishu route without unrelated query parameters', async () => {
  const { controller, api } = fixture();
  await controller.execute('claim', { tabId: 7 });
  await assert.rejects(controller.execute('bitable_target', { tabId: 7 }), /BITABLE_TARGET/);
  api.tabs.get = async () => ({ id: 7, url: 'https://team.feishu.cn/wiki/abc?foo=1&table=tbl1&view=vew1#private' });
  assert.deepEqual(await controller.execute('bitable_target', { tabId: 7 }), { url: 'https://team.feishu.cn/wiki/abc?table=tbl1&view=vew1' });
});
