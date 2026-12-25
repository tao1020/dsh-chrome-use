import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// Render the real settings bundle with a tiny React-shaped stub so section
// order is checked without a browser.
function translateFrom(dict, key, params = {}) {
  const template = dict?.[key] ?? key;
  return template.replace(/\{(\w+)\}/g, (match, name) => name in params ? String(params[name]) : match);
}

function loadClient(status, locale = 'zh') {
  let hook = 0;
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat() }),
    useState: (initial) => {
      const index = hook++;
      if (index === 0) return [{ loading: false, value: status }, () => {}];
      return [typeof initial === 'function' ? initial() : initial, () => {}];
    },
    useEffect: () => {},
    useRef: (initial) => ({ current: initial }),
  };
  let entry;
  vm.runInNewContext(readFileSync(new URL('../src/client.js', import.meta.url), 'utf8'), {
    window: { __ModuleLoader__: { load: value => { entry = value; } } },
  });
  const plugin = entry.factory(() => React);
  const registrations = [];
  let dictionaries;
  const t = (key, params) => translateFrom(dictionaries?.[locale], key, params);
  const ctx = {
    effect(fn) { fn(); },
    locale: {
      register(_ns, dicts) { dictionaries = dicts; return () => {}; },
      bind() { return t; },
    },
    remote: {
      $mount: () => Promise.resolve(() => {}),
      chromeUseStatus: {
        read: async () => ({ ok: true, value: status }),
        pair: async () => ({ ok: true, value: { code: '12345678', port: 18791, expiresInSeconds: 120, instructions: '' } }),
      },
    },
    inject: (deps, fn) => fn(ctx),
    slots: {
      inject: (name, fn) => fn(),
      register: (spec, component) => { registrations.push({ spec, component }); },
    },
  };
  plugin.apply(ctx);
  return {
    registrations,
    t,
    render(component, props = {}) {
      hook = 0;
      return component({ read: () => Promise.resolve(), pair: () => Promise.resolve(), t, ...props });
    },
  };
}

function collect(tree) {
  const headings = [];
  const sections = [];
  const steps = [];
  const classes = new Set();
  (function visit(node) {
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (!node || typeof node !== 'object') return;
    // Local layout components are plain functions: render them so the walker
    // sees the markup they hand back instead of stopping at the element type.
    if (typeof node.type === 'function') {
      visit(node.type({ ...node.props, children: node.children }));
      return;
    }
    if (typeof node.props.className === 'string') for (const name of node.props.className.split(/\s+/)) {
      if (name) classes.add(name);
    }
    if (node.props['data-section']) sections.push(node.props['data-section']);
    if (node.props.className === 'dcu-step') steps.push(node.children.join(''));
    if (node.type === 'h3') headings.push(node.children.join(''));
    node.children.forEach(visit);
  })(tree);
  return { headings, sections, steps, classes };
}

function headingsFor(status, locale = 'zh') {
  const { registrations, t, render } = loadClient(status, locale);
  const registration = registrations.find((entry) => entry.spec.name === 'settings.section');
  return {
    ...collect(render(registration.component, registration.spec.inject())),
    locale: registration?.spec.locale,
  };
}

test('settings lead with install and pairing until Chrome is connected', () => {
  const page = headingsFor({ connected: false, extensionVersion: null, tabCount: 0 });
  assert.deepEqual(page.headings, ['安装 Chrome 扩展', '配对 Chrome 扩展', '连接状态', '版本更新']);
  assert.deepEqual(page.sections, ['install', 'pair', 'status', 'update']);
  assert.deepEqual(page.steps, ['1', '2'], 'the two onboarding steps are numbered');
  assert.equal(page.locale, 'dsh-chrome-use', 'the settings slot opts into the locale seat');
});

test('settings put the connection status first after Chrome connects', () => {
  const page = headingsFor({ connected: true, extensionVersion: '0.1.7', tabCount: 2 });
  assert.deepEqual(page.headings, ['连接状态', '安装 Chrome 扩展', '版本更新']);
  assert.deepEqual(page.sections, ['status', 'install', 'update']);
  assert.deepEqual(page.steps, [], 'a connected page is not a walkthrough');
});

test('settings headings follow the active English locale', () => {
  const page = headingsFor({ connected: false, extensionVersion: null, tabCount: 0 }, 'en');
  assert.deepEqual(page.headings, ['Install the Chrome extension', 'Pair the Chrome extension', 'Connection status', 'Updates']);
  const connected = headingsFor({ connected: true, extensionVersion: '0.1.7', tabCount: 2 }, 'en');
  assert.deepEqual(connected.headings, ['Connection status', 'Install the Chrome extension', 'Updates']);
});

test('official plugin manager renders the same settings through the bundle config slot', () => {
  const { registrations, t, render } = loadClient({ connected: true, extensionVersion: '0.31.1', tabCount: 2 });
  assert.deepEqual(registrations.map((entry) => entry.spec.name).sort(), ['plugins.bundle.config', 'settings.section']);
  assert.equal(registrations.some((entry) => entry.spec.name === 'plugins.bundle.settings'), false);
  const bundle = registrations.find((entry) => entry.spec.name === 'plugins.bundle.config');
  assert.equal(bundle.spec.key, 'dsh-chrome-use');
  assert.equal(bundle.spec.locale, 'dsh-chrome-use');
  const injected = bundle.spec.inject();
  assert.deepEqual(Object.keys(injected).sort(), ['pair', 'read']);
  assert.equal(render(bundle.component, { view: 'summary', ...injected }), null);
  assert.equal(bundle.component({ view: 'page' }), null, 'missing injected operations render nothing');
  const page = collect(render(bundle.component, { view: 'page', ...injected }));
  assert.deepEqual(page.sections, ['status', 'install', 'update']);
  assert.deepEqual(page.headings, ['连接状态', '安装 Chrome 扩展', '版本更新']);
  assert.equal(page.classes.has('dcu-head'), false, 'embedded settings do not repeat the plugin header');
  assert.equal(page.classes.has('dcu-embedded'), true);
});
