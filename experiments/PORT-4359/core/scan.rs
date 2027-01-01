//! Finds the import directives of one Solidity source.
//!
//! The host writes UTF-8 source bytes into linear memory, calls `scan`, and
//! reads back the byte range of each import path literal. The module imports
//! nothing: no libc, no syscalls, no allocator. The same bytes therefore load
//! on every operating system release and CPU that has a WebAssembly engine.
//!
//! The scan is lexical inside braces and grammatical for import directives.
//! It must accept every source that the Solar parser accepts, with identical
//! ranges. It does not validate contract bodies; the Solidity compiler does.
#![no_std]

use core::arch::wasm32::*;

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    unreachable()
}

extern "C" {
    static __heap_base: u8;
}

const PAGE: usize = 65536;
/// Zero bytes after the source. Every load of 16 bytes that starts inside the
/// source, or up to three bytes past an escape at its end, stays in bounds.
const PADDING: usize = 32;

const UNTERMINATED_STRING: i32 = -1;
const UNTERMINATED_COMMENT: i32 = -2;
const UNBALANCED_BRACE: i32 = -3;
const UNKNOWN_CHARACTER: i32 = -4;
const MALFORMED_DIRECTIVE: i32 = -5;

static mut NON_ASCII: u32 = 0;

fn source_offset() -> usize {
    (&raw const __heap_base as usize + 15) & !15
}

fn records_offset(len: usize) -> usize {
    (source_offset() + len + PADDING + 7) & !7
}

/// Reserves room for `len` source bytes and returns their address, or 0.
/// The shortest directive, `import"a";`, is longer than its 8-byte record, so
/// `len` bytes also bound the space for the records.
#[no_mangle]
pub extern "C" fn reserve(len: usize) -> usize {
    let Some(end) = len
        .checked_mul(2)
        .and_then(|n| n.checked_add(source_offset() + PADDING + 16))
    else {
        return 0;
    };
    let have = memory_size(0) * PAGE;
    if end > have && memory_grow(0, (end - have).div_ceil(PAGE)) == usize::MAX {
        return 0;
    }
    source_offset()
}

/// Address of the `(start, end)` pairs that the last `scan(len)` wrote.
#[no_mangle]
pub extern "C" fn records(len: usize) -> usize {
    records_offset(len)
}

/// 1 if the last scanned source has a byte outside ASCII.
#[no_mangle]
pub extern "C" fn non_ascii() -> u32 {
    unsafe { NON_ASCII }
}

/// Returns the number of imports, or a negative error code.
///
/// # Safety
/// `reserve(len)` must have returned a non-zero address since the last growth.
#[no_mangle]
pub unsafe extern "C" fn scan(len: usize) -> i32 {
    let src = source_offset() as *mut u8;
    src.add(len).write_bytes(0, PADDING);
    let mut any = u8x16_splat(0);
    for at in (0..len).step_by(16) {
        any = v128_or(any, v128_load(src.add(at).cast()));
    }
    NON_ASCII = (u8x16_bitmask(any) != 0) as u32;
    let mut scanner = Scanner {
        src,
        len,
        at: 0,
        out: records_offset(len) as *mut u32,
        count: 0,
    };
    match scanner.file() {
        Ok(()) => scanner.count,
        Err(code) => code,
    }
}

struct Scanner {
    src: *const u8,
    len: usize,
    at: usize,
    out: *mut u32,
    count: i32,
}

type Step = Result<(), i32>;

fn is_word(c: u8) -> bool {
    c.is_ascii_alphanumeric() || c == b'_' || c == b'$'
}

impl Scanner {
    #[inline(always)]
    unsafe fn peek(&self, ahead: usize) -> u8 {
        *self.src.add(self.at + ahead)
    }

    /// Moves to the next byte that `matches` marks, or to the end of the source.
    /// `matches` must not mark a zero byte, because the padding is zero.
    #[inline(always)]
    unsafe fn seek(&mut self, matches: impl Fn(v128) -> v128) -> bool {
        while self.at < self.len {
            let hits = u8x16_bitmask(matches(v128_load(self.src.add(self.at).cast())));
            if hits != 0 {
                self.at += hits.trailing_zeros() as usize;
                return true;
            }
            self.at += 16;
        }
        self.at = self.len;
        false
    }

    /// Skips the string whose opening quote is at the cursor. Only a pragma may
    /// hold a string with a raw line break, because nothing reads its tokens.
    unsafe fn string(&mut self, multiline: bool) -> Step {
        let quote = self.peek(0);
        self.at += 1;
        while self.seek(|v| {
            v128_or(
                v128_or(u8x16_eq(v, u8x16_splat(quote)), u8x16_eq(v, u8x16_splat(b'\\'))),
                v128_or(u8x16_eq(v, u8x16_splat(b'\n')), u8x16_eq(v, u8x16_splat(b'\r'))),
            )
        }) {
            match self.peek(0) {
                b'\\' if self.peek(1) == b'\r' && self.peek(2) == b'\n' => self.at += 3,
                b'\\' => self.at += 2,
                c if c == quote => {
                    self.at += 1;
                    return Ok(());
                }
                _ if multiline => self.at += 1,
                _ => break,
            }
        }
        Err(UNTERMINATED_STRING)
    }

    /// Skips a comment, or the `/` operator, at the cursor.
    unsafe fn slash(&mut self) -> Step {
        match self.peek(1) {
            b'/' => {
                self.seek(|v| {
                    v128_or(u8x16_eq(v, u8x16_splat(b'\n')), u8x16_eq(v, u8x16_splat(b'\r')))
                });
            }
            b'*' => {
                self.at += 2;
                loop {
                    if !self.seek(|v| u8x16_eq(v, u8x16_splat(b'*'))) {
                        return Err(UNTERMINATED_COMMENT);
                    }
                    self.at += 1;
                    if self.peek(0) == b'/' {
                        self.at += 1;
                        break;
                    }
                }
            }
            _ => self.at += 1,
        }
        Ok(())
    }

    /// Skips a braced body. Only nesting, strings and comments matter inside it.
    unsafe fn body(&mut self) -> Step {
        let mut depth = 0usize;
        while self.seek(|v| {
            let braces = v128_or(u8x16_eq(v, u8x16_splat(b'{')), u8x16_eq(v, u8x16_splat(b'}')));
            let quotes = v128_or(u8x16_eq(v, u8x16_splat(b'"')), u8x16_eq(v, u8x16_splat(b'\'')));
            // The bitmask reads the high bit, so `v` itself marks non-ASCII bytes.
            v128_or(v128_or(braces, quotes), v128_or(u8x16_eq(v, u8x16_splat(b'/')), v))
        }) {
            match self.peek(0) {
                b'{' => {
                    depth += 1;
                    self.at += 1;
                }
                b'}' => {
                    depth -= 1;
                    self.at += 1;
                    if depth == 0 {
                        return Ok(());
                    }
                }
                b'/' => self.slash()?,
                b'"' | b'\'' => self.string(false)?,
                _ => return Err(UNKNOWN_CHARACTER),
            }
        }
        Err(UNBALANCED_BRACE)
    }

    unsafe fn word(&mut self) -> &'static [u8] {
        let start = self.at;
        while is_word(self.peek(0)) {
            self.at += 1;
        }
        core::slice::from_raw_parts(self.src.add(start), self.at - start)
    }

    unsafe fn file(&mut self) -> Step {
        while self.at < self.len {
            match self.peek(0) {
                b'{' => self.body()?,
                b'}' => return Err(UNBALANCED_BRACE),
                b'/' => self.slash()?,
                b'"' | b'\'' => self.string(false)?,
                0x80.. => return Err(UNKNOWN_CHARACTER),
                c if is_word(c) => match self.word() {
                    b"import" => self.import()?,
                    b"pragma" => self.pragma()?,
                    _ => {}
                },
                _ => self.at += 1,
            }
        }
        Ok(())
    }

    /// Skips whitespace and comments, then returns the byte at the cursor.
    unsafe fn next(&mut self) -> Result<u8, i32> {
        loop {
            match self.peek(0) {
                b' ' | b'\t' | b'\n' | b'\r' | 0x0c => self.at += 1,
                b'/' if matches!(self.peek(1), b'/' | b'*') => self.slash()?,
                c => return Ok(c),
            }
        }
    }

    unsafe fn expect(&mut self, wanted: u8) -> Step {
        if self.next()? != wanted {
            return Err(MALFORMED_DIRECTIVE);
        }
        self.at += 1;
        Ok(())
    }

    unsafe fn keyword(&mut self, wanted: &[u8]) -> Step {
        self.next()?;
        if self.word() == wanted { Ok(()) } else { Err(MALFORMED_DIRECTIVE) }
    }

    unsafe fn identifier(&mut self) -> Step {
        if self.next()?.is_ascii_digit() || self.word().is_empty() {
            return Err(MALFORMED_DIRECTIVE);
        }
        Ok(())
    }

    /// Parses an optional `as name` and returns the byte after it.
    unsafe fn alias(&mut self) -> Result<u8, i32> {
        if is_word(self.next()?) {
            self.keyword(b"as")?;
            self.identifier()?;
        }
        self.next()
    }

    /// Skips a pragma. Solidity keeps its tokens verbatim, so braces do not nest.
    unsafe fn pragma(&mut self) -> Step {
        loop {
            match self.next()? {
                b';' => {
                    self.at += 1;
                    return Ok(());
                }
                b'"' | b'\'' => self.string(true)?,
                0x80.. => return Err(UNKNOWN_CHARACTER),
                _ if self.at >= self.len => return Err(MALFORMED_DIRECTIVE),
                _ => self.at += 1,
            }
        }
    }

    /// Parses the directive after its `import` keyword and records the literal.
    unsafe fn import(&mut self) -> Step {
        let plain = match self.next()? {
            b'*' => {
                self.at += 1;
                self.keyword(b"as")?;
                self.identifier()?;
                false
            }
            b'{' => {
                loop {
                    self.at += 1; // `{` or `,`
                    self.identifier()?;
                    match self.alias()? {
                        b',' => continue,
                        b'}' => break,
                        _ => return Err(MALFORMED_DIRECTIVE),
                    }
                }
                self.at += 1;
                false
            }
            _ => true,
        };
        if !plain {
            self.keyword(b"from")?;
        }
        if !matches!(self.next()?, b'"' | b'\'') {
            return Err(MALFORMED_DIRECTIVE);
        }
        let start = self.at;
        self.string(false)?;
        let end = self.at;
        if end - start == 2 {
            return Err(MALFORMED_DIRECTIVE);
        }
        for at in start..end {
            if *self.src.add(at) >= 0x80 {
                return Err(UNKNOWN_CHARACTER);
            }
        }
        if plain {
            self.alias()?;
        }
        self.expect(b';')?;
        self.out.write(start as u32);
        self.out.add(1).write(end as u32);
        self.out = self.out.add(2);
        self.count += 1;
        Ok(())
    }
}
