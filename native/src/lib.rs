use napi_derive::napi;

mod dom;
mod image;
mod table;

// Keep the same public API in Rust tests, where napi's module registration
// is disabled. No test-only allow(dead_code) or build-specific entry points.
pub use dom::{diff_dom, extract_dom_text};
pub use image::{pixel_diff, pixel_diff_async};
pub use table::{table_csv, table_file_async, table_xlsx};

#[napi]
pub fn core_abi() -> u32 {
    1
}
