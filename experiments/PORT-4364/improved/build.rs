fn main() {
    napi_build::setup();
    // The command never calls Node-API, and no library defines it there. GNU ld accepts this flag;
    // zig's linker driver does not, so README.md links the command with the host's `cc`.
    println!("cargo:rustc-link-arg-bins=-Wl,--unresolved-symbols=ignore-all");
}
