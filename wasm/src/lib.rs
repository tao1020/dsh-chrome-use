use std::cell::RefCell;

mod mask;
mod observe;

const MAX_SCRATCH: usize = 8 * 1024 * 1024;

// No raw pointers are accepted from the browser. The offset returned by
// reserve is valid only for the single, synchronous operation that follows.
thread_local! {
    static STORAGE: RefCell<Vec<u16>> = const { RefCell::new(Vec::new()) };
}

#[no_mangle]
pub extern "C" fn core_abi() -> u32 {
    1
}

#[no_mangle]
pub extern "C" fn reserve(bytes: u32) -> u32 {
    let bytes = bytes as usize;
    if bytes == 0 || bytes > MAX_SCRATCH {
        return 0;
    }
    STORAGE.with_borrow_mut(|buf| {
        let words = bytes.div_ceil(2) + 3;
        if buf.len() < words {
            let extra = words - buf.len();
            if buf.try_reserve_exact(extra).is_err() {
                return 0;
            }
            buf.resize(words, 0);
        }
        (buf.as_ptr() as usize).next_multiple_of(8) as u32
    })
}

fn with_words(ptr: u32, bytes: u32, f: impl FnOnce(&mut [u16]) -> u32) -> u32 {
    STORAGE.with_borrow_mut(|buf| {
        let offset = (ptr as usize).wrapping_sub(buf.as_ptr() as usize);
        if offset >= 8 || bytes as usize > MAX_SCRATCH || ptr % 8 != 0 || bytes % 2 != 0 {
            return u32::MAX;
        }
        buf.get_mut(offset / 2..(offset + bytes as usize) / 2)
            .map_or(u32::MAX, f)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn invalid_lengths_and_pointers_never_reach_a_kernel() {
        assert_eq!(reserve(0), 0);
        assert_eq!(reserve(MAX_SCRATCH as u32 + 1), 0);
        assert_eq!(with_words(1, 10, |_| unreachable!()), u32::MAX);
        assert_eq!(observe::match_rows(0, 2001, 1), u32::MAX);
        assert_eq!(mask::mask(0, 20, 3, 21, 1), u32::MAX);
    }
}
