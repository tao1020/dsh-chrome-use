import { zipSync, strToU8 } from 'fflate';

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

export function tableBytes(format, headers, rows) {
  if (format === 'json') return JSON.stringify({ headers, rows });
  const lines = headers.length ? [headers, ...rows] : rows;
  if (format === 'xlsx') return workbook(lines);
  if (format !== 'csv') throw new Error('INVALID_ARGUMENT: table format');
  const cell = v => `"${/^(?:\s*[=+@\-＝＋－＠]|[\t\r\n])/.test(v) ? "'" : ''}${v.replaceAll('"', '""')}"`;
  return '\ufeff' + lines.map(row => row.map(cell).join(',')).join('\r\n');
}
