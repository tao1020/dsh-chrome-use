import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { exportFeishuMarkdown, validateFeishuExport } from '../src/feishu-export.js';

const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const PNG_BYTES = Buffer.from(PNG_BASE64, 'base64');

function payload(overrides = {}) {
  return {
    tool: 'chrome_feishu_export',
    op: 'markdown',
    status: 'ok',
    document: {
      url: 'https://pingcap-cn.feishu.cn/docx/DocToken1234',
      tenant: 'pingcap-cn.feishu.cn',
      pageType: 'docx',
      objectType: 'docx',
      title: '合成文档',
    },
    markdown: '# 标题\n\n正文。\n\n![架构图](images/img-0001.png)\n',
    resources: [{ index: 0, status: 'ok', alt: '架构图', path: 'images/img-0001.png', mimeType: 'image/png', bytes: PNG_BYTES.length, data: PNG_BASE64 }],
    counts: { blocks: 2, characters: 36, images: { total: 1, ready: 1, missing: 0 } },
    coverage: { scrollAttempted: false, bottomReached: true, scrollSteps: 0 },
    missing: [],
    warnings: [],
    ...overrides,
  };
}

test('host validates and writes Markdown, images and a manifest into a fresh private directory', async t => {
  const baseDir = await mkdtemp(join(tmpdir(), 'dsh-feishu-export-test-'));
  t.after(() => rm(baseDir, { recursive: true, force: true }));
  const first = await exportFeishuMarkdown(payload(), { baseDir });
  assert.equal(first.status, 'ok');
  assert.equal(dirname(first.directory), baseDir);
  assert.match(basename(first.directory), /^export-/);
  assert.equal(await readFile(first.markdownPath, 'utf8'), payload().markdown);
  assert.deepEqual(await readFile(join(first.directory, 'images', 'img-0001.png')), PNG_BYTES);
  const manifest = JSON.parse(await readFile(first.manifestPath, 'utf8'));
  assert.equal(manifest.status, 'ok');
  assert.equal(manifest.images[0].path, 'images/img-0001.png');
  assert.equal(manifest.images[0].data, undefined);
  assert.ok(!JSON.stringify(manifest).includes(PNG_BASE64));
  assert.ok(!JSON.stringify(first).includes(PNG_BASE64));
  if (process.platform !== 'win32') {
    assert.equal((await stat(first.markdownPath)).mode & 0o777, 0o600);
    assert.equal((await stat(join(first.directory, 'images', 'img-0001.png'))).mode & 0o777, 0o600);
  }
  const second = await exportFeishuMarkdown(payload(), { baseDir });
  assert.notEqual(second.directory, first.directory, 'a second export never overwrites the first');
  assert.equal((await readdir(baseDir)).length, 2);
});

test('partial exports remain explicit and missing images are not invented', async t => {
  const baseDir = await mkdtemp(join(tmpdir(), 'dsh-feishu-export-test-'));
  t.after(() => rm(baseDir, { recursive: true, force: true }));
  const partial = payload({
    status: 'partial',
    markdown: '# 标题\n\n[Image: 缺图]\n',
    resources: [{ index: 0, status: 'missing', alt: '缺图', reason: 'image_host_not_allowed' }],
    missing: [{ kind: 'image', index: 0, reason: 'image_host_not_allowed' }],
    counts: { blocks: 1, characters: 16, images: { total: 1, ready: 0, missing: 1 } },
  });
  const saved = await exportFeishuMarkdown(partial, { baseDir });
  assert.equal(saved.status, 'partial');
  assert.equal(saved.imagesDirectory, undefined);
  assert.deepEqual(saved.missing, [{ kind: 'image', index: 0, reason: 'image_host_not_allowed' }]);
  assert.deepEqual(await readdir(saved.directory).then(entries => entries.sort()), ['document.md', 'manifest.json']);
  const manifest = JSON.parse(await readFile(saved.manifestPath, 'utf8'));
  assert.equal(manifest.status, 'partial');
  assert.equal(manifest.images[0].reason, 'image_host_not_allowed');

  const downgraded = validateFeishuExport(payload({
    status: 'ok',
    resources: [{ index: 0, status: 'missing', alt: '缺图', reason: 'image_unavailable' }],
    missing: [],
  }));
  assert.equal(downgraded.status, 'partial', 'a missing resource always downgrades an over-optimistic status');
});

test('invalid image bytes, paths, indices and statuses fail before writing', () => {
  assert.throws(() => validateFeishuExport(payload({ status: 'blocked' })), /FEISHU_EXPORT_INVALID/);
  assert.throws(() => validateFeishuExport(payload({ markdown: 'bad\u0000body' })), /FEISHU_EXPORT_INVALID/);
  assert.throws(() => validateFeishuExport(payload({
    resources: [{ index: 0, status: 'ok', alt: 'x', path: '../escape.png', mimeType: 'image/png', bytes: PNG_BYTES.length, data: PNG_BASE64 }],
  })), /FEISHU_EXPORT_INVALID/);
  assert.throws(() => validateFeishuExport(payload({
    resources: [{ index: 0, status: 'ok', alt: 'x', path: 'images/img-0001.png', mimeType: 'image/jpeg', bytes: PNG_BYTES.length, data: PNG_BASE64 }],
  })), /FEISHU_EXPORT_INVALID/);
  assert.throws(() => validateFeishuExport(payload({
    resources: [{ index: 0, status: 'ok', alt: 'x', path: 'images/img-0001.png', mimeType: 'image/png', bytes: PNG_BYTES.length, data: Buffer.from('not png').toString('base64') }],
  })), /FEISHU_EXPORT_INVALID/);
  assert.throws(() => validateFeishuExport(payload({
    resources: [{ index: 1, status: 'ok', alt: 'x', path: 'images/img-0002.png', mimeType: 'image/png', bytes: PNG_BYTES.length, data: PNG_BASE64 }],
  })), /FEISHU_EXPORT_INVALID/, 'indices must be contiguous from zero');
  assert.throws(() => validateFeishuExport(payload({
    resources: [{ index: 0, status: 'missing', alt: 'x', reason: '../bad' }],
  })), /FEISHU_EXPORT_INVALID/);
  assert.throws(() => validateFeishuExport(payload({
    resources: [{ index: 0, status: 'missing', alt: 'x', reason: 'image_unavailable', data: PNG_BASE64 }],
  })), /FEISHU_EXPORT_INVALID/, 'missing resources cannot smuggle bytes');
});

test('total image budget is enforced across individually valid images', () => {
  const big = Buffer.alloc(1_800_000, 0);
  PNG_BYTES.copy(big, 0);
  const data = big.toString('base64');
  assert.throws(() => validateFeishuExport(payload({
    resources: [
      { index: 0, status: 'ok', alt: 'a', path: 'images/img-0001.png', mimeType: 'image/png', bytes: big.length, data },
      { index: 1, status: 'ok', alt: 'b', path: 'images/img-0002.png', mimeType: 'image/png', bytes: big.length, data },
    ],
    markdown: '![a](images/img-0001.png)\n\n![b](images/img-0002.png)\n',
  })), /FEISHU_EXPORT_INVALID.*total image bytes/);
});

test('an export with zero non-whitespace Markdown remains writable', async t => {
  const baseDir = await mkdtemp(join(tmpdir(), 'dsh-feishu-export-test-'));
  t.after(() => rm(baseDir, { recursive: true, force: true }));
  const saved = await exportFeishuMarkdown(payload({ markdown: '', resources: [], counts: { blocks: 0, characters: 0, images: { total: 0, ready: 0, missing: 0 } } }), { baseDir });
  assert.equal(saved.status, 'ok');
  assert.equal(await readFile(saved.markdownPath, 'utf8'), '');
});

test('host validation rejects non-Feishu identities and downgrades incomplete flagged exports', () => {
  assert.throws(() => validateFeishuExport(payload({ document: { ...payload().document, url: 'https://example.com/docx/DocToken1234' } })), /FEISHU_EXPORT_INVALID/);
  assert.throws(() => validateFeishuExport(payload({ document: { ...payload().document, pageType: 'docx', objectType: 'sheets' } })), /FEISHU_EXPORT_INVALID/);
  assert.equal(validateFeishuExport(payload({ warnings: ['table_spans_flattened'] })).status, 'partial');
  assert.equal(validateFeishuExport(payload({ coverage: { scrollAttempted: true, bottomReached: false, scrollSteps: 3 } })).status, 'partial');
});
