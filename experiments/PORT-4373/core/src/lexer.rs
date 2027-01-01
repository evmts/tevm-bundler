//! Solidity tokens. Comments are skipped, and the last documentation comment before a
//! token is remembered because it documents the declaration that starts there.

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum K {
    Eof,
    Id,
    Num,
    Str,
    Hex,
    Op,
    Bad,
}

#[derive(Clone, Copy, Debug)]
pub struct Tok {
    pub k: K,
    pub s: u32,
    pub e: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Doc {
    pub s: u32,
    pub e: u32,
    pub block: bool,
}

#[derive(Clone, Copy)]
pub struct Lexer<'a> {
    pub src: &'a [u8],
    pub p: usize,
    pub doc: Option<Doc>,
}

const OPS: [&[u8]; 26] = [
    b">>>=", b">>>", b">>=", b"<<=", b"**", b"=>", b"==", b"!=", b"<=", b">=", b"&&", b"||", b"++",
    b"--", b"+=", b"-=", b"*=", b"/=", b"%=", b"|=", b"&=", b"^=", b"<<", b">>", b"->", b":=",
];

pub fn is_id_start(c: u8) -> bool {
    c.is_ascii_alphabetic() || c == b'_' || c == b'$'
}
fn is_id(c: u8) -> bool {
    is_id_start(c) || c.is_ascii_digit()
}
fn is_ws(c: u8) -> bool {
    matches!(c, b' ' | b'\t' | b'\r' | b'\n')
}

impl<'a> Lexer<'a> {
    pub fn new(src: &'a [u8], p: usize) -> Self {
        Lexer { src, p, doc: None }
    }
    fn at(&self, i: usize) -> u8 {
        *self.src.get(i).unwrap_or(&0)
    }
    fn ws(&self, mut i: usize) -> usize {
        while i < self.src.len() && is_ws(self.src[i]) {
            i += 1;
        }
        i
    }
    fn eol(&self, mut i: usize) -> usize {
        while i < self.src.len() && self.src[i] != b'\n' && self.src[i] != b'\r' {
            i += 1;
        }
        i
    }
    /// True for `///` but not for `////`, which is an ordinary comment.
    fn doc_line(&self, i: usize) -> bool {
        self.src[i.min(self.src.len())..].starts_with(b"///") && self.at(i + 3) != b'/'
    }

    /// Skips white space and comments. False means an unterminated block comment.
    fn trivia(&mut self) -> bool {
        loop {
            self.p = self.ws(self.p);
            if self.at(self.p) != b'/' {
                return true;
            }
            match self.at(self.p + 1) {
                b'/' if self.doc_line(self.p) => {
                    let s = self.p;
                    let mut e = self.eol(s);
                    loop {
                        // A blank line ends the comment.
                        let mut next = e + 1 + usize::from(self.at(e) == b'\r' && self.at(e + 1) == b'\n');
                        while matches!(self.at(next), b' ' | b'\t') {
                            next += 1;
                        }
                        if !self.doc_line(next) {
                            break;
                        }
                        e = self.eol(next);
                    }
                    self.p = e;
                    self.doc = Some(Doc { s: s as u32, e: e as u32, block: false });
                }
                b'/' => self.p = self.eol(self.p),
                b'*' => {
                    let s = self.p;
                    let Some(n) = self.src[s + 2..].windows(2).position(|w| w == b"*/") else {
                        self.p = self.src.len();
                        return false;
                    };
                    self.p = s + 2 + n + 2;
                    if self.at(s + 2) == b'*' && !matches!(self.at(s + 3), b'/' | b'*') {
                        self.doc = Some(Doc { s: s as u32, e: self.p as u32, block: true });
                    }
                }
                _ => return true,
            }
        }
    }

    fn string(&mut self, quote: u8) -> bool {
        self.p += 1;
        while self.p < self.src.len() {
            match self.src[self.p] {
                b'\\' => {
                    self.p += if self.at(self.p + 1) == b'\r' && self.at(self.p + 2) == b'\n' { 3 } else { 2 }
                }
                b'\n' | b'\r' => return false,
                c if c == quote => {
                    self.p += 1;
                    return true;
                }
                _ => self.p += 1,
            }
        }
        false
    }

    pub fn next(&mut self) -> Tok {
        self.doc = None;
        let ok = self.trivia();
        let s = self.p;
        let k = self.scan(ok);
        self.p = self.p.min(self.src.len());
        Tok { k, s: s as u32, e: self.p as u32 }
    }

    fn scan(&mut self, ok: bool) -> K {
        if !ok {
            return K::Bad;
        }
        if self.p >= self.src.len() {
            return K::Eof;
        }
        let c = self.src[self.p];
        if is_id_start(c) {
            let s = self.p;
            while is_id(self.at(self.p)) {
                self.p += 1;
            }
            let q = self.at(self.p);
            if q == b'"' || q == b'\'' {
                match &self.src[s..self.p] {
                    b"hex" => return if self.string(q) { K::Hex } else { K::Bad },
                    b"unicode" => return if self.string(q) { K::Str } else { K::Bad },
                    _ => {}
                }
            }
            return K::Id;
        }
        if c.is_ascii_digit() || (c == b'.' && self.at(self.p + 1).is_ascii_digit()) {
            self.number();
            return K::Num;
        }
        if c == b'"' || c == b'\'' {
            return if self.string(c) { K::Str } else { K::Bad };
        }
        if let Some(op) = OPS.iter().find(|op| self.src[self.p..].starts_with(op)) {
            self.p += op.len();
            return K::Op;
        }
        self.p += 1;
        if c.is_ascii_punctuation() { K::Op } else { K::Bad }
    }

    fn number(&mut self) {
        if self.at(self.p) == b'0' && matches!(self.at(self.p + 1), b'x' | b'X') {
            self.p += 2;
            while self.at(self.p).is_ascii_hexdigit() || self.at(self.p) == b'_' {
                self.p += 1;
            }
            return;
        }
        let digits = |l: &mut Self| {
            while l.at(l.p).is_ascii_digit() || l.at(l.p) == b'_' {
                l.p += 1;
            }
        };
        digits(self);
        if self.at(self.p) == b'.' && self.at(self.p + 1).is_ascii_digit() {
            self.p += 1;
            digits(self);
        }
        if matches!(self.at(self.p), b'e' | b'E') {
            let sign = usize::from(self.at(self.p + 1) == b'-');
            if self.at(self.p + 1 + sign).is_ascii_digit() {
                self.p += 1 + sign;
                digits(self);
            }
        }
    }

    /// From just after `{`, moves past the matching `}`. Works for Solidity and inline assembly.
    pub fn skip_braces(&mut self) -> bool {
        let mut depth = 1usize;
        loop {
            if !self.trivia() || self.p >= self.src.len() {
                return false;
            }
            match self.src[self.p] {
                q @ (b'"' | b'\'') => {
                    if !self.string(q) {
                        return false;
                    }
                }
                b'{' => {
                    depth += 1;
                    self.p += 1;
                }
                b'}' => {
                    depth -= 1;
                    self.p += 1;
                    if depth == 0 {
                        return true;
                    }
                }
                _ => self.p += 1,
            }
        }
    }
}

/// The text of a documentation comment with comment markers removed.
pub fn doc_text(src: &[u8], d: Doc) -> String {
    let raw = &src[d.s as usize..d.e as usize];
    let mut out: Vec<u8> = Vec::with_capacity(raw.len());
    let end = if d.block { raw.len() - 2 } else { raw.len() };
    let mut i = 3;
    let skip = |mut i: usize, eol: bool| {
        while i < end && (raw[i] == b' ' || raw[i] == b'\t' || (eol && (raw[i] == b'\n' || raw[i] == b'\r'))) {
            i += 1;
        }
        i
    };
    if !d.block {
        while i < end {
            if raw[i] == b'\n' || raw[i] == b'\r' {
                // Empty lines after the first are dropped.
                if out.last() != Some(&b'\n') {
                    out.push(b'\n');
                }
                i = skip(i, true) + 3;
            } else {
                out.push(raw[i]);
                i += 1;
            }
        }
        return String::from_utf8_lossy(&out).into_owned();
    }
    i = skip(i, false);
    while i < end {
        if raw[i] != b'\n' && raw[i] != b'\r' {
            out.push(raw[i]);
            i += 1;
            continue;
        }
        i = skip(i, true);
        if i >= end {
            break;
        }
        if raw[i] == b'*' {
            // A line that starts with two or more stars joins the previous line unchanged.
            if raw.get(i + 1) == Some(&b'*') {
                out.push(raw[i]);
                i += 1;
                continue;
            }
            i += 1;
            if i < end && (raw[i] == b'\n' || raw[i] == b'\r') {
                continue;
            }
        }
        if !out.is_empty() {
            out.push(b'\n');
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}
