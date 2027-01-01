//! Lexical scan for Solidity import directives.
//!
//! Only the text around an import is parsed. Everything else is skipped by token class, so a
//! contract body that this program does not understand never hides or breaks an import. solc
//! remains the judge of the rest of the file, and it reports a real diagnostic.
#![forbid(unsafe_code)]

use alloc::string::String;
use alloc::vec::Vec;

/// One import directive.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Import {
    /// Byte offset of the opening quote.
    pub start: usize,
    /// Byte offset just past the closing quote.
    pub end: usize,
    /// The path after escape sequences are decoded.
    pub path: String,
}

/// Why a file cannot be scanned.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Problem {
    UnterminatedString,
    UnterminatedComment,
    UnclosedBrace,
    UnmatchedBrace,
    MalformedImport,
    BadEscape,
}

impl Problem {
    pub fn text(self) -> &'static str {
        match self {
            Problem::UnterminatedString => "unterminated string literal",
            Problem::UnterminatedComment => "unterminated comment",
            Problem::UnclosedBrace => "unclosed `{`",
            Problem::UnmatchedBrace => "unmatched `}`",
            Problem::MalformedImport => "malformed import directive",
            Problem::BadEscape => "invalid escape sequence in import path",
        }
    }
}

type Scan<T> = Result<T, (Problem, usize)>;

const PLAIN: u8 = 0;
const STOP: u8 = 1; // quote, slash, or brace
const WORD: u8 = 2; // `i`, the first letter of `import`

static CLASS: [u8; 256] = {
    let mut table = [PLAIN; 256];
    table[b'"' as usize] = STOP;
    table[b'\'' as usize] = STOP;
    table[b'/' as usize] = STOP;
    table[b'{' as usize] = STOP;
    table[b'}' as usize] = STOP;
    table[b'i' as usize] = WORD;
    table
};

fn is_ident(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'$'
}

fn at(src: &[u8], i: usize) -> u8 {
    src.get(i).copied().unwrap_or(0)
}

/// Returns the length of the line terminator at `i`, using the set that solc uses.
fn line_break(src: &[u8], i: usize) -> bool {
    match at(src, i) {
        0x0a..=0x0d => i < src.len(),
        0xe2 => at(src, i + 1) == 0x80 && matches!(at(src, i + 2), 0xa8 | 0xa9),
        _ => false,
    }
}

/// `i` is at a `/`. Returns the offset after the comment, or `i` when no comment starts here.
fn skip_comment(src: &[u8], i: usize) -> Scan<usize> {
    match at(src, i + 1) {
        b'/' => {
            let mut end = i + 2;
            while end < src.len() && !line_break(src, end) {
                end += 1;
            }
            Ok(end)
        }
        b'*' => {
            let mut end = i + 2;
            while let Some(step) = src.get(end..).and_then(|s| s.iter().position(|&b| b == b'*')) {
                end += step + 1;
                if at(src, end) == b'/' {
                    return Ok(end + 1);
                }
            }
            Err((Problem::UnterminatedComment, i))
        }
        _ => Ok(i),
    }
}

/// `i` is at an opening quote. Returns the offset after the closing quote.
fn skip_string(src: &[u8], i: usize) -> Scan<usize> {
    let quote = at(src, i);
    let mut end = i + 1;
    while end < src.len() {
        match src[end] {
            b'\\' if at(src, end + 1) == b'\r' && at(src, end + 2) == b'\n' => end += 3,
            b'\\' => end += 2,
            byte if byte == quote => return Ok(end + 1),
            0x0a..=0x0d => break,
            _ => end += 1,
        }
    }
    Err((Problem::UnterminatedString, i))
}

fn skip_blank(src: &[u8], mut i: usize) -> Scan<usize> {
    loop {
        match at(src, i) {
            b' ' | 0x09..=0x0d => i += 1,
            b'/' => {
                let next = skip_comment(src, i)?;
                if next == i {
                    return Ok(i);
                }
                i = next;
            }
            _ => return Ok(i),
        }
    }
}

fn word_end(src: &[u8], i: usize) -> usize {
    let mut end = i;
    if !at(src, i).is_ascii_digit() {
        while is_ident(at(src, end)) {
            end += 1;
        }
    }
    end
}

/// Reads an identifier, or the exact `keyword` when one is given, and the blanks after it.
fn expect_word(src: &[u8], i: usize, keyword: Option<&[u8]>) -> Scan<usize> {
    let end = word_end(src, i);
    let word = src.get(i..end).unwrap_or(&[]);
    if word.is_empty() || keyword.is_some_and(|k| k != word) {
        return Err((Problem::MalformedImport, i));
    }
    skip_blank(src, end)
}

fn hex(src: &[u8], i: usize, digits: usize) -> Option<u32> {
    let text = src.get(i..i + digits)?;
    text.iter().try_fold(0, |value, &b| Some(value * 16 + (b as char).to_digit(16)?))
}

fn decode(src: &[u8], start: usize, end: usize) -> Scan<String> {
    let mut bytes = Vec::with_capacity(end - start);
    let mut i = start;
    while i < end {
        let byte = src[i];
        if byte != b'\\' {
            bytes.push(byte);
            i += 1;
            continue;
        }
        let bad = (Problem::BadEscape, i);
        let kind = at(src, i + 1);
        i += 2;
        match kind {
            b'\n' => {}
            b'\r' => i += usize::from(at(src, i) == b'\n'),
            b'n' => bytes.push(b'\n'),
            b'r' => bytes.push(b'\r'),
            b't' => bytes.push(b'\t'),
            b'\\' | b'\'' | b'"' => bytes.push(kind),
            b'x' => {
                bytes.push(hex(src, i, 2).ok_or(bad)? as u8);
                i += 2;
            }
            b'u' => {
                let point = hex(src, i, 4).and_then(char::from_u32).ok_or(bad)?;
                bytes.extend_from_slice(point.encode_utf8(&mut [0; 4]).as_bytes());
                i += 4;
            }
            _ => return Err(bad),
        }
    }
    String::from_utf8(bytes).map_err(|_| (Problem::BadEscape, start))
}

/// `i` is just past the keyword `import`. Returns the directive and the offset after its `;`.
fn directive(src: &[u8], keyword: usize) -> Scan<(Import, usize)> {
    let malformed = |i| (Problem::MalformedImport, i);
    let mut i = skip_blank(src, keyword)?;
    let mut alias = true;
    match at(src, i) {
        b'"' | b'\'' => {}
        b'*' => {
            alias = false;
            i = skip_blank(src, i + 1)?;
            i = expect_word(src, i, Some(b"as"))?;
            i = expect_word(src, i, None)?;
            i = expect_word(src, i, Some(b"from"))?;
        }
        b'{' => {
            alias = false;
            loop {
                i = skip_blank(src, i + 1)?;
                i = expect_word(src, i, None)?;
                if is_ident(at(src, i)) {
                    i = expect_word(src, i, Some(b"as"))?;
                    i = expect_word(src, i, None)?;
                }
                match at(src, i) {
                    b',' => {}
                    b'}' => break,
                    _ => return Err(malformed(i)),
                }
            }
            i = skip_blank(src, i + 1)?;
            i = expect_word(src, i, Some(b"from"))?;
        }
        _ => return Err(malformed(i)),
    }
    if !matches!(at(src, i), b'"' | b'\'') {
        return Err(malformed(i));
    }
    let start = i;
    let end = skip_string(src, start)?;
    let path = decode(src, start + 1, end - 1)?;
    if path.is_empty() {
        return Err(malformed(start));
    }
    i = skip_blank(src, end)?;
    if alias && at(src, i) != b';' {
        i = expect_word(src, i, Some(b"as"))?;
        i = expect_word(src, i, None)?;
    }
    if at(src, i) != b';' {
        return Err(malformed(i));
    }
    Ok((Import { start, end, path }, i + 1))
}

/// Finds every import directive in source order.
///
/// `import` is a reserved word that is only legal at the top level, so it is ignored inside
/// braces. An unbalanced file is an error: the brace depth could otherwise hide an import.
pub fn scan(src: &[u8]) -> Scan<Vec<Import>> {
    let mut found = Vec::new();
    let mut opened = Vec::new();
    let mut i = 0;
    while let Some(&byte) = src.get(i) {
        match CLASS[byte as usize] {
            PLAIN => i += 1,
            WORD => {
                let whole = opened.is_empty()
                    && src[i..].starts_with(b"import")
                    && !is_ident(at(src, i + 6))
                    && (i == 0 || !is_ident(src[i - 1]));
                if whole {
                    let (import, next) = directive(src, i + 6)?;
                    found.push(import);
                    i = next;
                } else {
                    i += 1;
                }
            }
            _ => match byte {
                b'/' => i = skip_comment(src, i)?.max(i + 1),
                b'{' => {
                    opened.push(i);
                    i += 1;
                }
                b'}' => {
                    opened.pop().ok_or((Problem::UnmatchedBrace, i))?;
                    i += 1;
                }
                _ => i = skip_string(src, i)?,
            },
        }
    }
    match opened.first() {
        Some(&open) => Err((Problem::UnclosedBrace, open)),
        None => Ok(found),
    }
}

/// Returns `src` with each import path replaced by its resolved path, as a Solidity literal.
pub fn rewrite<'a>(src: &[u8], edits: impl Iterator<Item = (&'a Import, &'a str)>) -> Vec<u8> {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = Vec::with_capacity(src.len() + src.len() / 8 + 256);
    let mut from = 0;
    for (import, path) in edits {
        out.extend_from_slice(&src[from..=import.start]);
        let quote = src[import.start];
        for &byte in path.as_bytes() {
            match byte {
                b'\\' => out.extend_from_slice(b"\\\\"),
                _ if byte == quote => out.extend_from_slice(&[b'\\', quote]),
                0x20..=0x7e => out.push(byte),
                _ => out.extend_from_slice(&[b'\\', b'x', HEX[usize::from(byte >> 4)], HEX[usize::from(byte & 15)]]),
            }
        }
        from = import.end - 1;
    }
    out.extend_from_slice(&src[from..]);
    out
}

/// One-based line and column, counted in characters.
pub fn position(src: &[u8], offset: usize) -> (usize, usize) {
    let before = &src[..offset.min(src.len())];
    let line_start = before.iter().rposition(|&b| b == b'\n').map_or(0, |i| i + 1);
    let line = before.iter().filter(|&&b| b == b'\n').count() + 1;
    let column = before[line_start..].iter().filter(|&&b| b & 0xc0 != 0x80).count() + 1;
    (line, column)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{format, vec};

    fn paths(src: &str) -> Vec<String> {
        scan(src.as_bytes()).unwrap().into_iter().map(|i| i.path).collect()
    }
    fn problem(src: &str) -> (Problem, usize) {
        scan(src.as_bytes()).unwrap_err()
    }

    #[test]
    fn every_import_form() {
        let src = r#"import "a.sol"; import './b.sol' as B; import * as C from "c.sol";
            import {D} from 'd.sol'; import { E as F, G ,H as I } from "e.sol";import"f.sol";
            import/*x*/{from/**/as/**/as}from"g.sol"//y
            ;"#;
        assert_eq!(paths(src), ["a.sol", "./b.sol", "c.sol", "d.sol", "e.sol", "f.sol", "g.sol"]);
    }

    #[test]
    fn text_that_only_looks_like_an_import_is_ignored() {
        let src = r#"
            // import "no1.sol";
            /* import "no2.sol"; */
            /** import "no3.sol"; **/
            string constant S = "import 'no4.sol';"; string constant T = '\'; import "no5.sol";';
            contract C { string s = "}"; /* } */ // }
                function important() external { assembly { let import := 1 } } }
            uint constant reimport = 1; uint constant import_ = 2; uint constant $import = 3;
            import "yes.sol"; pragma experimental "import";"#;
        assert_eq!(paths(src), ["yes.sol"]);
    }

    #[test]
    fn line_terminators_match_solc() {
        for end in ["\n", "\r", "\r\n", "\u{b}", "\u{c}", "\u{2028}", "\u{2029}"] {
            assert_eq!(paths(&format!("// c{end}import 'x';")), ["x"], "{end:?}");
        }
        assert!(paths("// c\u{2027}import 'x';").is_empty());
    }

    #[test]
    fn escapes() {
        assert_eq!(paths(r#"import "a\x2fb\u00e9\"\'\\\n\t\r";"#), ["a/bé\"'\\\n\t\r"]);
        assert_eq!(paths("import \"a\\\nb\\\r\nc\";"), ["abc"]);
        assert_eq!(paths(r#"import "\xc3\xa9";"#), ["é"]);
        for bad in [r#"import "\q";"#, r#"import "\x4";"#, r#"import "\u12";"#, r#"import "\ud800";"#, r#"import "\xff";"#] {
            assert_eq!(problem(bad).0, Problem::BadEscape, "{bad}");
        }
    }

    #[test]
    fn broken_files_report_where() {
        assert_eq!(problem("import \"a"), (Problem::UnterminatedString, 7));
        assert_eq!(problem("/* x"), (Problem::UnterminatedComment, 0));
        assert_eq!(problem("/*/"), (Problem::UnterminatedComment, 0));
        assert_eq!(problem("contract A {\nimport 'x';"), (Problem::UnclosedBrace, 11));
        assert_eq!(problem("} import 'x';"), (Problem::UnmatchedBrace, 0));
        for bad in ["import;", "import a;", "import {} from 'x';", "import {a,} from 'x';", "import {a} 'x';",
            "import * from 'x';", "import 'x'", "import 'x' import 'y';", "import '';", "import * as 1 from 'x';"] {
            assert_eq!(problem(bad).0, Problem::MalformedImport, "{bad}");
        }
        assert_eq!(position("a\né é;".as_bytes(), 7), (2, 4));
    }

    #[test]
    fn rewriting_keeps_quotes_and_everything_else() {
        let src = "/*é*/import 'a';import {X} from \"b\" ; contract C {}";
        let found = scan(src.as_bytes()).unwrap();
        let to = ["/it's/é", "/q\"\\"];
        let out = rewrite(src.as_bytes(), found.iter().zip(to));
        let out = String::from_utf8(out).unwrap();
        assert_eq!(out, "/*é*/import '/it\\'s/\\xc3\\xa9';import {X} from \"/q\\\"\\\\\" ; contract C {}");
        let again: Vec<_> = paths(&out);
        assert_eq!(again, vec![String::from(to[0]), String::from(to[1])]);
    }

    #[test]
    fn fuzz_never_panics_and_spans_are_literals() {
        let parts = ["import", " ", "\"", "'", "/", "*", "\\", "{", "}", ";", "as", "from", "a", "é", "\n", "\r", "x", ",", "0", "\u{2028}"];
        let mut seed = 0x9e37_79b9_7f4a_7c15_u64;
        for _ in 0..200_000 {
            let mut src = String::new();
            loop {
                seed ^= seed << 13;
                seed ^= seed >> 7;
                seed ^= seed << 17;
                if seed % 17 == 0 {
                    break;
                }
                src.push_str(parts[(seed >> 8) as usize % parts.len()]);
            }
            match scan(src.as_bytes()) {
                Ok(found) => {
                    for import in &found {
                        let literal = &src[import.start..import.end];
                        let quote = literal.as_bytes()[0];
                        assert!(literal.len() > 2 && matches!(quote, b'"' | b'\'') && literal.as_bytes().last() == Some(&quote));
                    }
                    let same = rewrite(src.as_bytes(), found.iter().map(|i| (i, i.path.as_str())));
                    let same = scan(&same).unwrap();
                    assert!(same.iter().map(|i| &i.path).eq(found.iter().map(|i| &i.path)));
                }
                Err((_, offset)) => assert!(src.is_char_boundary(offset), "{src:?} {offset}"),
            }
        }
    }
}
