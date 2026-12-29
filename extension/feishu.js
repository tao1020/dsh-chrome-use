// Feishu document support. Page extraction is a self-contained function so the
// same implementation can be evaluated in Chrome and tested against mock DOMs.

export const FEISHU_SNAPSHOT_TTL_MS = 60_000;
export const FEISHU_MAX_BLOCKS = 5000;
export const FEISHU_MAX_BLOCK_CHARS = 40_000;
export const FEISHU_MAX_DOCUMENT_CHARS = 600_000;
export const FEISHU_MAX_SCROLL_STEPS = 160;
export const FEISHU_DEFAULT_SCROLL_BUDGET_MS = 5000;
export const FEISHU_IMAGE_MAX_BYTES = 2_000_000;
export const FEISHU_IMAGE_TOTAL_BYTES = 3_500_000;

const DOCUMENT_APPS = new Set(['docx', 'wiki']);
const UNSUPPORTED_APPS = new Set(['sheets', 'base', 'mindnotes', 'slides', 'docs', 'file', 'minutes']);
const TOKEN = /^[A-Za-z0-9_-]{4,128}$/;

// Parse a tab URL without keeping query strings or fragments: signed resource
// parameters and tracking values are not document identity. Only the Feishu
// China tenant domain is accepted; lookalike domains and explicit ports fail.
export function parseFeishuPageUrl(raw) {
  let url;
  try { url = new URL(String(raw ?? '')); }
  catch { return { ok: false, kind: 'invalid_url', reason: 'FEISHU_INVALID_URL' }; }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      !(host === 'feishu.cn' || host.endsWith('.feishu.cn')) || host.endsWith('.') || host.includes('..')) {
    return { ok: false, kind: 'unsupported_origin', reason: 'FEISHU_ORIGIN_NOT_SUPPORTED' };
  }
  const segments = url.pathname.split('/').filter(Boolean);
  const app = (segments[0] ?? '').toLowerCase();
  const token = segments[1];
  const canonicalBase = `https://${host}${url.pathname.replace(/\/+$/, '') || '/'}`;
  if (!DOCUMENT_APPS.has(app) && !UNSUPPORTED_APPS.has(app)) {
    return { ok: false, kind: 'not_document', reason: 'FEISHU_NOT_A_DOCUMENT_PAGE', host, canonicalUrl: canonicalBase,
      pageType: app || 'home' };
  }
  if (segments.length !== 2 || !TOKEN.test(token ?? '')) {
    return { ok: false, kind: 'not_document', reason: 'FEISHU_DOCUMENT_ID_UNKNOWN', host, canonicalUrl: canonicalBase,
      pageType: app };
  }
  if (UNSUPPORTED_APPS.has(app)) {
    return { ok: false, kind: 'unsupported_object', reason: 'FEISHU_OBJECT_TYPE_UNSUPPORTED', host,
      canonicalUrl: canonicalBase, pageType: app, objectType: app };
  }
  return { ok: true, kind: 'document', host, tenant: host, token, pageType: app,
    canonicalUrl: canonicalBase, objectType: app === 'wiki' ? 'unknown' : 'docx' };
}

// This function runs inside Runtime.evaluate. Do not reference module-scope
// values from it: controller serializes its source and invokes it in the page.
export async function feishuPageEntry(options) {
  const cfg = {
    op: options.op === 'inspect' ? 'inspect' : 'snapshot',
    includeImages: options.includeImages === true,
    scroll: options.scroll !== false,
    maxBlocks: Math.min(5000, Math.max(1, Number(options.maxBlocks) || 5000)),
    maxChars: Math.min(600000, Math.max(1000, Number(options.maxChars) || 600000)),
    maxSteps: Math.min(160, Math.max(1, Number(options.maxSteps) || 160)),
    budgetMs: Math.min(8000, Math.max(500, Number(options.budgetMs) || 5000)),
  };
  const startedAt = Date.now();
  const deadline = startedAt + cfg.budgetMs;
  const MAX_IMAGE_BYTES = 2000000;
  const MAX_IMAGE_TOTAL = 3500000;
  const limits = { blockChars: 40000, documentChars: 600000 };
  const rootSelectors = [
    '.page-main-item.editor .editor-container',
    '.page-main .editor-container',
    '.page-main-item.editor',
    '.docx-editor .render-unit-wrapper',
    '.docx-editor',
    '.docx-editor-container',
    '.docx-editor-root',
    '[data-docx-editor]',
    '[data-testid="docx-editor"]',
    '.lark-docx-editor',
  ];
  const skipTags = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'CANVAS', 'IFRAME', 'HEAD', 'META', 'LINK', 'BUTTON', 'INPUT', 'TEXTAREA', 'SELECT']);
  const markdownPunctuation = /[\\`*_{}\[\]<>#+!~]/g;
  const warnings = [];
  const missing = [];
  const seenMissing = new Set();
  const addMissing = item => {
    const key = `${item.kind}\u0000${item.reason}\u0000${item.blockIndex ?? ''}\u0000${item.index ?? ''}\u0000${item.sourceType ?? ''}`;
    if (seenMissing.has(key)) return;
    seenMissing.add(key);
    missing.push(item);
  };
  const addWarning = text => {
    if (!warnings.includes(text)) warnings.push(text);
  };
  const cleanText = value => String(value ?? '')
    .replace(/[\u200B\uFEFF]/g, '')
    .replace(/[\uE000\uE001]/g, '')
    .replace(/\u00A0/g, ' ')
    .replace(/[ \t]+/g, ' ');
  const cleanPlain = value => cleanText(value).replace(/\s+/g, ' ').trim();
  const visible = element => {
    if (!element || element.nodeType !== 1) return false;
    const view = element.ownerDocument?.defaultView || globalThis;
    if (element.hidden || element.getAttribute?.('aria-hidden') === 'true') return false;
    if (typeof view.getComputedStyle !== 'function') return true;
    try {
      const style = view.getComputedStyle(element);
      return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) !== 0;
    } catch { return true; }
  };
  const tagOf = node => String(node?.tagName || '').toUpperCase();
  const escapeText = value => cleanText(value).replace(/\s+/g, ' ').replace(markdownPunctuation, '\\$&');
  const escapeAlt = value => cleanPlain(value).replace(/[\\\[\]]/g, '\\$&');
  const rawText = node => {
    if (!node) return '';
    if (node.nodeType === 3) return String(node.nodeValue ?? '').replace(/[\u200B\uFEFF]/g, '').replace(/[\uE000\uE001]/g, '').replace(/\u00A0/g, ' ');
    if (node.nodeType !== 1 || skipTags.has(tagOf(node)) || !visible(node)) return '';
    let out = '';
    for (const child of node.childNodes || []) out += rawText(child);
    return out;
  };
  const plainText = node => {
    if (!node) return '';
    if (node.nodeType === 3) return cleanPlain(node.nodeValue);
    if (node.nodeType !== 1 || skipTags.has(tagOf(node)) || !visible(node)) return '';
    let out = '';
    for (const child of node.childNodes || []) {
      if (tagOf(child) === 'BR') out += ' ';
      else out += (out && /[A-Za-z0-9]$/.test(out) && /^[A-Za-z0-9]/.test(plainText(child)) ? ' ' : '') + plainText(child);
    }
    return cleanPlain(out);
  };
  const collectImages = [];
  const imageToken = element => {
    const src = String(element.currentSrc || element.src || element.getAttribute?.('src') || '').trim();
    const alt = cleanPlain(element.getAttribute?.('alt') || element.getAttribute?.('aria-label') || '');
    const index = collectImages.length;
    collectImages.push({ index, src, alt });
    return `\uE000FSIMG:${index}\uE001`;
  };
  const absoluteLink = raw => {
    try {
      const url = new URL(raw, location.href);
      if (!['http:', 'https:', 'mailto:'].includes(url.protocol) || url.username || url.password) return '';
      return url.href;
    } catch { return ''; }
  };
  const inlineMarkdown = node => {
    if (!node) return '';
    if (node.nodeType === 3) return escapeText(node.nodeValue);
    if (node.nodeType !== 1 || skipTags.has(tagOf(node)) || !visible(node)) return '';
    const tag = tagOf(node);
    if (tag === 'BR') return '  \n';
    if (tag === 'IMG') return imageToken(node);
    let inner = '';
    for (const child of node.childNodes || []) inner += inlineMarkdown(child);
    if (tag === 'CODE' && tagOf(node.parentElement) !== 'PRE') {
      const value = rawText(node);
      if (!value) return '';
      const runs = value.match(/`+/g) || [];
      const ticks = '`'.repeat(1 + Math.max(0, ...runs.map(run => run.length)));
      return `${ticks}${value}${ticks}`;
    }
    if (tag === 'STRONG' || tag === 'B') return inner.trim() ? `**${inner}**` : inner;
    if (tag === 'EM' || tag === 'I') return inner.trim() ? `_${inner}_` : inner;
    if (tag === 'DEL' || tag === 'S' || tag === 'STRIKE') return inner.trim() ? `~~${inner}~~` : inner;
    if (tag === 'A') {
      const href = absoluteLink(node.getAttribute('href') || '');
      return href && inner ? `[${inner}](${href.replace(/ /g, '%20').replace(/\(/g, '%28').replace(/\)/g, '%29')})` : inner;
    }
    return inner;
  };
  const normalizeInline = value => value.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const ignoredBlockTypes = new Set(['page', 'back_ref_list']);
  const ignoredBlock = element => {
    const value = element.getAttribute?.('data-block-type');
    return Boolean(value) && ignoredBlockTypes.has(cleanPlain(value).toLowerCase());
  };
  const topBlocks = root => {
    let nodes = [];
    try { nodes = [...root.querySelectorAll('[data-block-id]')]; } catch { nodes = []; }
    if (root.matches?.('[data-block-id]')) nodes.unshift(root);
    return nodes.filter(node => {
      let parent = node.parentElement;
      while (parent && parent !== root.parentElement) {
        if (parent.hasAttribute?.('data-block-id') && !ignoredBlock(parent)) return false;
        parent = parent.parentElement;
      }
      return !ignoredBlock(node);
    });
  };
  const findEditor = () => {
    let best;
    for (const selector of rootSelectors) {
      let candidates = [];
      try { candidates = [...document.querySelectorAll(selector)]; } catch { candidates = []; }
      for (const root of candidates) {
        if (!visible(root)) continue;
        const top = topBlocks(root);
        if (!best || top.length > best.blocks.length) best = { root, selector, blocks: top };
      }
    }
    return best;
  };
  const pageState = () => {
    const path = String(location.pathname || '').toLowerCase();
    const title = cleanPlain(document.title).slice(0, 300);
    const found = findEditor();
    const editor = found?.blocks.length ? found : null;
    const bodyText = editor ? '' : cleanPlain(document.body?.innerText || document.body?.textContent || '').slice(0, 50000);
    const login = /(^|\/)(login|passport|accounts?)(\/|$)/.test(path) ||
      Boolean(document.querySelector?.('input[type="password"]')) ||
      (!editor && /(^|\s)(log in|sign in|扫码登录|登录飞书|手机号登录)(\s|$)/i.test(bodyText) && !/没有权限|无访问权限|申请访问权限/.test(bodyText));
    const permission = !editor && /(没有权限|无访问权限|暂无权限|申请访问权限|没有访问权限|no permission|don't have permission|do not have permission|request access)/i.test(bodyText);
    if (editor) {
      return { editor, pageState: 'document', title, objectType: 'docx', login: false, permission: false };
    }
    return {
      editor: null, title,
      pageState: login ? 'login' : permission ? 'permission' : 'unknown',
      objectType: 'unknown', login, permission,
    };
  };
  const blockHint = element => {
    const attrs = ['data-block-type', 'data-type', 'data-role', 'data-node-type'];
    for (const name of attrs) {
      const value = element.getAttribute?.(name);
      if (value) return cleanPlain(value).toLowerCase().slice(0, 80);
    }
    return '';
  };
  const classify = (element, hint, tag) => {
    if (/heading\s*[-_]?\s*[1-6]|title/.test(hint) || /^H[1-6]$/.test(tag)) {
      const level = /^H[1-6]$/.test(tag) ? Number(tag.slice(1)) :
        Number((/(?:heading\s*[-_]?\s*|title\s*)([1-6])/.exec(hint) || /([1-6])$/.exec(hint) || [])[1] || 1);
      return { type: 'heading', level: Math.max(1, Math.min(6, level || 1)) };
    }
    if (/bullet|unordered|^ul|list.*bullet/.test(hint)) return { type: 'list_item', ordered: false };
    if (/ordered|numbered|^ol|list.*number/.test(hint)) return { type: 'list_item', ordered: true };
    if (/code/.test(hint) || tag === 'PRE') return { type: 'code' };
    if (/quote|blockquote/.test(hint) || tag === 'BLOCKQUOTE') return { type: 'quote' };
    if (/table|grid/.test(hint) || tag === 'TABLE') return { type: 'table' };
    if (/image|img|picture|photo/.test(hint) || tag === 'IMG') return { type: 'image' };
    if (/divider|^hr$|separator/.test(hint) || tag === 'HR') return { type: 'divider' };
    if (tag === 'LI') return { type: 'list_item', ordered: tagOf(element.parentElement) === 'OL' };
    if (tag === 'UL' || tag === 'OL') return { type: 'list_item', ordered: tag === 'OL' };
    if (tag === 'P' || /^(text|paragraph|p|normal)$/.test(hint)) return { type: 'paragraph' };
    if (!hint && ['DIV', 'SPAN', 'SECTION', 'ARTICLE'].includes(tag)) return { type: 'paragraph' };
    return { type: 'unsupported', sourceType: hint || tag.toLowerCase() };
  };
  const renderTable = (element, hint) => {
    const table = tagOf(element) === 'TABLE' ? element : element.querySelector?.('table');
    if (!table) return { type: 'unsupported', sourceType: hint || 'table', text: cleanPlain(rawText(element)), markdown: escapeText(cleanPlain(rawText(element))) };
    const rows = [...(table.rows || table.querySelectorAll('tr'))];
    if (!rows.length) return { type: 'table', text: '', markdown: '' };
    const matrix = [];
    let complex = false;
    for (const row of rows) {
      const cells = [...(row.cells || row.querySelectorAll('th,td'))];
      const rowCells = [];
      for (const cell of cells) {
        if (Number(cell.getAttribute?.('colspan') || 1) !== 1 || Number(cell.getAttribute?.('rowspan') || 1) !== 1) complex = true;
        const md = normalizeInline(inlineMarkdown(cell)).replace(/\|/g, '\\|').replace(/\n+/g, '<br>');
        rowCells.push(md);
      }
      matrix.push(rowCells);
    }
    const width = Math.max(1, ...matrix.map(row => row.length));
    if (complex) addWarning('table_spans_flattened');
    const text = matrix.map(row => row.map(cell => cleanPlain(cell)).join('\t')).join('\n');
    const lines = [];
    for (let r = 0; r < matrix.length; r++) {
      const row = matrix[r];
      lines.push(`| ${Array.from({ length: width }, (_, c) => row[c] || '').join(' | ')} |`);
      if (r === 0) lines.push(`| ${Array.from({ length: width }, () => '---').join(' | ')} |`);
    }
    return { type: 'table', text, markdown: lines.join('\n') };
  };
  const codeText = element => {
    const zone = element.querySelector?.('.code-block-zone-container');
    let raw;
    if (zone) {
      const lines = [...(zone.querySelectorAll?.('.ace-line') || [])];
      raw = lines.length
        ? lines.map(line => String(line.textContent ?? '')).join('\n')
        : String(zone.innerText ?? zone.textContent ?? '');
    } else {
      const pre = tagOf(element) === 'PRE' ? element : element.querySelector?.('pre');
      if (!pre) return null;
      raw = rawText(pre);
    }
    return raw
      .replace(/[\u200B-\u200D\u2060\uFEFF]/g, '')
      .replace(/\u00A0/g, ' ')
      .replace(/\r\n?/g, '\n');
  };
  const parseBlock = (element, index) => {
    const tag = tagOf(element);
    const hint = blockHint(element);
    const kind = classify(element, hint, tag);
    if (kind.type === 'table') return renderTable(element, hint);
    if (kind.type === 'image') {
      const images = tag === 'IMG' ? [element] : [...(element.querySelectorAll?.('img') || [])].filter(visible);
      const text = images.map(image => cleanPlain(image.getAttribute?.('alt') || image.getAttribute?.('aria-label') || '')).filter(Boolean).join(' ');
      if (!images.length) {
        addMissing({ kind: 'block', blockIndex: index, reason: 'image_element_missing' });
        return { type: 'image', text, markdown: '[Image unavailable]' };
      }
      return { type: 'image', text, markdown: images.map(imageToken).join('\n') };
    }
    if (kind.type === 'code') {
      const extracted = codeText(element);
      if (extracted === null) {
        addMissing({ kind: 'block', blockIndex: index, reason: 'code_surface_missing' });
        return { type: 'code', text: '', markdown: '' };
      }
      const text = extracted.replace(/^\n+|\n+$/g, '');
      const allTicks = text.match(/`+/g) || [];
      const fence = '`'.repeat(Math.max(3, 1 + Math.max(0, ...allTicks.map(run => run.length))));
      const languageMatch = /(?:^|\s)language-([A-Za-z0-9_+#.-]{1,24})(?:\s|$)/.exec(String(element.className || element.getAttribute?.('class') || ''));
      const language = languageMatch ? languageMatch[1] : '';
      return { type: 'code', text, markdown: `${fence}${language}\n${text}\n${fence}` };
    }
    if (kind.type === 'divider') return { type: 'divider', text: '', markdown: '---' };
    if (kind.type === 'unsupported') {
      const text = cleanPlain(rawText(element));
      addMissing({ kind: 'block', blockIndex: index, reason: 'unsupported_block_type', sourceType: kind.sourceType });
      return { type: 'unsupported', sourceType: kind.sourceType, text, markdown: escapeText(text) };
    }
    const text = cleanPlain(rawText(element));
    const list = tag === 'UL' || tag === 'OL';
    if (list && element.children?.length) {
      // Render the items instead of visiting each image twice. inlineMarkdown
      // registers image resources, even if the caller discards its output.
      const items = [...element.children].filter(child => tagOf(child) === 'LI' && visible(child));
      if (items.length) {
        const ordered = tag === 'OL';
        const markdown = items.map((item, i) => {
          const prefix = ordered ? `${i + 1}. ` : '- ';
          return prefix + normalizeInline(inlineMarkdown(item)).replace(/\n/g, '\n  ');
        }).join('\n');
        return { type: kind.type, ordered, text, markdown };
      }
    }
    let markdown = normalizeInline(inlineMarkdown(element));
    if (!list && kind.type === 'list_item') {
      if (element.querySelector?.('ul,ol')) {
        addWarning('nested_list_flattened');
        markdown = markdown.replace(/\n/g, ' ');
      }
      markdown = `${kind.ordered ? '1.' : '-'} ${markdown}`;
    } else if (kind.type === 'heading') {
      markdown = `${'#'.repeat(kind.level)} ${markdown.replace(/\n/g, ' ')}`;
    } else if (kind.type === 'quote') {
      markdown = markdown.split('\n').map(line => `> ${line}`).join('\n');
    }
    return { type: kind.type, ...(kind.level ? { level: kind.level } : {}), ...(kind.type === 'list_item' ? { ordered: Boolean(kind.ordered) } : {}), text, markdown };
  };
  const descendants = (root, selector) => {
    try { return [...root.querySelectorAll(selector)]; } catch { return []; }
  };
  const isScrollable = element => {
    if (!element || typeof element.scrollHeight !== 'number' || typeof element.clientHeight !== 'number') return false;
    return element.scrollHeight > element.clientHeight + 2;
  };
  const findScroller = root => {
    let node = root;
    while (node && node.nodeType === 1) {
      if (isScrollable(node)) {
        const view = node.ownerDocument?.defaultView || globalThis;
        let overflow = '';
        try { overflow = String(view.getComputedStyle?.(node).overflowY || ''); } catch {}
        if (!overflow || /(auto|scroll|overlay)/.test(overflow)) return node;
      }
      node = node.parentElement;
    }
    const pageScroller = document.scrollingElement || document.documentElement;
    return isScrollable(pageScroller) ? pageScroller : null;
  };
  const settleMs = 60;
  const settle = () => new Promise(resolve => setTimeout(resolve, settleMs));
  const inspect = () => {
    const page = pageState();
    const editor = page.editor;
    if (!editor) {
      return {
        ok: false, href: `${location.origin}${location.pathname}`, title: page.title, pageState: page.pageState,
        objectType: 'unknown', structure: 'unknown', blockCount: 0,
        status: page.pageState === 'login' || page.pageState === 'permission' ? 'blocked' : 'unknown',
        reason: page.pageState === 'login' ? 'FEISHU_LOGIN_REQUIRED' :
          page.pageState === 'permission' ? 'FEISHU_PERMISSION_REQUIRED' : 'FEISHU_DOCUMENT_STRUCTURE_UNKNOWN',
        missing: [], warnings: [],
      };
    }
    const visibleBlocks = editor.blocks.filter(visible);
    const hidden = editor.blocks.length - visibleBlocks.length;
    const exists = visibleBlocks.length > 0;
    return {
      ok: exists, href: `${location.origin}${location.pathname}`, title: page.title, pageState: 'document',
      objectType: 'docx', structure: exists ? 'verified' : 'unknown', blockCount: visibleBlocks.length,
      hiddenBlocks: hidden, editorSelector: editor.selector,
      editable: visibleBlocks.some(el => ['text', 'paragraph'].includes(el.dataset?.blockType) &&
        el.dataset.recordId && el.querySelector?.('.ace-line')?.isContentEditable === true),
      status: exists ? (hidden ? 'partial' : 'ok') : 'unknown',
      ...(exists ? {} : { reason: 'FEISHU_BLOCKS_NOT_FOUND' }),
      missing: hidden ? [{ kind: 'block', reason: 'hidden_or_collapsed_blocks', count: hidden }] : [], warnings: [],
    };
  };
  const snapshot = async () => {
    const page = pageState();
    const initial = page.editor;
    if (!initial) return { ...inspect(), blocks: [], markdown: '', resources: [] };
    const root = initial.root;
    let scroller = findScroller(root);
    const warningsLocal = warnings;
    const missingLocal = missing;
    let visibleCount = 0;
    let hiddenCount = 0;
    let unsupportedCount = 0;
    let charsUsed = 0;
    let budgetHit = false;
    let scrollBudgetHit = false;
    let gapSuspected = false;
    let restoreFailed = false;
    let rootLost = false;
    const byId = new Map();
    const ordered = [];
    let changes = 0;
    // Private evidence for the controller, never part of public block refs.
    const evidence = element => {
      if (!options.verifyEdit) return {};
      const values = selector => descendants(element, selector).filter(visible);
      return { proof: {
        links: values('a[href]').map(a => a.href),
        images: values('img').map(img => Boolean(img.complete && img.naturalWidth > 0 && /^https:/.test(img.currentSrc || img.src))),
        rows: values('tr').map(row => [...row.cells].map(cell => cleanPlain(rawText(cell)))),
        bold: values('strong,b').map(el => cleanPlain(rawText(el))),
        code: values('code').map(el => cleanPlain(rawText(el))),
      } };
    };
    // Some tables mount their rows before the cells have content. Accept only
    // additive hydration, never a rewrite of cells we already collected.
    const hydrateTable = (element, old, signature) => {
      if (old.type !== 'table' || old.truncated || element.querySelector?.('img') || old.markdown.includes('\uE000')) return false;
      const fresh = renderTable(element, blockHint(element));
      const cells = fresh.text.split('\n').map(row => row.split('\t'));
      if (fresh.type !== 'table' || fresh.text.length <= old.text.length ||
          !old.text.split('\n').every((row, r) => cells[r] && row.split('\t').every((cell, c) =>
            c < cells[r].length && (!cell || cell === cells[r][c])))) return false;
      const total = charsUsed + fresh.text.length + fresh.markdown.length - old.text.length - old.markdown.length;
      if (total > cfg.maxChars || Math.max(fresh.text.length, fresh.markdown.length) > limits.blockChars) {
        budgetHit = true;
        return false;
      }
      Object.assign(old, fresh, evidence(element), { domSignature: signature });
      charsUsed = total;
      changes++;
      return true;
    };
    const domSignature = element => {
      const images = tagOf(element) === 'IMG' ? [element] : [...(element.querySelectorAll?.('img') || [])];
      return `${blockHint(element)}\u0000${cleanPlain(rawText(element))}\u0000${images.map(image =>
        `${cleanPlain(image.getAttribute?.('alt') || image.getAttribute?.('aria-label') || '')}\u0001${image.currentSrc || image.src || ''}`).join('\u0000')}`;
    };
    const addPass = () => {
      if (!root || root.isConnected === false) { rootLost = true; return []; }
      const blocks = topBlocks(root);
      const seenThisPass = [];
      for (const element of blocks) {
        const id = cleanPlain(element.getAttribute?.('data-block-id'));
        if (!id) { addMissing({ kind: 'block', reason: 'missing_block_id' }); continue; }
        seenThisPass.push(id);
        if (!visible(element)) { hiddenCount++; continue; }
        visibleCount++;
        if (byId.has(id)) {
          const old = byId.get(id);
          const signature = domSignature(element);
          if (signature !== old.block.domSignature && !hydrateTable(element, old.block, signature)) {
            gapSuspected = true;
            addMissing({ kind: 'block', blockIndex: old.index, reason: 'block_changed_during_scroll', sourceType: id });
          }
          continue;
        }
        if (ordered.length >= cfg.maxBlocks || charsUsed >= cfg.maxChars || charsUsed >= limits.documentChars) {
          budgetHit = true;
          break;
        }
        const imagesBefore = collectImages.length;
        const index = ordered.length;
        const block = parseBlock(element, index);
        const signature = domSignature(element);
        if (block.text.length > limits.blockChars || block.markdown.length > limits.blockChars) {
          block.text = block.text.slice(0, limits.blockChars);
          block.markdown = block.markdown.slice(0, limits.blockChars);
          block.truncated = true;
          addMissing({ kind: 'block', blockIndex: index, reason: 'block_budget_exceeded' });
        }
        const mass = block.text.length + block.markdown.length;
        if (charsUsed + mass > cfg.maxChars || charsUsed + mass > limits.documentChars) {
          collectImages.length = imagesBefore;
          budgetHit = true;
          break;
        }
        if (block.type === 'unsupported') unsupportedCount++;
        charsUsed += mass;
        const stored = { ...block, id, stable: true, index, domSignature: signature,
          record: element.getAttribute?.('data-record-id') || null, ...evidence(element) };
        byId.set(id, { block: stored, index });
        ordered.push(stored);
        changes++;
      }
      return seenThisPass;
    };
    // A not-yet-scrollable editor is not proof of a short document. Wait for
    // a quiet tail and rediscover the scroll parent as the virtualizer mounts.
    const quietMs = 300;
    if (cfg.scroll && !scroller) {
      // Bound the number of polls even if the wall clock stops or goes back.
      let polls = 0, quietPolls = 0;
      const maxPolls = Math.ceil(cfg.budgetMs / settleMs);
      let signature = root.textContent;
      while (!scroller && quietPolls * settleMs < quietMs && polls < maxPolls && Date.now() < deadline) {
        await settle();
        polls++;
        scroller = findScroller(root);
        const next = root.textContent;
        quietPolls = next === signature ? quietPolls + 1 : 0;
        signature = next;
      }
      if (polls >= maxPolls || Date.now() >= deadline) scrollBudgetHit = true;
    }
    const initialScroll = scroller?.scrollTop ?? 0;
    let bottomReached = !scroller && !scrollBudgetHit;
    let scrollAttempted = false;
    let scrollSteps = 0;
    if (!(scroller && cfg.scroll)) addPass();
    try {
      if (scroller && !budgetHit) {
        if (!cfg.scroll) {
          addMissing({ kind: 'document', reason: 'scroll_not_enabled' });
        } else {
          scrollAttempted = true;
          try { scroller.scrollTop = 0; } catch { rootLost = true; }
          await settle();
          let previousPass = addPass();
          let quietSince;
          while (!rootLost && !budgetHit && Date.now() < deadline && scrollSteps < cfg.maxSteps) {
            const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
            const atBottom = scroller.scrollTop >= maxScroll - 1;
            if (atBottom) {
              quietSince ??= Date.now();
              if (Date.now() - quietSince >= quietMs && previousPass.length) { bottomReached = true; break; }
              await settle();
              scrollSteps++;
              const before = changes;
              const pass = addPass();
              if (changes !== before || !pass.length || pass.at(-1) !== previousPass.at(-1) ||
                  Math.abs(scroller.scrollHeight - scroller.clientHeight - maxScroll) > 1) {
                quietSince = undefined;
              }
              previousPass = pass;
              if (Date.now() >= deadline || scrollSteps >= cfg.maxSteps) { scrollBudgetHit = true; break; }
              continue;
            }
            quietSince = undefined;
            const before = ordered.length;
            const next = Math.min(maxScroll, scroller.scrollTop + Math.max(160, Math.floor(scroller.clientHeight * 0.6)));
            const oldTop = scroller.scrollTop;
            try { scroller.scrollTop = next; } catch { rootLost = true; break; }
            await settle();
            scrollSteps++;
            if (scroller.scrollTop <= oldTop + 1) {
              scrollBudgetHit = true;
              addMissing({ kind: 'document', reason: 'scroll_stalled' });
              break;
            }
            const pass = addPass();
            if (before !== ordered.length) {
              const overlap = pass.some(id => previousPass.includes(id));
              if (previousPass.length && !overlap) {
                gapSuspected = true;
                addMissing({ kind: 'document', reason: 'possible_scroll_gap' });
              }
              previousPass = pass;
            } else {
              previousPass = pass.length ? pass : previousPass;
            }
          }
          if (!bottomReached && (rootLost || scrollBudgetHit || budgetHit || Date.now() >= deadline || scrollSteps >= cfg.maxSteps)) {
            scrollBudgetHit = true;
          }
        }
      }
    } finally {
      if (scroller && scrollAttempted) {
        try {
          scroller.scrollTop = initialScroll;
          if (Math.abs(scroller.scrollTop - initialScroll) > 1) restoreFailed = true;
        } catch { restoreFailed = true; }
      }
    }
    if (!rootLost && root && scroller && cfg.scroll && scrollAttempted && !bottomReached && !scrollBudgetHit && !budgetHit) {
      scrollBudgetHit = true;
    }
    if (rootLost) addMissing({ kind: 'document', reason: 'editor_root_lost' });
    if (budgetHit) addMissing({ kind: 'document', reason: 'block_budget_exceeded' });
    if (scrollBudgetHit) addMissing({ kind: 'document', reason: 'scroll_budget_exhausted' });
    if (restoreFailed) addMissing({ kind: 'document', reason: 'scroll_restore_failed' });
    if (hiddenCount) addMissing({ kind: 'block', reason: 'hidden_or_collapsed_blocks', count: hiddenCount });
    if (gapSuspected) addWarning('scroll_overlap_unconfirmed');
    if (unsupportedCount) addWarning('unsupported_blocks_preserved_as_text');
    for (const block of ordered) {
      if (block.type === 'table' && block.text.split('\n').some(row => !row.trim())) {
        addMissing({ kind: 'block', blockIndex: block.index, reason: 'table_empty_row_unverified' });
      }
    }

    // Resolve image placeholders after collecting all blocks once. Resource data
    // is never logged; the host writes validated bytes to its private export dir.
    const resources = [];
    const referencedImages = new Set();
    for (const block of ordered) {
      for (const match of block.markdown.matchAll(/\uE000FSIMG:(\d+)\uE001/g)) referencedImages.add(Number(match[1]));
    }
    const allowedImageHost = host => host === location.hostname || /\.(feishu\.cn|feishucdn\.com|larksuitecdn\.com)$/i.test(host);
    const b64 = bytes => {
      let out = '';
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) out += String.fromCharCode(...bytes.subarray(i, i + chunk));
      return btoa(out);
    };
    const mimeAllowed = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
    const extFor = mime => ({ 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }[mime]);
    // Check headers first, then enforce both budgets on the decoded stream.
    // Content-Length can be absent, compressed or smaller than the actual body.
    const downloadImage = async (source, remaining) => {
      const now = Date.now();
      const timeLeft = Math.min(2500, deadline - now);
      if (timeLeft <= 0) return { reason: 'image_budget_timeout' };
      const signal = AbortSignal.timeout(timeLeft);
      const response = await fetch(source.url, {
        credentials: source.sameOrigin ? 'same-origin' : 'omit', redirect: 'error', signal,
      });
      const reader = response.body?.getReader();
      let finished = false;
      try {
        if (!response.ok) return { reason: `image_http_${response.status}` };
        const mime = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
        if (!mimeAllowed.has(mime)) return { reason: 'image_type_unsupported' };
        if (!reader) return { reason: 'image_unavailable' };
        const cap = Math.min(MAX_IMAGE_BYTES, remaining);
        const oversize = remaining < MAX_IMAGE_BYTES ? 'image_budget_exceeded' : 'image_too_large';
        const length = Number(response.headers.get('content-length'));
        if (length > cap && !response.headers.get('content-encoding')) return { reason: oversize };
        let data = new Uint8Array(Math.min(cap, 16384));
        let size = 0;
        while (true) {
          const { done, value } = await reader.read();
          // Queued chunks may keep resolving before the abort timer can fire.
          if (signal.aborted || Date.now() >= now + timeLeft) return { reason: 'image_timeout' };
          if (done) { finished = true; break; }
          if (size + value.byteLength > cap) return { reason: oversize };
          if (size + value.byteLength > data.length) {
            const next = new Uint8Array(Math.min(cap, Math.max(data.length * 2, size + value.byteLength)));
            next.set(data);
            data = next;
          }
          data.set(value, size);
          size += value.byteLength;
        }
        return { mime, bytes: data.subarray(0, size), reason: '' };
      } finally {
        // An already aborted fetch may reject cancellation. Keep the original
        // reason and don't wait for network teardown to finish the export.
        if (reader && !finished) reader.cancel().catch(() => {});
        reader?.releaseLock();
      }
    };
    const signatureOk = (mime, bytes) => {
      if (mime === 'image/png') return bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a;
      if (mime === 'image/jpeg') return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
      if (mime === 'image/gif') return bytes.length >= 6 && (String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5]) === 'GIF87a' || String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5]) === 'GIF89a');
      if (mime === 'image/webp') return bytes.length >= 12 && String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) === 'RIFF' && String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]) === 'WEBP';
      return false;
    };
    let imageBytesUsed = 0;
    for (const image of collectImages) {
      if (!cfg.includeImages) {
        resources.push({ index: image.index, status: 'not_requested', alt: image.alt });
        continue;
      }
      if (!referencedImages.has(image.index)) {
        addMissing({ kind: 'image', index: image.index, reason: 'image_not_referenced' });
        resources.push({ index: image.index, status: 'missing', alt: image.alt, reason: 'image_not_referenced' });
        continue;
      }
      let reason = '';
      let mime = '';
      let bytes;
      let fetched;
      try {
        const raw = image.src;
        if (imageBytesUsed >= MAX_IMAGE_TOTAL) reason = 'image_budget_exceeded';
        else if (!raw) reason = 'image_source_missing';
        else {
          const resolved = new URL(raw, location.href);
          if (resolved.protocol === 'data:') {
            const match = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=\s]+)$/i.exec(raw);
            if (!match) reason = 'image_data_unsupported';
            else {
              mime = match[1].toLowerCase();
              const encoded = match[2].replace(/\s+/g, '');
              if (encoded.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4) reason = 'image_too_large';
              else {
                const binary = atob(encoded);
                if (binary.length > MAX_IMAGE_BYTES) reason = 'image_too_large';
                else {
                  bytes = new Uint8Array(binary.length);
                  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
                }
              }
            }
          } else if (resolved.protocol === 'blob:') {
            if (resolved.origin !== location.origin) reason = 'image_blob_cross_origin';
            else fetched = { url: raw, sameOrigin: true };
          } else if (resolved.protocol === 'https:' && allowedImageHost(resolved.hostname)) {
            fetched = { url: resolved.href, sameOrigin: resolved.origin === location.origin };
          } else reason = resolved.protocol === 'https:' ? 'image_host_not_allowed' : 'image_url_unsupported';
        }
        if (fetched) ({ reason, mime, bytes } = await downloadImage(fetched, MAX_IMAGE_TOTAL - imageBytesUsed));
        if (bytes && !reason) {
          if (!signatureOk(mime, bytes)) reason = 'image_signature_mismatch';
          else if (imageBytesUsed + bytes.length > MAX_IMAGE_TOTAL) reason = 'image_budget_exceeded';
          else imageBytesUsed += bytes.length;
        }
      } catch (error) {
        reason = /abort|timeout/i.test(String(error?.name || error?.message || '')) ? 'image_timeout' : 'image_fetch_failed';
      }
      if (reason || !bytes) {
        addMissing({ kind: 'image', index: image.index, reason: reason || 'image_unavailable' });
        resources.push({ index: image.index, status: 'missing', alt: image.alt, reason: reason || 'image_unavailable' });
      } else {
        const ext = extFor(mime);
        const path = `images/img-${String(image.index + 1).padStart(4, '0')}.${ext}`;
        resources.push({ index: image.index, status: 'ok', alt: image.alt, path, mimeType: mime,
          bytes: bytes.length, data: b64(bytes) });
      }
    }
    for (const block of ordered) {
      block.markdown = block.markdown.replace(/\uE000FSIMG:(\d+)\uE001/g, (_, rawIndex) => {
        const resource = resources[Number(rawIndex)];
        const alt = escapeAlt(resource?.alt || '');
        if (cfg.includeImages && resource?.status === 'ok') return `![${alt}](${resource.path})`;
        return alt ? `[Image: ${alt}]` : '[Image]';
      });
    }
    const joinBlocks = blocks => {
      let out = '';
      let previous;
      for (const block of blocks) {
        const piece = block.markdown;
        if (!piece) { previous = block; continue; }
        if (out) {
          if (previous?.type === 'list_item' && block.type === 'list_item' && previous.ordered === block.ordered) out += '\n';
          else out += '\n\n';
        }
        out += piece;
        previous = block;
      }
      return out ? `${out}\n` : '';
    };
    const partial = missingLocal.length > 0 || budgetHit || scrollBudgetHit || rootLost || restoreFailed ||
      (hiddenCount > 0) || unsupportedCount > 0 || budgetHit || warningsLocal.length > 0;
    const publicBlocks = ordered.map(block => ({
      id: block.id, index: block.index, type: block.type, stable: true,
      ...(block.record ? { record: block.record } : {}), ...(block.proof ? { proof: block.proof } : {}),
      ...(block.level ? { level: block.level } : {}),
      ...(block.ordered !== undefined ? { ordered: block.ordered } : {}),
      ...(block.sourceType ? { sourceType: block.sourceType } : {}),
      ...(block.truncated ? { truncated: true } : {}),
      text: block.text, markdown: block.markdown,
    }));
    return {
      ok: publicBlocks.length > 0,
      status: !publicBlocks.length ? (missingLocal.length || budgetHit || scrollBudgetHit ? 'partial' : 'unknown') : partial ? 'partial' : 'ok',
      ...(!publicBlocks.length && !missingLocal.length && !budgetHit && !scrollBudgetHit ? { reason: 'FEISHU_BLOCKS_NOT_FOUND' } : {}),
      href: `${location.origin}${location.pathname}`, title: page.title, pageState: 'document',
      objectType: 'docx', structure: 'verified', editorSelector: initial.selector,
      blockCount: publicBlocks.length, hiddenBlocks: hiddenCount,
      blocks: publicBlocks,
      markdown: joinBlocks(ordered),
      resources: cfg.includeImages ? resources : [],
      missing: missingLocal, warnings: warningsLocal,
      coverage: { scrollAttempted, bottomReached, scrollSteps },
    };
  };
  try {
    const result = cfg.op === 'inspect' ? inspect() : await snapshot();
    result.durationMs = Date.now() - startedAt;
    return result;
  } catch (error) {
    return {
      ok: false, status: 'unknown', reason: 'FEISHU_EXTRACTION_FAILED',
      href: `${location.origin}${location.pathname}`, title: cleanPlain(document.title).slice(0, 300),
      pageState: 'unknown', objectType: 'unknown', structure: 'unknown', blocks: [], markdown: '', resources: [],
      missing: [{ kind: 'document', reason: 'FEISHU_EXTRACTION_FAILED' }], warnings: [],
      error: String(error?.message || error).slice(0, 300), durationMs: Date.now() - startedAt,
    };
  }
}

export function clearFeishu(state) {
  if (!state) return;
  clearTimeout(state.feishuEditTimer);
  delete state.feishuEditTimer;
  delete state.feishuEdit;
  delete state.feishu;
}

function publicBlock(snapshot, block) {
  const prefix = `fs:${snapshot.id}:`;
  return {
    blockRef: `${prefix}${block.index}`,
    index: block.index,
    type: block.type,
    stable: true,
    ...(block.level ? { level: block.level } : {}),
    ...(block.ordered !== undefined ? { ordered: block.ordered } : {}),
    ...(block.sourceType ? { sourceType: block.sourceType } : {}),
    ...(block.truncated ? { truncated: true } : {}),
    text: block.text,
    markdown: block.markdown,
  };
}

function normalizedQuery(args) {
  return {
    op: args.op,
    ...(args.op === 'find' ? {
      heading: args.heading ?? null, text: args.text ?? null, type: args.type ?? null,
    } : {}),
  };
}

// Compare the portion that determines reading completeness and content. URL is
// checked separately by the controller's location and revision checks.
export function feishuFingerprint(page) {
  return JSON.stringify({
    status: page.status,
    blocks: (page.blocks ?? []).map(block => [block.id, block.record, block.type, block.level ?? null, block.ordered ?? null, block.sourceType ?? null, block.text, block.markdown]),
    missing: page.missing ?? [],
    warnings: page.warnings ?? [],
  });
}

// Structured-clone scalars can be compared without serializing the whole
// document on every continuation. Keep the JSON path for unexpected shapes.
function scalarBlock(block) {
  return (block.id == null || typeof block.id === 'string') && (block.record == null || typeof block.record === 'string') &&
    typeof block.type === 'string' && (block.level == null || Number.isFinite(block.level)) &&
    (block.ordered == null || typeof block.ordered === 'boolean') &&
    (block.sourceType == null || typeof block.sourceType === 'string') &&
    typeof block.text === 'string' && typeof block.markdown === 'string';
}

function metadataKey(page) {
  return JSON.stringify({ status: page.status, missing: page.missing ?? [], warnings: page.warnings ?? [] });
}

function matchesSnapshot(snapshot, page) {
  if (snapshot.fingerprint !== undefined) return snapshot.fingerprint === feishuFingerprint(page);
  const blocks = page.blocks ?? [];
  if (blocks.length !== snapshot.blocks.length || metadataKey(page) !== snapshot.metadataKey) return false;
  for (let i = 0; i < blocks.length; i++) {
    const a = snapshot.blocks[i], b = blocks[i];
    if (!scalarBlock(b)) return feishuFingerprint({ blocks: snapshot.blocks }) === feishuFingerprint({ blocks });
    if ((a.id ?? null) !== (b.id ?? null) || (a.record ?? null) !== (b.record ?? null) || a.type !== b.type ||
        a.text !== b.text || a.markdown !== b.markdown || (a.level ?? null) !== (b.level ?? null) ||
        (a.ordered ?? null) !== (b.ordered ?? null) || (a.sourceType ?? null) !== (b.sourceType ?? null)) return false;
  }
  return true;
}

export function createFeishuSnapshot(state, args, page, now = Date.now()) {
  const blocks = page.blocks ?? [];
  const scalar = blocks.every(scalarBlock);
  const snapshot = {
    id: crypto.randomUUID(),
    createdAt: now,
    expires: now + FEISHU_SNAPSHOT_TTL_MS,
    fingerprint: scalar ? undefined : feishuFingerprint(page),
    metadataKey: scalar ? metadataKey(page) : undefined,
    docKey: args.pageKey,
    complete: page.status === 'ok' && page.coverage?.bottomReached === true,
    blocks: scalar ? blocks.map(block => ({ ...block })) : blocks,
    tokens: new Map(),
    byPointer: new Map(),
  };
  state.feishu = snapshot;
  return snapshot;
}

export function getFeishuSnapshot(state, args, page, now = Date.now()) {
  const existing = state.feishu;
  if (!existing) throw new Error('FEISHU_CURSOR_EXPIRED: read without cursor to start a new snapshot');
  if (existing.expires <= now) {
    clearFeishu(state);
    throw new Error('FEISHU_CURSOR_EXPIRED: read without cursor to start a new snapshot');
  }
  const pointer = existing.tokens.get(args.cursor);
  if (!pointer) throw new Error('FEISHU_CURSOR_INVALID: use a cursor returned by this tab and snapshot');
  const query = normalizedQuery(args);
  if (keyMismatch(pointer.query, query) || pointer.docKey !== args.pageKey) {
    throw new Error('FEISHU_CURSOR_MISMATCH: repeat the cursor with the same operation and filters');
  }
  if (existing.docKey !== args.pageKey) {
    clearFeishu(state);
    throw new Error('FEISHU_DOC_CHANGED: the tab is on another document; start without cursor');
  }
  if (!matchesSnapshot(existing, page)) {
    clearFeishu(state);
    throw new Error('FEISHU_DOC_CHANGED: document content or coverage changed; read again without cursor');
  }
  existing.expires = now + FEISHU_SNAPSHOT_TTL_MS;
  return { snapshot: existing, pointer };
}

function keyMismatch(a, b) {
  return JSON.stringify(a) !== JSON.stringify(b);
}

function issueCursor(snapshot, pointer) {
  // A snapshot belongs to one query. Its continuations already check that query.
  const key = pointer.offset;
  const existing = snapshot.byPointer.get(key);
  if (existing) return existing;
  const token = crypto.randomUUID();
  snapshot.tokens.set(token, pointer);
  snapshot.byPointer.set(key, token);
  if (snapshot.tokens.size > 128) {
    const oldest = snapshot.tokens.keys().next().value;
    const old = snapshot.tokens.get(oldest);
    snapshot.tokens.delete(oldest);
    snapshot.byPointer.delete(old.offset);
  }
  return token;
}

export function pageFeishuRead(state, args, page, now = Date.now()) {
  const pageKey = args.pageKey;
  let snapshot;
  let pointer;
  if (args.cursor) {
    ({ snapshot, pointer } = getFeishuSnapshot(state, args, page, now));
  } else {
    if (!page.ok || !['ok', 'partial'].includes(page.status)) return page;
    snapshot = createFeishuSnapshot(state, args, page, now);
    pointer = { query: normalizedQuery(args), docKey: pageKey, offset: 0 };
  }
  const query = pointer.query;
  const maxChars = args.maxChars ?? 50000;
  const maxBlocks = args.maxBlocks ?? 80;
  let rows = snapshot.matches;
  if (query.op === 'find' && !rows) {
    const headingsOnly = query.text === null && query.type === null;
    rows = [];
    let currentHeading;
    const needle = query.text ? query.text.toLocaleLowerCase() : null;
    const headingNeedle = query.heading ? query.heading.toLocaleLowerCase() : null;
    for (const block of snapshot.blocks) {
      if (block.type === 'heading') {
        if (headingNeedle === null || block.text.toLocaleLowerCase().includes(headingNeedle)) {
          currentHeading = `fs:${snapshot.id}:${block.index}`;
          if (headingsOnly) rows.push({ block, headingRef: null });
        } else if (headingNeedle !== null) {
          // A non-matching heading ends a matching section.
          currentHeading = null;
        }
      }
      if (headingsOnly) continue;
      if (headingNeedle !== null && !currentHeading) continue;
      if (query.type !== null && block.type !== query.type) continue;
      if (needle !== null && !block.text.toLocaleLowerCase().includes(needle)) continue;
      rows.push({ block, headingRef: currentHeading });
    }
    if (snapshot.fingerprint === undefined) snapshot.matches = rows;
  }
  const total = rows ? rows.length : snapshot.blocks.length;
  const returned = [];
  let used = 0;
  let index = pointer.offset;
  while (index < total && returned.length < maxBlocks) {
    const item = publicBlock(snapshot, rows ? rows[index].block : snapshot.blocks[index]);
    if (rows) item.headingRef = rows[index].headingRef ?? null;
    const mass = item.text.length + item.markdown.length;
    if (used + mass > maxChars) {
      if (!returned.length) throw new Error(`FEISHU_PAGE_TOO_SMALL: one block needs ${mass} characters; raise maxChars up to 100000`);
      break;
    }
    returned.push(item);
    used += mass;
    index++;
  }
  const nextCursor = index < total ? issueCursor(snapshot, {
    query, docKey: pageKey, offset: index,
  }) : null;
  return {
    status: page.status,
    ...(page.reason ? { reason: page.reason } : {}),
    blocks: query.op === 'blocks' ? returned : undefined,
    matches: query.op === 'find' ? returned : undefined,
    matched: total,
    returned: returned.length,
    scannedBlocks: snapshot.blocks.length,
    nextCursor,
    coverage: page.coverage ?? null,
    missing: page.missing ?? [],
    warnings: page.warnings ?? [],
  };
}
