import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseFeishuPageUrl } from '../extension/feishu.js';
import { decodeCanonical } from './base64.js';

const MIME_EXT = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
};
const MAX_IMAGE_BYTES = 2_000_000;
const MAX_IMAGE_TOTAL_BYTES = 3_500_000;
const MAX_MARKDOWN_CHARS = 2_000_000;

function fail(message) {
  throw new Error(`FEISHU_EXPORT_INVALID: ${message}`);
}

function imageSignatureMatches(mime, bytes) {
  if (mime === 'image/png') {
    return bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  }
  if (mime === 'image/jpeg') {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (mime === 'image/gif') {
    return bytes.length >= 6 && ['GIF87a', 'GIF89a'].includes(bytes.subarray(0, 6).toString('ascii'));
  }
  if (mime === 'image/webp') {
    return bytes.length >= 12 && bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
      bytes.subarray(8, 12).toString('ascii') === 'WEBP';
  }
  return false;
}

function expectedPath(index, mime) {
  return `images/img-${String(index + 1).padStart(4, '0')}.${MIME_EXT[mime]}`;
}

// Validate the extension payload before any local file is created. Page data is
// untrusted: metadata strings are reduced to fixed fields, image bytes are
// signature-checked, and relative paths are recomputed instead of trusted.
export function validateFeishuExport(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) fail('missing export payload');
  if (payload.tool !== 'chrome_feishu_export' || payload.op !== 'markdown') fail('unexpected export operation');
  if (!['ok', 'partial'].includes(payload.status)) fail('unsupported export status');
  if (typeof payload.markdown !== 'string') fail('missing Markdown body');
  if (payload.markdown.length > MAX_MARKDOWN_CHARS || payload.markdown.includes('\u0000')) fail('Markdown exceeds bounds or contains NUL');
  if (!Array.isArray(payload.resources) || payload.resources.length > 500) fail('invalid image resource list');
  const document = payload.document;
  if (!document || typeof document !== 'object') fail('missing document metadata');
  for (const key of ['url', 'tenant', 'pageType', 'objectType', 'title']) {
    if (typeof document[key] !== 'string') fail(`invalid document.${key}`);
  }
  if (!document.url.startsWith('https://') || document.url.length > 2048 || document.title.length > 500) fail('invalid document identity');
  const parsed = parseFeishuPageUrl(document.url);
  if (!parsed.ok || parsed.canonicalUrl !== document.url || parsed.tenant !== document.tenant ||
      parsed.pageType !== document.pageType || !['docx', 'unknown'].includes(document.objectType) ||
      (document.pageType === 'docx' && document.objectType !== 'docx')) fail('invalid document identity');
  const seen = new Set();
  let totalBytes = 0;
  const resources = payload.resources.map(item => {
    if (!item || typeof item !== 'object' || !Number.isSafeInteger(item.index) || item.index < 0 || seen.has(item.index)) fail('invalid image index');
    seen.add(item.index);
    if (typeof item.alt !== 'string' || item.alt.length > 2000) fail('invalid image alt text');
    if (item.status === 'missing') {
      if (typeof item.reason !== 'string' || !/^[a-z0-9_]{1,80}$/.test(item.reason)) fail('invalid missing-image reason');
      if ('data' in item || 'path' in item || 'bytes' in item || 'mimeType' in item) fail('missing image cannot carry file data or paths');
      return { index: item.index, status: 'missing', alt: item.alt, reason: item.reason };
    }
    if (item.status !== 'ok') fail('unexpected image status');
    if (!Object.hasOwn(MIME_EXT, item.mimeType)) fail('unsupported image MIME type');
    const path = expectedPath(item.index, item.mimeType);
    if (item.path !== path) fail('image path does not match its index and type');
    if (typeof item.data !== 'string' || !item.data.length) fail('invalid image base64');
    if (item.data.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4) fail('image bytes exceed bounds or are not canonical base64');
    const bytes = decodeCanonical(item.data);
    if (!bytes || bytes.length > MAX_IMAGE_BYTES) fail('image bytes exceed bounds or are not canonical base64');
    if (!imageSignatureMatches(item.mimeType, bytes)) fail('image signature does not match MIME type');
    if (item.bytes !== bytes.length) fail('image byte count mismatch');
    totalBytes += bytes.length;
    if (totalBytes > MAX_IMAGE_TOTAL_BYTES) fail('total image bytes exceed budget');
    return { index: item.index, status: 'ok', alt: item.alt, path, mimeType: item.mimeType, bytes };
  });
  resources.sort((a, b) => a.index - b.index);
  if (resources.some((item, position) => item.index !== position)) fail('image indices must be contiguous from zero');
  const declaredBlocks = payload.counts?.blocks;
  if (!Number.isSafeInteger(declaredBlocks) || declaredBlocks < 0) fail('invalid block count');
  const missing = Array.isArray(payload.missing) ? payload.missing.map(item => {
    if (!item || typeof item !== 'object' || typeof item.kind !== 'string' || typeof item.reason !== 'string') {
      fail('invalid missing item');
    }
    return {
      kind: item.kind.slice(0, 40),
      reason: item.reason.slice(0, 80),
      ...(Number.isSafeInteger(item.index) ? { index: item.index } : {}),
      ...(Number.isSafeInteger(item.blockIndex) ? { blockIndex: item.blockIndex } : {}),
      ...(typeof item.sourceType === 'string' ? { sourceType: item.sourceType.slice(0, 80) } : {}),
      ...(Number.isSafeInteger(item.count) ? { count: item.count } : {}),
    };
  }) : [];
  const warnings = Array.isArray(payload.warnings) ? payload.warnings.filter(item => typeof item === 'string').map(item => item.slice(0, 120)) : [];
  const imagesMissing = resources.filter(item => item.status === 'missing').length;
  const imagesReady = resources.length - imagesMissing;
  const coverage = payload.coverage && typeof payload.coverage === 'object' ? {
    scrollAttempted: payload.coverage.scrollAttempted === true,
    bottomReached: payload.coverage.bottomReached === true,
    scrollSteps: Number.isSafeInteger(payload.coverage.scrollSteps) ? payload.coverage.scrollSteps : 0,
  } : null;
  const coverageComplete = !coverage?.scrollAttempted || coverage.bottomReached;
  const status = payload.status === 'ok' && missing.length === 0 && imagesMissing === 0 && warnings.length === 0 && coverageComplete ? 'ok' : 'partial';
  return {
    status,
    markdown: payload.markdown && !payload.markdown.endsWith('\n') ? `${payload.markdown}\n` : payload.markdown,
    resources,
    document: {
      url: document.url,
      tenant: document.tenant,
      pageType: document.pageType,
      objectType: document.objectType,
      title: document.title,
    },
    counts: {
      blocks: declaredBlocks,
      characters: payload.markdown.length,
      images: { total: resources.length, ready: imagesReady, missing: imagesMissing },
    },
    coverage,
    missing,
    warnings,
  };
}

// Write to a fresh mkdtemp directory with exclusive file creation. A failure
// removes only that freshly created directory; no existing export is touched.
export async function exportFeishuMarkdown(payload, { baseDir }) {
  const validated = validateFeishuExport(payload);
  if (!baseDir) throw new Error('FEISHU_EXPORT_INVALID: missing export base directory');
  await mkdir(resolve(baseDir), { recursive: true, mode: 0o700 });
  const directory = await mkdtemp(join(resolve(baseDir), 'export-'));
  const writeExclusive = (path, data) => writeFile(path, data, { mode: 0o600, flag: 'wx' });
  try {
    const markdownPath = join(directory, 'document.md');
    const manifestPath = join(directory, 'manifest.json');
    await writeExclusive(markdownPath, validated.markdown);
    const ready = validated.resources.filter(item => item.status === 'ok');
    let imagesDir;
    if (ready.length) {
      imagesDir = join(directory, 'images');
      await mkdir(imagesDir, { mode: 0o700 });
      for (const item of ready) {
        // Recheck canonical path shape before joining user-derived names.
        if (!/^images\/img-\d{4}\.(png|jpg|gif|webp)$/.test(item.path)) fail('unsafe image path');
        await writeExclusive(join(directory, item.path), item.bytes);
      }
    }
    const manifest = {
      version: 1,
      tool: 'dsh-chrome-use',
      status: validated.status,
      document: validated.document,
      counts: validated.counts,
      coverage: validated.coverage,
      images: validated.resources.map(item => item.status === 'ok'
        ? { index: item.index, path: item.path, bytes: item.bytes.length, mimeType: item.mimeType, alt: item.alt }
        : { index: item.index, status: 'missing', reason: item.reason, alt: item.alt }),
      missing: validated.missing,
      warnings: validated.warnings,
    };
    await writeExclusive(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    return {
      tool: 'chrome_feishu_export',
      op: 'markdown',
      status: validated.status,
      directory,
      markdownPath,
      manifestPath,
      ...(imagesDir ? { imagesDirectory: imagesDir } : {}),
      document: validated.document,
      counts: validated.counts,
      coverage: validated.coverage,
      missing: validated.missing,
      warnings: validated.warnings,
      note: 'Export saved locally. document.md is the complete status-qualified result; when status is partial, inspect manifest.json and missing before relying on it. Files remain until you remove them.',
    };
  } catch (error) {
    await rm(directory, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}
