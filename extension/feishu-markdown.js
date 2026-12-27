// Only this renderer constructs HTML. The wire carries Markdown, not HTML.
const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = value => value.replace(/[&<>"']/g, c => entities[c]);

function unsupported() {
  throw new Error('Unsupported or malformed Feishu Markdown');
}

function safeLink(raw) {
  if (raw.length > 4096 || !/^https:\/\/[^/]/i.test(raw) || /[\s\\<>"'()]/.test(raw)) unsupported();
  let url;
  try {
    url = new URL(raw);
  } catch {
    unsupported();
  }
  if (url.username || url.password || url.protocol !== 'https:') unsupported();
  return url.href;
}

// Consume tokens from the current position only. No recursion or rescanning for
// alternate closing delimiters; labels and bold spans contain plain text only.
function inline(source, links, marks) {
  const token = /`([^`]+)`|\*\*([^*`\[\]]+)\*\*|\[([^\[\]`*]+)\]\(([^()]*)\)|\[[A-Za-z0-9–,-]+\](?!\()|[^`*\[\]]+/y;
  let html = '', text = '';
  for (let pos = 0; pos < source.length; pos = token.lastIndex) {
    const match = token.exec(source);
    if (!match) unsupported();
    const [raw, code, bold, label, target] = match;
    const value = code ?? bold ?? label ?? raw;
    if (code === undefined) {
      if (/~~|__|(?:^|\s)_[^_]+_(?=\s|$)|<\/?[a-z!]|<\?/i.test(value)) unsupported();
      if ((bold || label) && !value.trim()) unsupported();
    }
    const escaped = escapeHtml(value);
    text += value;
    if (code || bold) (marks[code ? 'code' : 'bold'] ??= []).push(value);
    if (code) html += `<code>${escaped}</code>`;
    else if (bold) html += `<strong>${escaped}</strong>`;
    else if (label) {
      const href = safeLink(target);
      links.push(href);
      html += `<a href="${escapeHtml(href)}">${escaped}</a>`;
    } else html += escaped;
  }
  return { html, text };
}

function cells(line) {
  if (line.includes('\\|') || line.includes('![')) unsupported();
  const parts = line.replace(/^\||\|$/g, '').split('|');
  if (parts.length > 64) unsupported();
  return parts.map(cell => cell.trim());
}

function table(lines, start, links, marks) {
  const header = cells(lines[start]);
  const rule = cells(lines[start + 1]);
  if (header.length !== rule.length || !rule.every(cell => /^:?-{3,}:?$/.test(cell))) unsupported();
  const rows = [];
  function row(parts, tag) {
    if (parts.length !== header.length) unsupported();
    const values = parts.map(cell => inline(cell, links, marks));
    rows.push(values.map(cell => cell.text));
    return '<tr>' + values.map(cell => `<${tag}>${cell.html}</${tag}>`).join('') + '</tr>';
  }
  let html = `<table><thead>${row(header, 'th')}</thead><tbody>`;
  let next = start + 2;
  while (lines[next]?.includes('|')) html += row(cells(lines[next++]), 'td');
  return { html: html + '</tbody></table>', rows, next };
}

export function renderFeishuMarkdown(markdown, images = []) {
  if (typeof markdown !== 'string' || markdown.length > 256_000 || !Array.isArray(images) ||
      images.length > 12 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u2028\u2029]/.test(markdown)) unsupported();
  const lines = markdown.split(/\r\n?|\n/);
  if (lines.length > 10_000) unsupported();
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.length > 32_768 || (/^[ \t]/.test(line) && line.trim())) unsupported();
    lines[i] = line.trim();
  }
  const blocks = [], fragments = [];
  let list = '', used = 0, imageChars = 0;
  function switchList(tag) {
    if (list === tag) return;
    if (list) fragments.push(`</${list}>`);
    if (tag) fragments.push(`<${tag}>`);
    list = tag;
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const item = /^(?:([-+*])|\d{1,9}\.)\s+(.+)$/.exec(line);
    switchList(item ? (item[1] ? 'ul' : 'ol') : '');
    if (!line) continue;
    const links = [];
    const marks = {};
    const image = /^!\[([^\[\]]*)\]\(image:([1-9]\d*)\)$/.exec(line);
    if (image) {
      const src = images[used++];
      if (Number(image[2]) !== used || typeof src !== 'string' || (imageChars += src.length) > 4_700_000 ||
          !/^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/.test(src) ||
          (src.length - src.indexOf(',') - 1) % 4 !== 0) throw new Error('Invalid Feishu Markdown image');
      fragments.push(`<p><img src="${src}" alt="${escapeHtml(image[1])}"></p>`);
      blocks.push({ type: 'image', text: '' });
      continue;
    }
    if (line.includes('![') || /^(?:>|~~~|---+$|===+$|\$\$)/.test(line)) unsupported();
    if (line.includes('|') && lines[i + 1]?.includes('|') && /^\|?\s*:?-{2}/.test(lines[i + 1])) {
      if (item || /^#{1,6}\s/.test(line)) unsupported();
      const { html, rows, next } = table(lines, i, links, marks);
      fragments.push(html);
      blocks.push({ type: 'table', text: rows.map(row => row.join('\t')).join('\n'), rows });
      i = next - 1;
    } else {
      if (/^\||\|$/.test(line)) unsupported();
      const heading = /^(#{1,6})\s+(.+)$/.exec(line);
      if (!heading && /^#+(?:\s|$)/.test(line)) unsupported();
      const level = heading?.[1].length;
      const tag = item ? 'li' : heading ? `h${level}` : 'p';
      const { html, text } = inline(item?.[2] ?? heading?.[2] ?? line, links, marks);
      fragments.push(`<${tag}>${html}</${tag}>`);
      if (item) blocks.push({ type: 'list_item', ordered: list === 'ol', text });
      else if (heading) blocks.push({ type: 'heading', level, text });
      else blocks.push({ type: 'paragraph', text });
    }
    if (links.length) blocks.at(-1).links = links;
    Object.assign(blocks.at(-1), marks);
  }
  switchList('');
  if (!blocks.length || used !== images.length) unsupported();
  return { html: fragments.join(''), text: blocks.map(block => block.text).join('\n'), blocks };
}
