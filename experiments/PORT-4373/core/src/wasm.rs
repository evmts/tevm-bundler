//! C ABI for WebAssembly. Text crosses the boundary through one shared buffer, so there is
//! no raw pointer access on this side.
//!
//! 1. `buffer(n)` returns the address of `n` writable bytes.
//! 2. `request()` reads option lines from the buffer.
//! 3. `wanted()` fills the buffer with paths, one per line, and returns its length.
//! 4. `provide(p, exists)` reads a path of `p` bytes followed by file content.
//! 5. `run()` fills the buffer with the JSON report.
#![allow(unsafe_code)] // `no_mangle` only. There are no unsafe blocks.

use crate::{parse_request, report, Session};
use std::cell::RefCell;

#[derive(Default)]
struct State {
    session: Session,
    entries: Vec<String>,
    buf: Vec<u8>,
}

thread_local!(static STATE: RefCell<State> = RefCell::default());

impl State {
    fn text(&self) -> String {
        String::from_utf8_lossy(&self.buf).into_owned()
    }
    fn reply(&mut self, s: String) -> usize {
        self.buf = s.into_bytes();
        self.buf.len()
    }
}

#[no_mangle]
pub extern "C" fn buffer(n: usize) -> usize {
    STATE.with_borrow_mut(|s| {
        s.buf.clear();
        s.buf.resize(n, 0);
        s.buf.as_ptr() as usize
    })
}

#[no_mangle]
pub extern "C" fn address() -> usize {
    STATE.with_borrow(|s| s.buf.as_ptr() as usize)
}

/// Returns 0, or the length of an error message. Files from earlier requests stay loaded.
#[no_mangle]
pub extern "C" fn request() -> usize {
    STATE.with_borrow_mut(|s| match parse_request(&s.text()) {
        Ok((options, entries)) => {
            s.session.options = options;
            s.entries = entries;
            0
        }
        Err(e) => s.reply(e),
    })
}

#[no_mangle]
pub extern "C" fn wanted() -> usize {
    STATE.with_borrow_mut(|s| {
        let w = s.session.wanted(&s.entries).join("\n");
        s.reply(w)
    })
}

#[no_mangle]
pub extern "C" fn provide(path: usize, exists: usize) {
    STATE.with_borrow_mut(|s| {
        let (p, src) = s.buf.split_at(path.min(s.buf.len()));
        let (p, src) = (String::from_utf8_lossy(p).into_owned(), String::from_utf8_lossy(src).into_owned());
        s.session.provide(&p, (exists != 0).then_some(src.as_str()));
    })
}

#[no_mangle]
pub extern "C" fn run() -> usize {
    STATE.with_borrow_mut(|s| {
        let entries = s.entries.clone();
        let r = report(&s.session.run(&entries));
        s.reply(r)
    })
}
