fn main() {
    if std::env::var("TARGET").as_deref() == Ok("wasm32-unknown-unknown") {
        // Both kernels are iterative. Keep 64 KiB of stack, plus space for
        // 8 MiB scratch, allocator metadata and the prior small allocation.
        println!("cargo:rustc-link-arg=-zstack-size=65536");
        println!("cargo:rustc-link-arg=--max-memory=10485760");
    }
}
