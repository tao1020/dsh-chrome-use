import { zipSync, strToU8 } from 'fflate';
import { nativeCore, nativeJob } from './native.js';

const xml = text => text.toWellFormed().replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '�')
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

// Text cells only. No formulas, hyperlinks, external references or macros.
function workbook(lines) {
  const ns = 'http://schemas.openxmlformats.org';
  const sheet = `${ns}/spreadsheetml/2006/main`;
  const rel = `${ns}/officeDocument/2006/relationships`;
  const types = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  const relationship = (type, target) => strToU8(`<Relationships xmlns="${ns}/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/${type}" Target="${target}"/></Relationships>`);
  const rows = lines.map(row => `<row>${row.map(v => `<c t="inlineStr"><is><t xml:space="preserve">${xml(v)}</t></is></c>`).join('')}</row>`);
  return zipSync({
    '[Content_Types].xml': strToU8(`<Types xmlns="${ns}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${types}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${types}.worksheet+xml"/></Types>`),
    '_rels/.rels': relationship('officeDocument', 'xl/workbook.xml'),
    'xl/workbook.xml': strToU8(`<workbook xmlns="${sheet}" xmlns:r="${rel}"><sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets></workbook>`),
    'xl/_rels/workbook.xml.rels': relationship('worksheet', 'worksheets/sheet1.xml'),
    'xl/worksheets/sheet1.xml': strToU8(`<worksheet xmlns="${sheet}"><sheetData>${rows.join('')}</sheetData></worksheet>`),
  }, { level: 1 });
}

function jsBytes(format, lines) {
  if (format === 'xlsx') return workbook(lines);
  if (format !== 'csv') throw new Error('INVALID_ARGUMENT: table format');
  const cell = v => `"${/^(?:\s*[=+@\-＝＋－＠]|[\t\r\n])/.test(v) ? "'" : ''}${v.replaceAll('"', '""')}"`;
  return '\ufeff' + lines.map(row => row.map(cell).join(',')).join('\r\n');
}

// JSON.stringify escapes lone surrogates. XLSX and UTF-8 file writes already
// replace them with U+FFFD. Decode candidates first to preserve literal \\ud800.
const surrogate = /\\ud[89a-f]/i;
function fileRows(rows) {
  return rows.map(row => surrogate.test(row)
    ? JSON.stringify(JSON.parse(row).map(cell => cell.toWellFormed())) : row);
}

export function tableBytes(format, headers, rows) {
  if (format === 'json') return JSON.stringify({ headers, rows });
  const lines = headers.length ? [headers, ...rows] : rows;
  const core = nativeCore();
  if (core && (format === 'csv' || format === 'xlsx')) {
    const encoded = lines.map(row => JSON.stringify(row));
    if (format === 'xlsx') return core.tableXlsx(fileRows(encoded));
    // The synchronous CSV API returns a JS string, not UTF-8 bytes.
    if (!encoded.some(row => surrogate.test(row))) return core.tableCsv(encoded);
  }
  return jsBytes(format, lines);
}

// Collector rows are the exact JSON strings used for size checks and dedup.
export async function collectedBytes(format, headers, rows, signal) {
  signal.throwIfAborted();
  const header = JSON.stringify(headers);
  if (format === 'json') return `{"headers":${header},"rows":[${rows.join(',')}]}`;
  if (format !== 'csv' && format !== 'xlsx') throw new Error('INVALID_ARGUMENT: table format');
  const lines = headers.length ? [header, ...rows] : rows;
  const core = nativeCore();
  if (core) return nativeJob(signal, () => core.tableFileAsync(fileRows(lines), format === 'xlsx'));
  return jsBytes(format, lines.map(row => JSON.parse(row)));
}
