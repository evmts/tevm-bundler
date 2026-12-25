//! Solidity import graph as one file that every x86_64 Linux userland can use.
//!
//! The artifact has no `DT_NEEDED`, no versioned symbols, no TLS and no interpreter. Node and
//! Bun load it as a Node-API addon beside musl or glibc, and the kernel can also start it as a
//! command. See ../README.md for the measurements and the decision this slice supports.

#![cfg_attr(not(test), no_std)]
// Unit tests leave out the addon and command entry points, the only users of some items.
#![cfg_attr(test, allow(dead_code))]

extern crate alloc;
#[cfg(test)]
extern crate std;

mod arena;
mod cli;
mod graph;
mod mem;
#[cfg(not(test))]
mod napi;
mod report;
mod resolve;
mod scan;
#[cfg(not(test))]
mod start;
mod sys;

#[cfg(not(test))]
#[global_allocator]
static ARENA: arena::Arena = arena::Arena::new();

/// Only an internal bug or an exhausted address space gets here. Node cannot recover from
/// either, so say what failed and stop.
#[cfg(not(test))]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    let _ = sys::write_all(2, b"solgraph: internal error\n");
    sys::exit(134)
}
