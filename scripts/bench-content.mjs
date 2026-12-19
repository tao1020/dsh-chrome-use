// Offline projection cost, not browser latency or model billing.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { readContent, clearContent } from '../extension/content-pages.js';
import { renderOutput } from '../src/index.js';

const dir = process.env.DSH_BENCH_TOKENIZER_DIR;
const encoding = dir && createRequire(resolve(dir, 'package.json'))('js-tiktoken').getEncoding('o200k_base');
const rows = Array.from({ length: 601 }, (_, i) => [String(i), '', '合计😀', '合计😀']);
const table = {
  tagName: 'TABLE', rows: rows.map(row => ({ cells: row.map(innerText => ({ innerText })) })),
  outerHTML: '<table>' + rows.map(row => '<tr>' + row.map(v => `<td>${v}</td>`).join('') + '</tr>').join('') + '</table>',
};
const body = { innerText: '一段正文。 A paragraph with a link and a number 42.\n'.repeat(6000) };
const document = { body, querySelector: () => table };
async function run(args, expected) {
  const state = {};
  const attached = new Map([[1, state]]);
  const report = { evaluations: 0, evaluationBytes: 0, replies: 0, renderedBytes: 0, tokens: encoding ? 0 : null };
  const evaluate = async (_, { expression }) => {
    const value = new Function('document', `return ${expression}`)(document);
    report.evaluations++;
    report.evaluationBytes += Buffer.byteLength(JSON.stringify(value));
    return { result: { value } };
  };
  let text = '', result;
  do {
    const params = result ? { contentId: result.contentId, offset: result.nextOffset, maxChars: args.maxChars } : args;
    result = await readContent(attached, { tabId: 1, ...params }, evaluate, async () => ({ title: 'Fixture', url: 'https://example.org/' }));
    const output = renderOutput('chrome_content', result)[0].text;
    report.replies++;
    report.renderedBytes += Buffer.byteLength(output);
    if (encoding) report.tokens += encoding.encode(output).length;
    if (report.replies === 1) report.firstTokens = report.tokens;
    text += result.content;
    assert.ok(!result.truncated || result.nextOffset === text.length);
  } while (result.truncated);
  assert.equal(text, expected);
  assert.equal(report.evaluations, 1);
  clearContent(state);
  return report;
}
console.log({
  html: await run({ format: 'html', selector: 'table' }, table.outerHTML),
  table: await run({ format: 'table', selector: 'table', contentId: 'new' }, JSON.stringify(rows)),
  article: await run({ format: 'text', contentId: 'new', maxChars: 20000 }, body.innerText),
});
