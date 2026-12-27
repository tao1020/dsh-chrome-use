import test from 'node:test';
import assert from 'node:assert/strict';
import { DEEP_SELECTOR_HELPER, MARKDOWN_FN, textExpression } from '../extension/page-content.js';

test('deep selectors reach nested open roots after first-level matches', () => {
  const { queryDeep, queryDeepAll } = new Function(`${DEEP_SELECTOR_HELPER} return { queryDeep, queryDeepAll };`)();
  const root = (...nodes) => ({
    querySelectorAll(selector) { return nodes.filter(node => selector === '*' || node.id === selector || selector === '.item' && node.id); },
    querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; },
  });
  const nested = { id: '#nested' }, shallow = { id: '#shallow' };
  const page = root({ shadowRoot: root({ shadowRoot: root(nested) }) }, { shadowRoot: root(shallow) });
  assert.equal(queryDeep(page, '#nested', false), null);
  assert.equal(queryDeep(page, '.item'), shallow);
  assert.equal(queryDeep(page, '#nested'), nested);
  assert.deepEqual(queryDeepAll(page, '.item'), [shallow, nested]);
  assert.deepEqual(queryDeepAll(page, '.item', 1), [shallow]);
  assert.deepEqual(queryDeepAll(page, '.item', 2, false), []);
});

test('limited selectors stop iterating at the last unique match, including in shadow roots', () => {
  const query = new Function(`${DEEP_SELECTOR_HELPER} return queryDeepAll;`)();
  const a = {}, b = {};
  let visits = 0;
  const items = { *querySelectorAll() {
    for (const item of [a, a, b, {}]) { visits++; yield item; }
  } };
  assert.deepEqual(query(items, '.item', 2), [a, b]);
  assert.equal(visits, 3);
  const root = { querySelectorAll: selector => selector === '*' ? [{ shadowRoot: items }] : [a] };
  assert.deepEqual(query(root, '.item', 2), [a, b]);
  assert.equal(visits, 6);
});

test('page expressions parse as standalone JavaScript', () => {
  assert.doesNotThrow(() => new Function(`return (${MARKDOWN_FN})`));
  assert.doesNotThrow(() => new Function(`return ${textExpression(100001)}`));
});

test('Markdown rendering covers headings, links, lists and buttons', () => {
  const element = (tagName, childNodes = [], attrs = {}) => ({
    nodeType: 1, tagName, childNodes,
    getAttribute: name => attrs[name] ?? null,
    get innerText() { return childNodes.map(node => node.nodeValue ?? '').join(''); },
  });
  const text = value => ({ nodeType: 3, nodeValue: value });
  const body = element('BODY', [
    element('H1', [text('Title')]),
    element('P', [text('Read '), element('A', [text('docs')], { href: '/docs' })]),
    element('UL', [element('LI', [text('one')]), element('LI', [text('two')])]),
    element('BUTTON', [text('Save')]),
    { ...element('INPUT', [], { 'aria-label': 'Password' }), type: 'password', value: 'fixture-secret' },
    { ...element('INPUT'), type: 'password', value: 'unlabelled-fixture-secret' },
    element('SCRIPT', [text('ignored()')]),
  ]);
  globalThis.document = { body };
  globalThis.location = { href: 'https://example.com/page' };
  globalThis.getComputedStyle = () => ({ display: 'block', visibility: 'visible', opacity: '1' });
  try {
    const markdown = new Function(`return (${MARKDOWN_FN})()`)();
    assert.match(markdown, /^# Title/);
    assert.match(markdown, /\[docs\]\(https:\/\/example\.com\/docs\)/);
    assert.match(markdown, /- one/);
    assert.match(markdown, /\[button: Save\]/);
    assert.match(markdown, /\[input\(password\): Password\]/);
    assert.ok(!markdown.includes('fixture-secret'));
    assert.ok(!markdown.includes('ignored()'));
  } finally {
    delete globalThis.document; delete globalThis.location; delete globalThis.getComputedStyle;
  }
});

test('Markdown stops traversing after the requested prefix', () => {
  const longText = { nodeType: 3, nodeValue: 'long content '.repeat(2000) };
  const untouched = { get nodeType() { throw new Error('content after the prefix was read'); } };
  const body = { nodeType: 1, tagName: 'BODY', childNodes: [longText, untouched] };
  const render = new Function(`return (${MARKDOWN_FN})`)();
  const summary = render(body, 100, true);
  assert.equal(summary.value, longText.nodeValue.slice(0, 100));
  assert.equal(summary.truncated, true);
  assert.equal(summary.charsExact, false);
});

test('Markdown keeps paragraph breaks across empty, inline and newline-only fragments', () => {
  const render = new Function(`return (${MARKDOWN_FN})`)();
  const text = nodeValue => ({ nodeType: 3, nodeValue });
  const el = (tagName, ...childNodes) => ({ nodeType: 1, tagName, childNodes });
  const body = el('BODY', text('first'), el('BR'), el('SCRIPT'), el('BR'), el('BR'),
    el('SPAN', text('\n\nsecond\n')), el('BR'), el('P', text('third')), text('last'));
  const expected = 'first\n\nsecond\n\nthird\n\nlast';
  assert.deepEqual(render(body, expected.length, true), { value: expected, chars: expected.length, truncated: false });
  const rows = Array.from({ length: 8000 }, (_, i) => el('P', text(`第 ${i} 段😀`)));
  assert.equal(render(el('BODY', ...rows), 1000000, true, true).value,
    rows.map(row => row.childNodes[0].nodeValue).join('\n\n'));
});
