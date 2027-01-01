fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    assert_eq!(
        std::env::var("CARGO_CFG_TARGET_ARCH").as_deref(),
        Ok("x86_64"),
        "this slice covers the linux-x64 platform package only"
    );
    for arg in [
        // Neither C runtime startup files nor any library: the artifact must not name a libc.
        "-nostartfiles",
        "-nodefaultlibs",
        // Both dynamic linkers can hash symbols, and the kernel can start the file directly.
        "-Wl,--hash-style=both",
        "-Wl,-e,solgraph_start",
        "-Wl,-z,noexecstack",
        "-Wl,-z,max-page-size=4096",
    ] {
        println!("cargo:rustc-cdylib-link-arg={arg}");
    }
}
