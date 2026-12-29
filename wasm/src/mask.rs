// Scratch: UTF-16 text followed by one or two UTF-16 patterns. Compact in
// place; return the output length in code units or u32::MAX to retry in JS.
#[no_mangle]
pub extern "C" fn mask(ptr: u32, len: u32, width: u32, end: u32, second: u32) -> u32 {
    if !(1..=64).contains(&width)
        || second > 64
        || width.max(second) > len
        || end > len
        || len > 4 * 1024 * 1024
    {
        return u32::MAX;
    }
    crate::with_words(ptr, (len + width + second) * 2, |buf| {
        let (text, patterns) = buf.split_at_mut(len as usize);
        let (a, b) = patterns.split_at(width as usize);
        compact(text, a, b, end as usize) as u32
    })
}

fn hit(text: &[u16], pattern: &[u16]) -> usize {
    if !pattern.is_empty() && text[0] == pattern[0] && text.starts_with(pattern) {
        pattern.len()
    } else {
        0
    }
}

fn compact(text: &mut [u16], a: &[u16], b: &[u16], end: usize) -> usize {
    let mut start = 0;
    let mut stop = 0;
    let mut written = 0;
    let mut work = 0;
    // Keep a pending union until the next disjoint hit: writes never touch
    // a candidate we still need to compare. Bound even near-misses to 64 units.
    for pos in 0..end {
        let first = hit(&text[pos..], a);
        let second = hit(&text[pos..], b);
        if first + second == 0 {
            continue;
        }
        work += first + second;
        if work > 32 * text.len() {
            return bullets(text, end);
        }
        if pos >= stop {
            written += bullets(&mut text[written..], stop - start);
            text.copy_within(stop..pos, written);
            written += pos - stop;
            start = pos;
        }
        stop = stop.max(pos + first.max(second));
    }
    // A union crossing the cut is entirely omitted, even its visible prefix.
    if stop <= end {
        written += bullets(&mut text[written..], stop - start);
        text.copy_within(stop..end, written);
        written += end - stop;
    }
    written
}

fn bullets(out: &mut [u16], width: usize) -> usize {
    let count = width.min(4);
    out[..count].fill(0x2022);
    count
}
