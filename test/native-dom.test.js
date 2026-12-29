import assert from 'node:assert/strict';
import test from 'node:test';
import { diffDom, extractDomText } from '../src/diagnostics-report.js';
import { nativeCore } from '../src/native.js';

const core = nativeCore();
if (process.env.DSH_CHROME_USE_REQUIRE_RUST === '1') assert.equal(typeof core?.diffDom, 'function');

function compare(before, after, cap) {
  const actual = diffDom(before, after, cap);
  const previous = process.env.DSH_CHROME_USE_DISABLE_RUST;
  process.env.DSH_CHROME_USE_DISABLE_RUST = '1';
  try {
    assert.deepEqual(actual, diffDom(before, after, cap));
  } finally {
    if (previous === undefined) delete process.env.DSH_CHROME_USE_DISABLE_RUST;
    else process.env.DSH_CHROME_USE_DISABLE_RUST = previous;
  }
  return actual;
}

const pad = '<li>same</li>'.repeat(2000) + '\n';
test('DOM: assertion text retains all UTF-16 units, decodes one layer, and tolerates clipped tags', () => {
  const mixed = '<br/> \0\ud800 &nbsp; &#X27; &LT;em&GT; &#39; &QUOT; &amp;lt; \u2028\u0085𠮷\uFEFF';
  assert.equal(extractDomText(mixed), '\0\ud800 \' <em> \' " &lt; \u0085𠮷');
  const unicode = Array.from({ length: 65536 }, (_, i) => String.fromCharCode(i)).join('');
  const cases = ['', '<br>', '&amp;quot;', mixed, unicode, `${pad}a<<b>\n<unknown &lt; &amp;`,
    ...[8191, 8192, 60000, 200000, 200001].map(n => mixed.repeat(Math.ceil(n / mixed.length)).slice(0, n))];
  for (const input of cases) {
    const previous = process.env.DSH_CHROME_USE_DISABLE_RUST;
    let expected;
    try {
      process.env.DSH_CHROME_USE_DISABLE_RUST = '1';
      expected = extractDomText(input);
    } finally {
      if (previous === undefined) delete process.env.DSH_CHROME_USE_DISABLE_RUST;
      else process.env.DSH_CHROME_USE_DISABLE_RUST = previous;
    }
    assert.equal(extractDomText(input), expected);
    if (core && input.length <= 200000) assert.equal(core.extractDomText(input), expected);
  }
  if (core) assert.throws(() => core.extractDomText('x'.repeat(200001)), /invalid DOM/);
});

test('DOM: first occurrence order for removals, encounter order for additions', () => {
  const before = pad + 'z\na\nz\nz\nb\na';
  const after = pad + 'z\nx\ny\nx\ny';
  for (const cap of [0, 1, 3, 4, 5, 20, 100]) {
    const diff = compare(before, after, cap);
    assert.deepEqual(diff.removed, ['z', 'z', 'a', 'a', 'b'].slice(0, cap));
    assert.deepEqual(diff.added, ['x', 'y', 'x', 'y'].slice(0, cap));
    assert.equal(diff.truncated, cap < 5);
  }
  assert.equal(compare('x\n'.repeat(100000), '', 0).removedCount, 100000);
  assert.equal(compare('', '><'.repeat(100000), 1).addedCount, 100001);
  assert.equal(compare(pad, pad).changed, false);
});

test('DOM: JS trim and LF boundaries, exact UTF-16 even at redaction and clip boundaries', () => {
  const spaces = '\t\v\f\r \xa0\u1680\u2000\u200a\u2028\u2029\u202f\u205f\u3000\ufeff';
  const before = pad + `${spaces}a${spaces}\r\n\n${spaces}\n<b><i>\nx\ry\n\ud800\n\u0085a\u0085`;
  const after = pad + 'a\n<b>\n<i>\nx\ry\n\ud801\n\0\n' + 'a'.repeat(299) + '😀\ntoken=' + 's'.repeat(400) + ' safe';
  const diff = compare(before, after);
  assert.equal(diff.charsAfter, after.length);
  assert.deepEqual(diff.removed, ['\ud800', ' a ']);
  assert.deepEqual(diff.added, ['\ud801', ' ', 'a'.repeat(299) + '\ud83d', '[redacted] safe']);
  assert.equal(compare(pad + 'a\nb', pad + 'b\na').changed, true);
});

test('DOM: deterministic mixed line fuzz and JS fallback outside native bounds', () => {
  let seed = 47;
  const chunks = ['><', '\n', ' \r\n', '<div>', '</div>', '中文', '\ud800', '\udfff', '🚀', '\u200b', '\ufeff', '\0'];
  const text = () => Array.from({ length: 5000 }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return chunks[seed % chunks.length];
  }).join('');
  for (let i = 0; i < 12; i++) compare(pad + text(), text(), i * 3);
  for (const cap of [-1, 0.5, NaN, Infinity, 101, '2']) compare(pad, pad + 'new', cap);
  compare('a'.repeat(200001), null);
  compare('a'.repeat(200000) + '\n', '');
  compare('x'.repeat(60000), 'y'.repeat(60000));
});

test('DOM: native limits reject oversized inputs and invalid caps', { skip: !core }, () => {
  for (const cap of [-1, 0.5, NaN, Infinity, 101, 2 ** 32]) {
    assert.throws(() => core.diffDom('', '', cap), /invalid DOM/);
  }
  const huge = 'a'.repeat(200001);
  assert.throws(() => core.diffDom(huge, '', 0), /invalid DOM/);
  assert.throws(() => core.diffDom('', huge, 0), /invalid DOM/);
  assert.deepEqual(core.diffDom('😀\0', '\ud800', 1), {
    addedCount: 1, removedCount: 1, added: [0, 1], removed: [0, 3],
  });
});
