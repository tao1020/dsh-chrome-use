use napi::{
    bindgen_prelude::{AsyncTask, Buffer},
    Env, Error, Result, Task,
};
use napi_derive::napi;
use std::io::{Cursor, Write};

const MAX_BYTES: usize = 6 * 1024 * 1024;
const MAX_SIDE: u32 = 20_000;
const MAX_PIXELS: u32 = 16_000_000;

#[napi(object)]
pub struct Region {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

#[napi(object)]
pub struct PixelResult {
    pub diff_png: Buffer,
    pub ignored_pixels: u32,
    pub changed_pixels: u32,
    pub min_x: u32,
    pub min_y: u32,
    pub max_x: u32,
    pub max_y: u32,
}

fn invalid(reason: impl std::fmt::Display) -> Error {
    Error::from_reason(format!("INVALID_PNG: {reason}"))
}

fn encoding(reason: impl std::fmt::Display) -> Error {
    Error::from_reason(format!("DIAGNOSTICS_DIFF_FAILED: {reason}"))
}

fn dimensions(bytes: &[u8]) -> Result<(u32, u32)> {
    if bytes.len() > MAX_BYTES {
        return Err(invalid("image exceeds the 6 MiB byte budget"));
    }
    if bytes.len() < 33 || !bytes.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR") {
        return Err(invalid("invalid PNG header"));
    }
    let w = u32::from_be_bytes(bytes[16..20].try_into().unwrap());
    let h = u32::from_be_bytes(bytes[20..24].try_into().unwrap());
    if w == 0 || h == 0 || w > MAX_SIDE || h > MAX_SIDE || w * h > MAX_PIXELS {
        return Err(invalid(
            "invalid dimensions or image exceeds pixel/side budget",
        ));
    }
    if !matches!(&bytes[24..29], [8, 2 | 6, 0, 0, 0]) {
        return Err(invalid("unsupported PNG layout"));
    }
    Ok((w, h))
}

struct Canvas {
    width: u32,
    height: u32,
    threshold: u8,
    regions: Vec<Region>,
}

impl Canvas {
    fn new(before: &[u8], after: &[u8], threshold: f64, regions: Vec<Region>) -> Result<Self> {
        if !(0.0..=255.0).contains(&threshold) {
            return Err(Error::from_reason(
                "INVALID_ARGUMENT: threshold out of range",
            ));
        }
        let (w, h) = dimensions(before)?;
        let (w2, h2) = dimensions(after)?;
        let width = w.max(w2);
        let height = h.max(h2);
        if width * height > MAX_PIXELS {
            return Err(invalid("comparison canvas exceeds the pixel/side budget"));
        }
        if regions
            .iter()
            .any(|r| r.x.saturating_add(r.width) > width || r.y.saturating_add(r.height) > height)
        {
            return Err(Error::from_reason(
                "INVALID_ARGUMENT: expected clamped regions",
            ));
        }
        // Channel differences are integers; flooring preserves strict > for fractional thresholds.
        Ok(Self {
            width,
            height,
            threshold: threshold as u8,
            regions,
        })
    }

    fn compare(&self, before: &[u8], after: &[u8]) -> Result<PixelResult> {
        let mut base = Rows::new(before)?;
        let mut next = Rows::new(after)?;
        let mut bytes = Vec::new();
        let mut encoder = png::Encoder::new(&mut bytes, self.width, self.height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        // png's Fast streaming mode can grow even flat RGBA rows beyond raw size.
        encoder.set_deflate_compression(png::DeflateCompression::Level(1));
        encoder.set_filter(png::Filter::NoFilter);
        let mut writer = encoder.write_header().map_err(encoding)?;
        let mut stream = writer.stream_writer().map_err(encoding)?;
        let mut mask = vec![false; self.width as usize];
        let mut row = vec![0; self.width as usize * 4];
        let (mut min_x, mut min_y, mut max_x, mut max_y) = (self.width, self.height, 0, 0);
        let (mut ignored_pixels, mut changed_pixels) = (0, 0);
        for y in 0..self.height {
            let a = base.row(y)?;
            let b = next.row(y)?;
            if !self.regions.is_empty() {
                mask.fill(false);
                for r in &self.regions {
                    if y >= r.y && y < r.y + r.height {
                        mask[r.x as usize..(r.x + r.width) as usize].fill(true);
                    }
                }
            }
            for (x, out) in row.chunks_exact_mut(4).enumerate() {
                if mask[x] {
                    ignored_pixels += 1;
                    out.copy_from_slice(&[64, 128, 255, 255]);
                    continue;
                }
                let p = a.pixel(x);
                let q = b.pixel(x);
                if (0..4).any(|i| p[i].abs_diff(q[i]) > self.threshold) {
                    changed_pixels += 1;
                    min_x = min_x.min(x as u32);
                    min_y = min_y.min(y);
                    max_x = max_x.max(x as u32);
                    max_y = y;
                    out.copy_from_slice(&[255, 0, 0, 255]);
                } else {
                    let gray = ((0.299 * q[0] as f64 + 0.587 * q[1] as f64 + 0.114 * q[2] as f64)
                        * 0.45
                        + 120.0)
                        .round() as u8;
                    out.copy_from_slice(&[gray, gray, gray, 255]);
                }
            }
            stream.write_all(&row).map_err(encoding)?;
        }
        base.reader.finish().map_err(invalid)?;
        next.reader.finish().map_err(invalid)?;
        stream.finish().map_err(encoding)?;
        writer.finish().map_err(encoding)?;
        Ok(PixelResult {
            diff_png: bytes.into(),
            ignored_pixels,
            changed_pixels,
            min_x,
            min_y,
            max_x,
            max_y,
        })
    }
}

struct Rows<'a> {
    reader: png::Reader<Cursor<&'a [u8]>>,
    height: u32,
    keyed: bool,
}

impl<'a> Rows<'a> {
    fn new(bytes: &'a [u8]) -> Result<Self> {
        let mut options = png::DecodeOptions::default();
        options.set_ignore_checksums(false);
        options.set_skip_ancillary_crc_failures(false);
        let mut decoder = png::Decoder::new_with_options(Cursor::new(bytes), options);
        decoder.set_ignore_text_chunk(true);
        decoder.set_ignore_iccp_chunk(true);
        decoder.set_transformations(png::Transformations::ALPHA);
        let reader = decoder.read_info().map_err(invalid)?;
        let info = reader.info();
        let keyed = info.color_type == png::ColorType::Rgb && info.trns.is_some();
        Ok(Self {
            height: info.height,
            keyed,
            reader,
        })
    }

    fn row(&mut self, y: u32) -> Result<Scanline<'_>> {
        let bytes = if y >= self.height {
            &[][..]
        } else {
            self.reader
                .next_row()
                .map_err(invalid)?
                .ok_or_else(|| invalid("missing PNG row"))?
                .data()
        };
        Ok(Scanline {
            bytes,
            keyed: self.keyed,
        })
    }
}

struct Scanline<'a> {
    bytes: &'a [u8],
    keyed: bool,
}

impl Scanline<'_> {
    fn pixel(&self, x: usize) -> [u8; 4] {
        let Some(p) = self.bytes.get(x * 4..x * 4 + 4) else {
            return [0; 4];
        };
        // pngjs zeros the RGB channels for a tRNS match, not for ordinary RGBA.
        if self.keyed && p[3] == 0 {
            [0; 4]
        } else {
            [p[0], p[1], p[2], p[3]]
        }
    }
}

#[napi]
pub fn pixel_diff(
    before: &[u8],
    after: &[u8],
    threshold: f64,
    regions: Vec<Region>,
) -> Result<PixelResult> {
    Canvas::new(before, after, threshold, regions)?.compare(before, after)
}

pub struct PixelTask {
    before: Vec<u8>,
    after: Vec<u8>,
    canvas: Canvas,
}

impl Task for PixelTask {
    type Output = PixelResult;
    type JsValue = PixelResult;
    fn compute(&mut self) -> Result<Self::Output> {
        self.canvas.compare(&self.before, &self.after)
    }
    fn resolve(&mut self, _: Env, result: Self::Output) -> Result<Self::JsValue> {
        Ok(result)
    }
}

#[napi]
pub fn pixel_diff_async(
    before: &[u8],
    after: &[u8],
    threshold: f64,
    regions: Vec<Region>,
) -> Result<AsyncTask<PixelTask>> {
    let canvas = Canvas::new(before, after, threshold, regions)?;
    Ok(AsyncTask::new(PixelTask {
        before: before.to_vec(),
        after: after.to_vec(),
        canvas,
    }))
}

#[cfg(test)]
mod tests {
    use super::Canvas;

    #[test]
    fn combined_canvas_is_checked_before_decoding() {
        let header = |width: u32, height: u32| {
            let mut bytes = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
            bytes.extend(width.to_be_bytes());
            bytes.extend(height.to_be_bytes());
            bytes.extend([8, 6, 0, 0, 0, 0, 0, 0, 0]);
            bytes
        };
        let wide = header(20000, 1);
        assert!(Canvas::new(&wide, &header(1, 800), 8.0, vec![]).is_ok());
        assert!(Canvas::new(&wide, &header(1, 801), 8.0, vec![]).is_err());
        assert!(Canvas::new(&wide, &wide, f64::NAN, vec![]).is_err());
    }
}
