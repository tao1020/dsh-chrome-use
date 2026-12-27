import { open, constants } from 'node:fs/promises';
import { basename, dirname, extname } from 'node:path';
import { MAX_MESSAGE } from '../extension/protocol.js';
import { FEISHU_IMAGE_MAX_BYTES, FEISHU_IMAGE_TOTAL_BYTES } from '../extension/feishu.js';

async function readBounded(path, limit) {
  if (path.split(/[\\/]/).some(part => part.startsWith('.'))) throw new Error('hidden');
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || !stat.size || stat.size > limit) throw new Error('size');
    const data = Buffer.alloc(stat.size + 1);
    if ((await file.read(data)).bytesRead !== stat.size) throw new Error('changed');
    return data.subarray(0, stat.size);
  } finally { await file.close(); }
}

// Only read paths explicitly supplied to the tool. Never resolve a reference
// found in Markdown, including absolute paths, remote images and symlinks.
export async function prepareFeishuInput(args, validatePaths, signal) {
  if (!args.path && !args.images) return args;
  const { path, images = [], ...wire } = args;
  try {
    const checked = await validatePaths(path ? [path, ...images] : images);
    const source = path && checked.shift();
    if (source) {
      if (![source, path].every(file => /\.(?:markdown|md)$/i.test(file))) throw new Error('type');
      wire.markdown = new TextDecoder('utf-8', { fatal: true }).decode(await readBounded(source, 256_000));
    }
    let remaining = FEISHU_IMAGE_TOTAL_BYTES;
    for (const [i, real] of checked.entries()) {
      signal.throwIfAborted();
      const data = await readBounded(real, Math.min(remaining, FEISHU_IMAGE_MAX_BYTES));
      const mime = data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ? 'png' :
        data.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex')) ? 'jpeg' : null;
      if (!mime || ![real, images[i]].every(file => (mime === 'png' ? /^\.png$/i : /^\.jpe?g$/i).test(extname(file)))) throw new Error('type');
      remaining -= data.length;
      (wire.images ??= []).push(`data:image/${mime};base64,${data.toString('base64')}`);
    }
    if (source && images.length) {
      wire.markdown = wire.markdown.replace(/^(!\[[^\[\]\r\n]*\])\(([^()\r\n/\\]+)\)$/gm, (raw, label, file) => {
        const index = images.findIndex((p, i) => dirname(p) === dirname(path) && dirname(checked[i]) === dirname(source) && basename(p) === file);
        return index === -1 ? raw : `${label}(image:${index + 1})`;
      });
    }
    if (Buffer.byteLength(JSON.stringify(wire)) > MAX_MESSAGE - 2048) throw new Error('size');
    return wire;
  } catch {
    signal.throwIfAborted();
    throw new Error('INVALID_ARGUMENT: check authorized Markdown and PNG/JPEG file paths, encoding, types and size limits');
  }
}

// A click may create a new tab but never gives us ownership. Use the normal
// bridge claim before consuming the short, destination-bound continuation.
export async function runFeishuEdit(bridge, args, exec, allowed, validatePaths) {
  const call = (action, data) => bridge.call(action, data, exec.agent?.id, exec.signal);
  const wire = await prepareFeishuInput(args, validatePaths, exec.signal);
  const { continuation, ...result } = await call('feishu_edit', wire);
  if (!continuation || args.op !== 'apply') return result;
  const { tabId } = result;
  if ((allowed && !allowed.has('claim')) || !Number.isSafeInteger(tabId) || tabId <= 0 || tabId === args.tabId) return result;
  try {
    await call('claim', { tabId });
    const write = await call('feishu_edit', { tabId, op: 'apply', previewId: continuation });
    return { ...write, tabId, url: result.url, created: true };
  } catch {
    return { ...result, status: 'unknown', completed: false, reason: 'FEISHU_CREATED_WRITE_UNCONFIRMED',
      note: 'The document was created. Inspect this URL; do not recreate or replay input.' };
  }
}
