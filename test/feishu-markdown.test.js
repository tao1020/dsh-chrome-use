import assert from 'node:assert/strict';
import test from 'node:test';
import { renderFeishuMarkdown as render } from '../extension/feishu-markdown.js';

const png = 'data:image/png;base64,AA==';
const jpeg = 'data:image/jpeg;base64,AQ==';

test('Chinese text, headings, flat lists and inline formatting share one readback model', () => {
  const out = render('## 章**一**\r\n正文 `a<b` & 说明\n- 甲\n* 乙\n1. 丙\n2. 丁\n\n结束');
  assert.equal(out.html, '<h2>章<strong>一</strong></h2><p>正文 <code>a&lt;b</code> &amp; 说明</p>' +
    '<ul><li>甲</li><li>乙</li></ul><ol><li>丙</li><li>丁</li></ol><p>结束</p>');
  assert.equal(out.text, '章一\n正文 a<b & 说明\n甲\n乙\n丙\n丁\n结束');
  assert.deepEqual(out.blocks[0], { type: 'heading', level: 2, text: '章一', bold: ['一'] });
  assert.deepEqual(out.blocks[2], { type: 'list_item', ordered: false, text: '甲' });
  assert.deepEqual(out.blocks[4], { type: 'list_item', ordered: true, text: '丙' });
  assert.deepEqual(JSON.parse(JSON.stringify(out)), out);
});

test('tables retain header, empty cells, normalized URLs and row-major link order', () => {
  for (const outer of ['', '|']) {
    const md = ['列一 | 列二', ':--- | ---:', '**甲** | [乙](https://example.org/a?x=1&y=2)',
      '[丙](https://example.org) | `丁`'].map(row => outer + row + outer).join('\n');
    const out = render(md + '\n下一段');
    assert.deepEqual(out.blocks[0], { type: 'table', rows: [['列一', '列二'], ['甲', '乙'], ['丙', '丁']],
      text: '列一\t列二\n甲\t乙\n丙\t丁', links: ['https://example.org/a?x=1&y=2', 'https://example.org/'], bold: ['甲'], code: ['丁'] });
    assert.match(out.html, /<th>列一<\/th>/);
    assert.match(out.html, /href="https:\/\/example.org\/a\?x=1&amp;y=2"/);
    assert.equal(out.blocks[1].text, '下一段');
  }
  assert.deepEqual(render('|a|b|\n|---|---|\n||0|').blocks[0].rows[1], ['', '0']);
  assert.deepEqual(render('|来源|\n|---|\n|参考 [B1–B2]|').blocks[0].rows[1], ['参考 [B1–B2]']);
});

test('only sequential prechecked raster sources reach img; alt cannot escape its attribute', () => {
  const out = render('!["<>&\'](image:1)\n![](image:2)', [png, jpeg]);
  assert.equal(out.html, `<p><img src="${png}" alt="&quot;&lt;&gt;&amp;&#39;"></p><p><img src="${jpeg}" alt=""></p>`);
  assert.deepEqual(out.blocks, [{ type: 'image', text: '' }, { type: 'image', text: '' }]);
  assert.ok(!out.text.includes('base64'));
  for (const md of ['正文', '![](image:0)', '![](image:2)', '![](image:1)\n![](image:1)',
    '段落![](image:1)', '![](image:1)尾', '![图][ref]', '![](https://example.org/x)',
    '![](file:///x)', '![](data:image/png;base64,AA==)', '|a|\n|---|\n|![](image:1)|']) {
    assert.throws(() => render(md, [png]), /Feishu Markdown/);
  }
  assert.throws(() => render('![](image:1)'), /image/);
  assert.throws(() => render('![图](https://example.org/image.png)'), /Feishu Markdown/);
  assert.throws(() => render('![](image:2)\n![](image:1)', [png, jpeg]), /image/);
  assert.throws(() => render('![](image:1)\n![](image:1)', [png, jpeg]), /image/);
  assert.throws(() => render('- a|b\n---|---'), /Feishu Markdown/);
  for (const src of [null, 'https://example.org', png + '" onerror="x', 'data:image/svg+xml;base64,AAAA', png + 'A']) {
    assert.throws(() => render('![](image:1)', [src]), /image/);
  }
});

test('unsafe or malformed links fail without exposing input', () => {
  for (const url of ['http://example.org', '/x', 'javascript:alert(1)', 'data:text/html,1',
    'https://user:pw@example.org', 'https://example.org/"onclick="', 'https://%', 'https://a\\b']) {
    assert.throws(() => render(`[private-label](${url})`), { message: 'Unsupported or malformed Feishu Markdown' });
  }
  assert.equal(render('`<img onerror="x">`').html, '<p><code>&lt;img onerror=&quot;x&quot;&gt;</code></p>');
});

test('unsupported syntax, malformed tables and pathological inputs are rejected', () => {
  for (const md of [null, '', '  ', '> quote', '```js', '<img src=x>', '~~x~~', '*x*', '_x_', 'a\u2028b', '**x', '- [ ] task',
    '  - nested', '|a|b|\n|---|', '|a|\n|---|\n|1|2|', '|a|\n|---|\n|x\\|y|', '\0',
    '['.repeat(32000), '字'.repeat(32769), '字\n'.repeat(10001), '字'.repeat(256001)]) {
    assert.throws(() => render(md), /Feishu Markdown/);
  }
});

test('synthetic long article: ten chapters, ten tables, three images', () => {
  const md = Array.from({ length: 10 }, (_, i) => [
    `## 第${i + 1}章`, '中文'.repeat(850), '|甲|乙|', '|---|---|', '|一|二|',
    i < 3 ? `![示例](image:${i + 1})` : '',
  ].join('\n')).join('\n\n');
  const { blocks, text } = render(md, [png, jpeg, png]);
  assert.ok(text.length >= 17000);
  for (const [type, count] of Object.entries({ heading: 10, paragraph: 10, table: 10, image: 3 })) {
    assert.equal(blocks.filter(block => block.type === type).length, count);
  }
});
