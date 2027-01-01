//! Finds the import directives of a Solidity file without parsing the rest of it.
//!
//! The scanner tracks exactly the lexical state that decides whether the word `import` is a
//! directive: comments, string literals, pragmas and brace depth. It fails closed when that state
//! is lost (an unterminated comment, string or pragma, unbalanced braces) or when a directive is
//! malformed.
//! Any other syntax error is left to the compiler, which reports it better.

use alloc::borrow::Cow;
use alloc::vec::Vec;
use core::arch::x86_64::{
    _mm_cmpeq_epi8, _mm_loadu_si128, _mm_movemask_epi8, _mm_or_si128, _mm_set1_epi8,
};

/// Byte range of an import path literal, quotes included.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Literal {
    pub start: u32,
    pub end: u32,
}

impl Literal {
    pub fn text<'a>(&self, src: &'a [u8]) -> &'a [u8] {
        src.get(self.start as usize + 1..(self.end as usize).saturating_sub(1))
            .unwrap_or(&[])
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SyntaxError {
    pub at: usize,
    pub what: &'static str,
}

fn err<T>(at: usize, what: &'static str) -> Result<T, SyntaxError> {
    Err(SyntaxError { at, what })
}

/// Returns the first index at or after `i` holding a byte of `set`, or `src.len()`.
#[inline(always)]
fn find<const N: usize>(src: &[u8], mut i: usize, set: [u8; N]) -> usize {
    while let Some(chunk) = src.get(i..i + 16) {
        // SAFETY: SSE2 is part of the x86_64 baseline, and `chunk` holds 16 readable bytes.
        let mask = unsafe {
            let bytes = _mm_loadu_si128(chunk.as_ptr().cast());
            let mut hits = _mm_cmpeq_epi8(bytes, _mm_set1_epi8(set[0] as i8));
            for &b in &set[1..] {
                hits = _mm_or_si128(hits, _mm_cmpeq_epi8(bytes, _mm_set1_epi8(b as i8)));
            }
            _mm_movemask_epi8(hits)
        };
        if mask != 0 {
            return i + mask.trailing_zeros() as usize;
        }
        i += 16;
    }
    while src.get(i).is_some_and(|b| !set.contains(b)) {
        i += 1;
    }
    i.min(src.len())
}

fn is_word(b: Option<&u8>) -> bool {
    b.is_some_and(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'$'))
}

/// Skips a comment starting at `i`. Returns `i` unchanged for a lone slash.
fn skip_comment(src: &[u8], i: usize) -> Result<usize, SyntaxError> {
    match src.get(i + 1) {
        Some(b'/') => Ok(find(src, i + 2, *b"\n\r")),
        Some(b'*') => {
            let mut at = i + 2;
            loop {
                at = find(src, at, *b"*");
                match src.get(at + 1) {
                    Some(b'/') => return Ok(at + 2),
                    Some(_) => at += 1,
                    None => return err(i, "unterminated comment"),
                }
            }
        }
        _ => Ok(i),
    }
}

/// Finds the end of the string literal whose opening quote is at `i`, and whether it has a closing
/// quote. Without one, the literal ends at the line break.
fn string_end(src: &[u8], i: usize, quote: u8) -> (usize, bool) {
    let mut at = i + 1;
    loop {
        at = find(src, at, [quote, b'\\', b'\n', b'\r']);
        match src.get(at) {
            Some(&b) if b == quote => return (at + 1, true),
            // A backslash also continues the literal over a line break.
            Some(b'\\') if src.get(at + 1) == Some(&b'\r') && src.get(at + 2) == Some(&b'\n') => {
                at += 3
            }
            Some(b'\\') => at += 2,
            _ => return (at, false),
        }
    }
}

/// Skips a string literal whose opening quote is at `i`.
fn skip_string(src: &[u8], i: usize) -> Result<usize, SyntaxError> {
    match src.get(i).map(|&quote| string_end(src, i, quote)) {
        Some((end, true)) => Ok(end),
        Some(_) => err(i, "unterminated string"),
        None => err(i, "expected a string literal"),
    }
}

/// Skips a pragma whose keyword is at `i`. Its tokens are free text up to the `;`, so a brace, the
/// word `import` or a string without a closing quote has no meaning there.
fn skip_pragma(src: &[u8], i: usize) -> Result<usize, SyntaxError> {
    let mut at = i;
    loop {
        at = find(src, at, *b";/\"'");
        match src.get(at) {
            Some(b';') => return Ok(at + 1),
            Some(b'/') => at = skip_comment(src, at)?.max(at + 1),
            Some(&quote) => at = string_end(src, at, quote).0,
            None => return err(i, "expected `;` after a pragma"),
        }
    }
}

struct Cursor<'a> {
    src: &'a [u8],
    at: usize,
}

impl Cursor<'_> {
    fn peek(&mut self) -> Result<Option<u8>, SyntaxError> {
        loop {
            match self.src.get(self.at) {
                Some(b' ' | b'\t' | b'\n' | b'\r') => self.at += 1,
                Some(b'/') => {
                    let next = skip_comment(self.src, self.at)?;
                    if next == self.at {
                        return Ok(Some(b'/'));
                    }
                    self.at = next;
                }
                other => return Ok(other.copied()),
            }
        }
    }

    fn expect(&mut self, b: u8, what: &'static str) -> Result<(), SyntaxError> {
        if self.peek()? != Some(b) {
            return err(self.at, what);
        }
        self.at += 1;
        Ok(())
    }

    fn word(&mut self) -> Result<&[u8], SyntaxError> {
        if !self
            .peek()?
            .is_some_and(|b| is_word(Some(&b)) && !b.is_ascii_digit())
        {
            return err(self.at, "expected a name in an import");
        }
        let start = self.at;
        while is_word(self.src.get(self.at)) {
            self.at += 1;
        }
        Ok(&self.src[start..self.at])
    }

    fn alias(&mut self) -> Result<bool, SyntaxError> {
        let start = self.at;
        if self.peek()?.is_some_and(|b| b == b'a') && self.word()? == b"as" {
            self.word()?;
            return Ok(true);
        }
        self.at = start;
        Ok(false)
    }

    fn literal(&mut self) -> Result<Literal, SyntaxError> {
        if !matches!(self.peek()?, Some(b'"' | b'\'')) {
            return err(self.at, "expected an import path");
        }
        let start = self.at;
        self.at = skip_string(self.src, start)?;
        if self.at == start + 2 {
            return err(start, "import path is empty");
        }
        Ok(Literal {
            start: start as u32,
            end: self.at as u32,
        })
    }

    /// Parses the directive after its `import` keyword.
    fn directive(&mut self) -> Result<Literal, SyntaxError> {
        let named = match self.peek()? {
            Some(b'*') => {
                self.at += 1;
                if !self.alias()? {
                    return err(self.at, "expected `as` in an import");
                }
                true
            }
            Some(b'{') => {
                self.at += 1;
                loop {
                    self.word()?;
                    self.alias()?;
                    if self.peek()? != Some(b',') {
                        break;
                    }
                    self.at += 1;
                }
                self.expect(b'}', "expected `}` in an import")?;
                true
            }
            _ => false,
        };
        if named && self.word()? != b"from" {
            return err(self.at, "expected `from` in an import");
        }
        let literal = self.literal()?;
        if !named {
            self.alias()?;
        }
        self.expect(b';', "expected `;` after an import")?;
        Ok(literal)
    }
}

/// Appends every import path literal of `src` to `out`, in source order.
pub fn scan(src: &[u8], out: &mut Vec<Literal>) -> Result<(), SyntaxError> {
    if src.len() > u32::MAX as usize {
        return err(0, "file is larger than 4 GiB");
    }
    let mut i = 0;
    let mut open: Vec<u32> = Vec::new();
    loop {
        // `import` is a directive only at file level. Inside braces it can only be a Yul name.
        i = if open.is_empty() {
            find(src, i, *b"ip/\"'{}")
        } else {
            find(src, i, *b"/\"'{}")
        };
        match src.get(i) {
            None => break,
            Some(b'/') => i = skip_comment(src, i)?.max(i + 1),
            Some(b'"' | b'\'') => i = skip_string(src, i)?,
            Some(b'{') => {
                open.push(i as u32);
                i += 1;
            }
            Some(b'}') => {
                if open.pop().is_none() {
                    return err(i, "unbalanced `}`");
                }
                i += 1;
            }
            _ => {
                let keyword = |word: &[u8]| {
                    src[i..].starts_with(word)
                        && !is_word(src.get(i + word.len()))
                        && !(i > 0 && is_word(src.get(i - 1)))
                };
                if keyword(b"pragma") {
                    i = skip_pragma(src, i)?;
                } else if keyword(b"import") {
                    let mut cursor = Cursor { src, at: i + 6 };
                    out.push(cursor.directive()?);
                    i = cursor.at;
                } else {
                    i += 1;
                }
            }
        }
    }
    match open.last() {
        Some(&at) => err(at as usize, "unclosed `{`"),
        None => Ok(()),
    }
}

/// Decodes the escapes of a path literal. `at` is the source offset of `raw`.
pub fn decode(raw: &[u8], at: usize) -> Result<Cow<'_, [u8]>, SyntaxError> {
    if let Some(i) = raw.iter().position(|b| !b.is_ascii()) {
        return err(at + i, "non-ASCII character in an import path");
    }
    if !raw.contains(&b'\\') {
        return Ok(Cow::Borrowed(raw));
    }
    let mut out = Vec::with_capacity(raw.len());
    let mut i = 0;
    while let Some(&b) = raw.get(i) {
        if b != b'\\' {
            out.push(b);
            i += 1;
            continue;
        }
        let hex = |digits: usize| {
            raw.get(i + 2..i + 2 + digits)?
                .iter()
                .try_fold(0u32, |n, &d| Some(n * 16 + (d as char).to_digit(16)?))
        };
        let used = match raw.get(i + 1) {
            Some(b'\n') => 2,
            Some(b'\r') if raw.get(i + 2) == Some(&b'\n') => 3,
            Some(&c @ (b'\\' | b'\'' | b'"')) => {
                out.push(c);
                2
            }
            Some(b'n') => {
                out.push(b'\n');
                2
            }
            Some(b'r') => {
                out.push(b'\r');
                2
            }
            Some(b't') => {
                out.push(b'\t');
                2
            }
            Some(b'x') => match hex(2) {
                Some(byte) => {
                    out.push(byte as u8);
                    4
                }
                None => return err(at + i, "invalid \\x escape"),
            },
            Some(b'u') => match hex(4).and_then(char::from_u32) {
                Some(c) => {
                    out.extend_from_slice(c.encode_utf8(&mut [0; 4]).as_bytes());
                    6
                }
                None => return err(at + i, "invalid \\u escape"),
            },
            _ => return err(at + i, "invalid escape"),
        };
        i += used;
    }
    if core::str::from_utf8(&out).is_err() {
        return err(at, "import path is not valid UTF-8");
    }
    Ok(Cow::Owned(out))
}

/// Replaces each literal of `src` with the matching path of `targets`, keeping its quote style.
pub fn rewrite<'a>(src: &[u8], literals: impl Iterator<Item = (Literal, &'a [u8])>) -> Vec<u8> {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = Vec::with_capacity(src.len() + 1024);
    let mut at = 0;
    for (literal, target) in literals {
        let start = literal.start as usize;
        let quote = src[start];
        out.extend_from_slice(&src[at..=start]);
        for &b in target {
            match b {
                b'\\' => out.extend_from_slice(b"\\\\"),
                _ if b == quote => out.extend_from_slice(&[b'\\', b]),
                0x20..=0x7e => out.push(b),
                _ => out.extend_from_slice(&[
                    b'\\',
                    b'x',
                    HEX[b as usize >> 4],
                    HEX[b as usize & 15],
                ]),
            }
        }
        at = literal.end as usize - 1;
    }
    out.extend_from_slice(&src[at..]);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::string::String;
    use std::{format, vec};

    fn paths(src: &str) -> Result<Vec<String>, &'static str> {
        let mut out = Vec::new();
        scan(src.as_bytes(), &mut out).map_err(|e| e.what)?;
        out.iter()
            .map(|l| {
                let raw = l.text(src.as_bytes());
                decode(raw, 0)
                    .map(|p| String::from_utf8(p.into_owned()).unwrap())
                    .map_err(|e| e.what)
            })
            .collect()
    }

    #[test]
    fn finds_every_directive_form_and_ignores_lookalikes() {
        let src = r#"
			// import "no1.sol";
			/* import "no2.sol"; */ /** * / import "no3.sol"; **/
			import "a.sol"; import 'b.sol' as B;import*as C from"c.sol";
			import /* x */ { D as E , F } /* y */ from // z
				"d.sol" ;
			string constant S = "import \"no4.sol\"; //"; uint constant importer = 1; uint constant my_import = 6 / 2;
			contract X { function f() public { assembly { let import := 1 } string memory s = 'import "no5.sol";'; } }
			import "e.sol";
			pragma } any { import "no6.sol" /* ; */ ";"; uint constant pragmatic = 1; import "f.sol";
			pragma open "; import
				import "no7.sol"; import "g.sol";
		"#;
        assert_eq!(
            paths(src).unwrap(),
            ["a.sol", "b.sol", "c.sol", "d.sol", "e.sol", "f.sol", "g.sol"]
        );
    }

    #[test]
    fn lost_lexical_state_and_malformed_directives_are_errors() {
        for (src, what) in [
            ("/* import \"a\";", "unterminated comment"),
            ("/*", "unterminated comment"),
            ("/*/", "unterminated comment"),
            (
                "contract A { string s = \"x; }\nimport \"b\";",
                "unterminated string",
            ),
            ("contract A {", "unclosed `{`"),
            ("}", "unbalanced `}`"),
            ("pragma x import \"a\"", "expected `;` after a pragma"),
            ("import \"\";", "import path is empty"),
            ("import a from \"b\";", "expected an import path"),
            ("import \"b\"", "expected `;` after an import"),
            ("import {} from \"b\";", "expected a name in an import"),
            ("import {a,} from \"b\";", "expected a name in an import"),
            ("import {a} \"b\";", "expected a name in an import"),
            ("import * from \"b\";", "expected `as` in an import"),
            ("import \"b\" as;", "expected a name in an import"),
            ("import unicode\"b\";", "expected an import path"),
            ("import \"\\q\";", "invalid escape"),
            ("import \"\\x4\";", "invalid \\x escape"),
            ("import \"\\ud800\";", "invalid \\u escape"),
            ("import \"\\xff\";", "import path is not valid UTF-8"),
            ("import \"é\";", "non-ASCII character in an import path"),
        ] {
            assert_eq!(paths(src), Err(what), "{src}");
        }
    }

    #[test]
    fn escapes_decode_to_bytes() {
        assert_eq!(
            paths("import \"\\x2e\\x2f\\u0041\\\n.\\\r\nsol\\\\\\'\\\"\\xc3\\xa9\";").unwrap(),
            ["./A.sol\\'\"é"]
        );
    }

    #[test]
    fn the_vector_search_agrees_with_a_byte_loop_at_every_alignment() {
        let text = format!("{}i{}/{}\"", "x".repeat(37), "y".repeat(16), "z".repeat(5));
        let src = text.as_bytes();
        for from in 0..=src.len() {
            let want = src[from..]
                .iter()
                .position(|b| b"i/\"".contains(b))
                .map_or(src.len(), |p| p + from);
            assert_eq!(find(src, from, [b'i', b'/', b'"']), want);
        }
        assert_eq!(find(b"", 0, [b'i']), 0);
    }

    #[test]
    fn truncating_a_file_never_panics_and_never_invents_an_import() {
        let src = "/* c */ import {A as B} from \"./a\\x2esol\"; contract C { string s = 'x\\'{'; } import \"b\";";
        for end in 0..=src.len() {
            if let Ok(found) = paths(&src[..end]) {
                assert!(vec!["./a.sol", "b"]
                    .starts_with(&found.iter().map(|s| &**s).collect::<Vec<_>>()));
            }
        }
    }

    #[test]
    fn rewriting_keeps_quotes_and_escapes_the_target() {
        let src = b"import 'a'; import \"b\";";
        let mut found = Vec::new();
        scan(src, &mut found).unwrap();
        let targets: [&[u8]; 2] = [b"/x'\\\"y", "/é".as_bytes()];
        let out = rewrite(src, found.into_iter().zip(targets));
        assert_eq!(
            String::from_utf8(out).unwrap(),
            "import '/x\\'\\\\\"y'; import \"/\\xc3\\xa9\";"
        );
    }
}
