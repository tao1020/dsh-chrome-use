//! Input is one JSON array per row, already encoded by the collector for its
//! size limit. Only the current row and the compressed output need decoding/storage.
use napi::{
    bindgen_prelude::{AsyncTask, Buffer},
    Env, Error, Result, Task,
};
use napi_derive::napi;
use serde::Deserialize;
use std::borrow::Cow;
use std::io::{BufWriter, Cursor, Write};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

#[derive(Deserialize)]
struct Cell<'a>(#[serde(borrow)] Cow<'a, str>);

fn decode(row: &str) -> Result<Vec<Cell<'_>>> {
    serde_json::from_str(row).map_err(|_| Error::from_reason("INVALID_ARGUMENT: table row"))
}

fn dangerous(text: &str) -> bool {
    // ECMAScript \s includes BOM but excludes NEL (unlike Rust's is_whitespace).
    text.starts_with(['\t', '\r', '\n'])
        || text
            .trim_start_matches(|c: char| c == '\u{feff}' || (c != '\u{85}' && c.is_whitespace()))
            .starts_with(['=', '+', '@', '-', '＝', '＋', '－', '＠'])
}

#[napi]
pub fn table_csv(rows: Vec<String>) -> Result<String> {
    let mut csv = String::with_capacity(3 + rows.iter().map(String::len).sum::<usize>());
    csv.push('\u{feff}');
    for (i, row) in rows.into_iter().enumerate() {
        if i > 0 {
            csv.push_str("\r\n");
        }
        for (j, Cell(text)) in decode(&row)?.into_iter().enumerate() {
            if j > 0 {
                csv.push(',');
            }
            csv.push('"');
            if dangerous(&text) {
                csv.push('\'');
            }
            for part in text.split_inclusive('"') {
                csv.push_str(part);
                if part.ends_with('"') {
                    csv.push('"');
                }
            }
            csv.push('"');
        }
    }
    Ok(csv)
}

fn xml(out: &mut impl Write, text: &str) -> std::io::Result<()> {
    let mut start = 0;
    for (i, c) in text.char_indices() {
        let escape = match c {
            '&' => "&amp;",
            '<' => "&lt;",
            '>' => "&gt;",
            '\0'..='\x08' | '\x0b' | '\x0c' | '\x0e'..='\x1f' | '\u{fffe}' | '\u{ffff}' => "�",
            _ => continue,
        };
        out.write_all(&text.as_bytes()[start..i])?;
        out.write_all(escape.as_bytes())?;
        start = i + c.len_utf8();
    }
    out.write_all(&text.as_bytes()[start..])
}

const PARTS: [(&str, &str); 4] = [
    (
        "[Content_Types].xml",
        concat!(
            r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">"#,
            r#"<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>"#,
            r#"<Default Extension="xml" ContentType="application/xml"/>"#,
            r#"<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>"#,
            r#"<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>"#,
        ),
    ),
    (
        "_rels/.rels",
        concat!(
            r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">"#,
            r#"<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>"#,
        ),
    ),
    (
        "xl/workbook.xml",
        concat!(
            r#"<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">"#,
            r#"<sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets></workbook>"#,
        ),
    ),
    (
        "xl/_rels/workbook.xml.rels",
        concat!(
            r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">"#,
            r#"<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>"#,
        ),
    ),
];

#[napi]
pub fn table_xlsx(rows: Vec<String>) -> Result<Buffer> {
    let options = SimpleFileOptions::default()
        .compression_method(CompressionMethod::Deflated)
        .compression_level(Some(1));
    let mut archive = ZipWriter::new(Cursor::new(Vec::new()));
    let zip_error = |e: zip::result::ZipError| Error::from_reason(e.to_string());
    for (name, body) in PARTS {
        archive.start_file(name, options).map_err(zip_error)?;
        archive.write_all(body.as_bytes())?;
    }
    archive
        .start_file("xl/worksheets/sheet1.xml", options)
        .map_err(zip_error)?;
    {
        let mut out = BufWriter::with_capacity(65536, &mut archive);
        out.write_all(br#"<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>"#)?;
        for row in rows {
            out.write_all(b"<row>")?;
            for Cell(text) in decode(&row)? {
                out.write_all(br#"<c t="inlineStr"><is><t xml:space="preserve">"#)?;
                xml(&mut out, &text)?;
                out.write_all(b"</t></is></c>")?;
            }
            out.write_all(b"</row>")?;
        }
        out.write_all(b"</sheetData></worksheet>")?;
        out.flush()?;
    }
    Ok(archive.finish().map_err(zip_error)?.into_inner().into())
}

pub struct TableFile {
    rows: Vec<String>,
    xlsx: bool,
}

impl Task for TableFile {
    type Output = Buffer;
    type JsValue = Buffer;

    fn compute(&mut self) -> Result<Buffer> {
        let rows = std::mem::take(&mut self.rows);
        if self.xlsx {
            table_xlsx(rows)
        } else {
            Ok(table_csv(rows)?.into_bytes().into())
        }
    }

    fn resolve(&mut self, _: Env, bytes: Buffer) -> Result<Buffer> {
        Ok(bytes)
    }
}

#[napi]
pub fn table_file_async(rows: Vec<String>, xlsx: bool) -> AsyncTask<TableFile> {
    AsyncTask::new(TableFile { rows, xlsx })
}

#[cfg(test)]
mod tests {
    use super::dangerous;

    #[test]
    fn match_javascript_whitespace_and_formula_prefixes() {
        for text in ["\u{feff}＝bad", " +bad", "\t", "\nline", "\u{a0}@bad", "-1"] {
            assert!(dangerous(text));
        }
        for text in ["", "\u{85}=safe", "text", "1+2"] {
            assert!(!dangerous(text));
        }
    }
}
