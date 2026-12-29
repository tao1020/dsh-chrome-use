use napi::{Env, Error, JsString, Result, Status};
use napi_derive::napi;
use std::collections::HashMap;

#[napi(object)]
pub struct DomDiff {
    pub added_count: u32,
    pub removed_count: u32,
    pub added: Vec<u32>,
    pub removed: Vec<u32>,
}

// ECMAScript WhiteSpace + LineTerminator, notably including BOM but not NEL.
fn whitespace(c: &u16) -> bool {
    matches!(*c, 9..=13 | 32 | 160 | 0x1680 | 0x2000..=0x200a | 0x2028 | 0x2029 | 0x202f | 0x205f | 0x3000 | 0xfeff)
}

// Match only the original JS helper's entities. In particular, &amp;lt; is
// decoded once, not recursively. This is for assertions, not HTML sanitation.
fn entity(tail: &[u16]) -> (u16, usize) {
    const NAMES: &[(&[u8], u8)] = &[
        (b"nbsp;", b' '),
        (b"lt;", b'<'),
        (b"gt;", b'>'),
        (b"quot;", b'"'),
        (b"#39;", b'\''),
        (b"#x27;", b'\''),
        (b"amp;", b'&'),
    ];
    for &(name, value) in NAMES {
        if tail.len() >= name.len()
            && tail
                .iter()
                .zip(name)
                .all(|(&c, &b)| c == u16::from(b) || c == u16::from(b.to_ascii_uppercase()))
        {
            return (u16::from(value), name.len() + 1);
        }
    }
    (38, 1)
}

fn plain_text(input: &[u16]) -> Vec<u16> {
    let mut out = Vec::with_capacity(input.len());
    let mut gap = false;
    let mut tags = true;
    let mut i = 0;
    while i < input.len() {
        if input[i] == 60 && tags {
            if let Some(end) = input[i..].iter().position(|&c| c == 62) {
                gap = true;
                i += end + 1;
                continue;
            }
            // No more '>' exists. Never rescan an unterminated '<...<' suffix.
            tags = false;
        }
        let (c, width) = if input[i] == 38 {
            entity(&input[i + 1..])
        } else {
            (input[i], 1)
        };
        i += width;
        if whitespace(&c) {
            gap = true;
        } else {
            if gap && !out.is_empty() {
                out.push(32);
            }
            gap = false;
            out.push(c);
        }
    }
    out
}

#[napi]
pub fn extract_dom_text(env: Env, text: JsString) -> Result<JsString> {
    let len = text.utf16_len()?;
    if len > 200_000 {
        return Err(Error::new(Status::InvalidArg, "invalid DOM length"));
    }
    let data = text.into_utf16()?;
    env.create_string_utf16(&plain_text(&data.as_slice()[..len]))
}

// Equivalent to replacing >< with >\n<, splitting on LF and trimming.
fn lines(text: &[u16]) -> impl Iterator<Item = (u32, &[u16])> {
    let mut pos = 0;
    std::iter::from_fn(move || {
        while pos < text.len() {
            let start = pos;
            while pos < text.len() && text[pos] != 10 {
                pos += 1;
                if text[pos - 1] == 62 && text.get(pos) == Some(&60) {
                    break;
                }
            }
            let raw = &text[start..pos];
            if text.get(pos) == Some(&10) {
                pos += 1;
            }
            if let Some(left) = raw.iter().position(|c| !whitespace(c)) {
                let right = raw.iter().rposition(|c| !whitespace(c)).unwrap();
                return Some(((start + left) as u32, &raw[left..=right]));
            }
        }
        None
    })
}

#[napi]
pub fn diff_dom(before: JsString, after: JsString, cap: f64) -> Result<DomDiff> {
    let a = before.utf16_len()?;
    let b = after.utf16_len()?;
    if a > 200_000 || b > 200_000 || !(0.0..=100.0).contains(&cap) || cap.fract() != 0.0 {
        return Err(Error::new(
            Status::InvalidArg,
            "invalid DOM length or sample cap",
        ));
    }
    // Borrow the two N-API copies directly. Keep unpaired surrogates and NULs.
    let before = before.into_utf16()?;
    let after = after.into_utf16()?;
    let limit = cap as usize * 2;
    let mut counts = HashMap::new();
    // Map iteration is unordered, but removals use first occurrence order.
    let mut rows = Vec::new();
    let mut diff = DomDiff {
        added_count: 0,
        removed_count: 0,
        added: Vec::new(),
        removed: Vec::new(),
    };
    for (start, line) in lines(&before.as_slice()[..a]) {
        let index = *counts.entry(line).or_insert_with(|| {
            rows.push((start, start + line.len() as u32, 0u32));
            rows.len() - 1
        });
        rows[index].2 += 1;
        diff.removed_count += 1;
    }
    for (start, line) in lines(&after.as_slice()[..b]) {
        if let Some(&index) = counts.get(line) {
            if rows[index].2 > 0 {
                rows[index].2 -= 1;
                diff.removed_count -= 1;
                continue;
            }
        }
        diff.added_count += 1;
        if diff.added.len() < limit {
            diff.added.extend([start, start + line.len() as u32]);
        }
    }
    for (start, end, count) in rows {
        if diff.removed.len() == limit {
            break;
        }
        for _ in 0..(count as usize).min((limit - diff.removed.len()) / 2) {
            diff.removed.extend([start, end]);
        }
    }
    Ok(diff)
}

#[cfg(test)]
mod tests {
    use super::{lines, plain_text};

    #[test]
    fn assertions_strip_tags_before_one_pass_entity_decoding() {
        let input: Vec<_> = "\t<p>猫</p>&lt;b&gt; &AmP;lt;<<".encode_utf16().collect();
        assert_eq!(
            String::from_utf16(&plain_text(&input)).unwrap(),
            "猫 <b> &lt;<<"
        );
        assert_eq!(plain_text(&[60; 200_000]), vec![60; 200_000]);
    }

    #[test]
    fn ranges_are_utf16_offsets_with_ecmascript_trimming() {
        let text: Vec<_> = "\u{feff}<p>😀</p><p> \n \t\u{85} \n"
            .encode_utf16()
            .collect();
        let result: Vec<_> = lines(&text)
            .map(|(i, s)| (i, String::from_utf16(s).unwrap()))
            .collect();
        assert_eq!(
            result,
            [
                (1, "<p>😀</p>".into()),
                (10, "<p>".into()),
                (17, "\u{85}".into())
            ]
        );
    }
}
