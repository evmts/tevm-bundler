//! Forward-only JSON scanner over a window of a file.
//!
//! It never materializes a value it was not asked for, so the size of an AST or
//! of a bytecode string has no effect on memory. Every byte is still checked
//! against the JSON grammar, including the parts that are skipped.

use crate::{fail, Result};
use std::fs::File;
use std::os::unix::fs::FileExt;

/// Bytes of input held in memory.
const WINDOW: usize = 64 * 1024;
/// solc ASTs nest far deeper than ABIs do. One byte of stack per level.
const MAX_DEPTH: usize = 1 << 16;
/// Longest object key or name that is decoded into memory.
const MAX_TEXT: usize = 1 << 16;

/// Bytes that end a run of ordinary string content.
const STRING_STOP: [bool; 256] = {
    let mut table = [false; 256];
    let mut byte = 0;
    while byte < 0x20 {
        table[byte] = true;
        byte += 1;
    }
    table[b'"' as usize] = true;
    table[b'\\' as usize] = true;
    table
};

/// Where the digits of a bytecode string are in the input file.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Hex {
    /// The field is missing or null.
    Absent,
    /// The string has library placeholders (or is not hex), so it is not deployable yet.
    Unlinked,
    /// `digits` hex digits start at `offset`, after any `0x`.
    Linked { offset: u64, digits: u64 },
}

pub struct Scanner<'a> {
    file: &'a File,
    window: Vec<u8>,
    /// File offset of the first byte in the window.
    start: u64,
    pos: usize,
    len: usize,
    /// True for an open object, false for an open array.
    stack: Vec<bool>,
}

impl<'a> Scanner<'a> {
    pub fn new(file: &'a File) -> Self {
        Self {
            file,
            window: vec![0; WINDOW],
            start: 0,
            pos: 0,
            len: 0,
            stack: Vec::new(),
        }
    }

    pub fn offset(&self) -> u64 {
        self.start + self.pos as u64
    }

    pub fn seek(&mut self, offset: u64) {
        self.start = offset;
        self.pos = 0;
        self.len = 0;
    }

    /// Error that names the byte offset, because these files have no useful line numbers.
    pub fn error<T>(&self, what: &str) -> Result<T> {
        fail(format!("{what} at byte {}", self.offset()))
    }

    /// Loads the next window once the current one is used up. False at end of file.
    fn fill(&mut self) -> Result<bool> {
        if self.pos < self.len {
            return Ok(true);
        }
        self.start += self.len as u64;
        self.pos = 0;
        self.len = 0;
        self.len = loop {
            match self.file.read_at(&mut self.window, self.start) {
                Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                other => break other?,
            }
        };
        Ok(self.len > 0)
    }

    fn byte(&mut self) -> Result<u8> {
        if !self.fill()? {
            return self.error("unexpected end of input");
        }
        let byte = self.window[self.pos];
        self.pos += 1;
        Ok(byte)
    }

    /// Next significant byte, not consumed. None at end of file.
    fn peek_token(&mut self) -> Result<Option<u8>> {
        while self.fill()? {
            match self.window[self.pos] {
                b' ' | b'\n' | b'\r' | b'\t' => self.pos += 1,
                byte => return Ok(Some(byte)),
            }
        }
        Ok(None)
    }

    /// Next significant byte, not consumed.
    pub fn token(&mut self) -> Result<u8> {
        match self.peek_token()? {
            Some(byte) => Ok(byte),
            None => self.error("unexpected end of input"),
        }
    }

    pub fn end(&mut self) -> Result<()> {
        match self.peek_token()? {
            None => Ok(()),
            Some(_) => self.error("unexpected data after the JSON value"),
        }
    }

    pub fn expect(&mut self, wanted: u8) -> Result<()> {
        if self.token()? != wanted {
            return self.error(&format!("expected {:?}", wanted as char));
        }
        self.pos += 1;
        Ok(())
    }

    /// Visits every member of an object. `visit` must consume the member's value.
    pub fn object(&mut self, mut visit: impl FnMut(&mut Self, &str) -> Result<()>) -> Result<()> {
        self.expect(b'{')?;
        if self.token()? == b'}' {
            self.pos += 1;
            return Ok(());
        }
        loop {
            let key = self.string()?;
            self.expect(b':')?;
            visit(self, &key)?;
            if !self.more(b'}')? {
                return Ok(());
            }
        }
    }

    /// Visits every element of an array. `visit` must consume the element.
    pub fn array(&mut self, mut visit: impl FnMut(&mut Self) -> Result<()>) -> Result<()> {
        self.expect(b'[')?;
        if self.token()? == b']' {
            self.pos += 1;
            return Ok(());
        }
        loop {
            visit(self)?;
            if !self.more(b']')? {
                return Ok(());
            }
        }
    }

    /// Consumes `,` (true) or the closing bracket (false).
    fn more(&mut self, close: u8) -> Result<bool> {
        let byte = self.token()?;
        if byte != b',' && byte != close {
            return self.error("expected a comma or a closing bracket");
        }
        self.pos += 1;
        Ok(byte == b',')
    }

    /// Consumes `null` if it is next.
    pub fn null(&mut self) -> Result<bool> {
        if self.token()? != b'n' {
            return Ok(false);
        }
        self.literal("null")?;
        Ok(true)
    }

    pub fn boolean(&mut self) -> Result<bool> {
        match self.token()? {
            b't' => self.literal("true").map(|()| true),
            b'f' => self.literal("false").map(|()| false),
            _ => self.error("expected a boolean"),
        }
    }

    fn literal(&mut self, word: &str) -> Result<()> {
        for wanted in word.bytes() {
            if self.byte()? != wanted {
                return self.error("invalid literal");
            }
        }
        Ok(())
    }

    /// Decodes a short string: a key, a name or a type.
    pub fn string(&mut self) -> Result<String> {
        self.expect(b'"')?;
        let mut text = Vec::new();
        loop {
            match self.byte()? {
                b'"' => break,
                b'\\' => {
                    let mut encoded = [0; 4];
                    let decoded = self.escape()?;
                    text.extend_from_slice(decoded.encode_utf8(&mut encoded).as_bytes());
                }
                byte if byte < 0x20 => return self.error("control character in a string"),
                byte => text.push(byte),
            }
            if text.len() > MAX_TEXT {
                return self.error("name is too long");
            }
        }
        String::from_utf8(text).or_else(|_| self.error("invalid UTF-8"))
    }

    /// Decodes the rest of an escape, after the backslash.
    fn escape(&mut self) -> Result<char> {
        Ok(match self.byte()? {
            byte @ (b'"' | b'\\' | b'/') => byte as char,
            b'b' => '\u{8}',
            b'f' => '\u{c}',
            b'n' => '\n',
            b'r' => '\r',
            b't' => '\t',
            b'u' => {
                let mut code = self.hex4()?;
                if (0xd800..0xdc00).contains(&code) {
                    if self.byte()? != b'\\' || self.byte()? != b'u' {
                        return self.error("unpaired surrogate");
                    }
                    let low = self.hex4()?;
                    if !(0xdc00..0xe000).contains(&low) {
                        return self.error("unpaired surrogate");
                    }
                    code = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00);
                }
                match char::from_u32(code) {
                    Some(decoded) => decoded,
                    None => return self.error("unpaired surrogate"),
                }
            }
            _ => return self.error("invalid escape"),
        })
    }

    fn hex4(&mut self) -> Result<u32> {
        let mut code = 0;
        for _ in 0..4 {
            match (self.byte()? as char).to_digit(16) {
                Some(digit) => code = code * 16 + digit,
                None => return self.error("invalid unicode escape"),
            }
        }
        Ok(code)
    }

    /// Checks a string without keeping it.
    fn skip_string(&mut self) -> Result<()> {
        self.expect(b'"')?;
        loop {
            if !self.fill()? {
                return self.error("unexpected end of input");
            }
            let rest = &self.window[self.pos..self.len];
            match rest.iter().position(|&byte| STRING_STOP[byte as usize]) {
                None => self.pos = self.len,
                Some(run) => {
                    self.pos += run;
                    match self.byte()? {
                        b'"' => return Ok(()),
                        b'\\' => self.escape().map(drop)?,
                        _ => return self.error("control character in a string"),
                    }
                }
            }
        }
    }

    /// Locates a bytecode string without keeping it.
    pub fn hex(&mut self) -> Result<Hex> {
        if self.null()? {
            return Ok(Hex::Absent);
        }
        self.expect(b'"')?;
        let mut offset = self.offset();
        let mut digits = 0u64;
        let mut linked = true;
        let mut prefixed = false;
        loop {
            if !self.fill()? {
                return self.error("unexpected end of input");
            }
            let rest = &self.window[self.pos..self.len];
            let run = rest
                .iter()
                .position(|byte| !byte.is_ascii_hexdigit())
                .unwrap_or(rest.len());
            digits += run as u64;
            self.pos += run;
            if self.pos == self.len {
                continue;
            }
            match self.byte()? {
                b'"' => break,
                b'x' | b'X' if linked && !prefixed && digits == 1 => {
                    // One digit before the first `x`: a prefix if that digit is the zero.
                    linked = self.previous_was_zero(offset)?;
                    prefixed = true;
                    offset = self.offset();
                    digits = 0;
                }
                b'\\' => return self.error("escape in a bytecode string"),
                byte if byte < 0x20 => return self.error("control character in a string"),
                _ => linked = false,
            }
        }
        Ok(if linked && digits % 2 == 0 {
            Hex::Linked { offset, digits }
        } else {
            Hex::Unlinked
        })
    }

    fn previous_was_zero(&self, offset: u64) -> Result<bool> {
        let mut byte = [0];
        self.file.read_exact_at(&mut byte, offset)?;
        Ok(byte == *b"0")
    }

    fn skip_number(&mut self) -> Result<()> {
        if self.token()? == b'-' {
            self.pos += 1;
        }
        if self.digits()? == (true, false) {
            return self.error("number has a leading zero");
        }
        if self.fill()? && self.window[self.pos] == b'.' {
            self.pos += 1;
            self.digits()?;
        }
        if self.fill()? && matches!(self.window[self.pos], b'e' | b'E') {
            self.pos += 1;
            if self.fill()? && matches!(self.window[self.pos], b'+' | b'-') {
                self.pos += 1;
            }
            self.digits()?;
        }
        Ok(())
    }

    /// Consumes at least one digit. Returns (starts with zero, is a single digit).
    fn digits(&mut self) -> Result<(bool, bool)> {
        let first = self.byte()?;
        if !first.is_ascii_digit() {
            return self.error("invalid number");
        }
        let mut single = true;
        while self.fill()? && self.window[self.pos].is_ascii_digit() {
            self.pos += 1;
            single = false;
        }
        Ok((first == b'0', single))
    }

    /// Checks any value without keeping it. Not recursive, so deep input cannot overflow the
    /// small stacks of 32-bit boards.
    pub fn skip(&mut self) -> Result<()> {
        self.stack.clear();
        loop {
            match self.token()? {
                open @ (b'{' | b'[') => {
                    self.pos += 1;
                    let is_object = open == b'{';
                    if self.token()? == if is_object { b'}' } else { b']' } {
                        self.pos += 1;
                    } else {
                        if self.stack.len() == MAX_DEPTH {
                            return self.error("JSON is nested too deeply");
                        }
                        self.stack.push(is_object);
                        if is_object {
                            self.skip_key()?;
                        }
                        continue;
                    }
                }
                b'"' => self.skip_string()?,
                b't' => self.literal("true")?,
                b'f' => self.literal("false")?,
                b'n' => self.literal("null")?,
                b'-' | b'0'..=b'9' => self.skip_number()?,
                _ => return self.error("expected a JSON value"),
            }
            loop {
                let Some(&is_object) = self.stack.last() else {
                    return Ok(());
                };
                if self.more(if is_object { b'}' } else { b']' })? {
                    if is_object {
                        self.skip_key()?;
                    }
                    break;
                }
                self.stack.pop();
            }
        }
    }

    fn skip_key(&mut self) -> Result<()> {
        self.skip_string()?;
        self.expect(b':')
    }
}
