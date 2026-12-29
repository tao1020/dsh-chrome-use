//! Match redacted observations in stable FIFO order. JS interns the original
//! strings, so equality is exact even for NULs or unpaired UTF-16 units.
//! Each input has a ref ID (0 if absent) and a role/name ID. No page text or
//! hashes cross the boundary. Both passes share one bounded scratch arena.
#[no_mangle]
pub extern "C" fn match_rows(ptr: u32, before: u32, after: u32) -> u32 {
    if before > 2000 || after > 2000 {
        return u32::MAX;
    }
    let n = before + after;
    let words = 2 * n + (n + 1) + before + n + 2 * before.min(after);
    crate::with_words(ptr, 2 * words, |buf| {
        match_inner(buf, before as usize, after as usize)
    })
}

fn match_inner(buf: &mut [u16], before: usize, after: usize) -> u32 {
    let n = before + after;
    let (ids, rest) = buf.split_at_mut(2 * n);
    let (heads, rest) = rest.split_at_mut(n + 1);
    let (next, rest) = rest.split_at_mut(before);
    let (used, pairs) = rest.split_at_mut(n);
    used.fill(0);
    let mut count = 0;
    for pass in 0..2 {
        heads.fill(0);
        // Build lists in reverse; 1-based links make zero the empty list.
        for i in (0..before).rev() {
            let id = ids[2 * i + pass] as usize;
            if id > n {
                return u32::MAX;
            }
            if id != 0 && used[i] == 0 {
                next[i] = heads[id];
                heads[id] = (i + 1) as u16;
            }
        }
        for i in before..n {
            let id = ids[2 * i + pass] as usize;
            if id > n {
                return u32::MAX;
            }
            if heads[id] == 0 || used[i] != 0 {
                continue;
            }
            let old = heads[id] - 1;
            heads[id] = next[old as usize];
            used[old as usize] = 1;
            used[i] = 1;
            pairs[count * 2] = old;
            pairs[count * 2 + 1] = (i - before) as u16;
            count += 1;
        }
    }
    count as u32
}
