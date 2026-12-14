import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import vm from 'node:vm';

async function readJson(path) {
  return JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8'));
}

test('extension manifests and locale catalogs stay bilingual and complete', async () => {
  const manifest = await readJson('../extension/manifest.json');
  const en = await readJson('../extension/_locales/en/messages.json');
  const zh = await readJson('../extension/_locales/zh_CN/messages.json');
  assert.equal(manifest.default_locale, 'en');
  assert.equal(manifest.description, '__MSG_extDescription__');
  assert.ok(en.extDescription?.message);
  assert.ok(zh.extDescription?.message);
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort());

  for (const page of ['popup.html', 'confirm.html']) {
    const html = await readFile(new URL(`../extension/${page}`, import.meta.url), 'utf8');
    const keys = [...html.matchAll(/data-i18n(?:-[a-z-]+)?="([^"]+)"/g)].map(match => match[1]);
    assert.ok(keys.length > 0, `${page} declares translated text`);
    for (const key of keys) {
      assert.ok(en[key], `${page} key ${key} exists in en`);
      assert.ok(zh[key], `${page} key ${key} exists in zh_CN`);
    }
  }

  const scripts = ['popup.js', 'popup-state.js', 'confirm.js', 'tab-reference.js', 'controller.js'];
  for (const script of scripts) {
    const source = await readFile(new URL(`../extension/${script}`, import.meta.url), 'utf8');
    for (const match of source.matchAll(/(?<![\w$])t\('([A-Za-z0-9]+)'/g)) {
      assert.ok(en[match[1]], `${script} key ${match[1]} exists in en`);
      assert.ok(zh[match[1]], `${script} key ${match[1]} exists in zh_CN`);
    }
  }
});

test('DSH client dictionaries have identical keys and cover every t() call', async () => {
  const bundle = await readFile(new URL('../src/client.js', import.meta.url), 'utf8');
  let entry;
  vm.runInNewContext(bundle, { window: { __ModuleLoader__: { load: value => { entry = value; } } } });
  const React = { createElement: () => null, useState: () => [{}, () => {}], useEffect() {}, useRef: initial => ({ current: initial }) };
  const plugin = entry.factory(() => React);
  let dictionaries;
  const ctx = {
    effect(fn) { fn(); },
    locale: { register(_ns, dicts) { dictionaries = dicts; return () => {}; }, bind() { return key => key; } },
    remote: { $mount: async () => () => {}, chromeUseStatus: { read: async () => ({}), pair: async () => ({}) } },
    inject(_deps, fn) { fn(ctx); },
    slots: { inject() {}, register() {} },
  };
  plugin.apply(ctx);
  assert.deepEqual(Object.keys(dictionaries.zh).sort(), Object.keys(dictionaries.en).sort());
  for (const match of bundle.matchAll(/(?<![\w$])t\('([A-Za-z0-9]+)'/g)) {
    assert.ok(dictionaries.zh[match[1]], `bundle key ${match[1]} exists in zh`);
    assert.ok(dictionaries.en[match[1]], `bundle key ${match[1]} exists in en`);
  }
});

test('extension package copies nested locale directories', async () => {
  const source = await readFile(new URL('../scripts/package.mjs', import.meta.url), 'utf8');
  assert.match(source, /cp\('extension', 'dist\/extension', \{ recursive: true \}\)/);
  const entries = await readdir(new URL('../extension/_locales', import.meta.url));
  assert.deepEqual(entries.sort(), ['en', 'zh_CN']);
});
