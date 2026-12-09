import test from 'node:test';
import assert from 'node:assert/strict';
import { MARKDOWN_FN, TEXT_EXPRESSION } from '../extension/page-content.js';

test('page expressions parse as standalone JavaScript', () => {
  assert.doesNotThrow(() => new Function(`return (${MARKDOWN_FN})`));
  assert.doesNotThrow(() => new Function(`return ${TEXT_EXPRESSION}`));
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
