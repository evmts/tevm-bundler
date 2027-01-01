//! Solidity tokenizer. Positions are UTF-8 byte offsets into the source.

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct Span {
    pub start: usize,
    pub end: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Ident,
    Number,
    Str,
    /// One ASCII punctuation byte. `=>` is folded into `Arrow`.
    Punct(u8),
    Arrow,
    End,
}

#[derive(Clone, Copy, Debug)]
pub struct Token {
    pub kind: Kind,
    pub span: Span,
    /// Index into `Lexed::docs` of the NatSpec block that directly precedes this token.
    pub doc: Option<usize>,
}

pub struct Lexed {
    pub tokens: Vec<Token>,
    pub docs: Vec<String>,
    pub problems: Vec<(Span, String)>,
}

fn is_ident_start(byte: u8) -> bool {
    byte.is_ascii_alphabetic() || byte == b'_' || byte == b'$'
}

fn is_ident(byte: u8) -> bool {
    is_ident_start(byte) || byte.is_ascii_digit()
}

fn line_end(bytes: &[u8], from: usize) -> usize {
    bytes[from..].iter().position(|b| matches!(b, b'\n' | b'\r')).map_or(bytes.len(), |n| from + n)
}

/// Strips the leading ` * ` gutter from every line of a `/** */` body.
fn block_doc(body: &str) -> String {
    body.lines()
        .map(|line| {
            let line = line.trim();
            line.strip_prefix('*').map_or(line, str::trim_start)
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// Tokenizes `source`. Unterminated strings and comments end at the line break, so one
/// unfinished edit never swallows the rest of the file.
pub fn lex(source: &str) -> Lexed {
    let bytes = source.as_bytes();
    let mut out = Lexed { tokens: Vec::with_capacity(bytes.len() / 5), docs: Vec::new(), problems: Vec::new() };
    let mut doc: Option<usize> = None;
    let mut doc_is_line = false;
    let mut i = 0;
    while i < bytes.len() {
        let start = i;
        let byte = bytes[i];
        if byte.is_ascii_whitespace() {
            i += 1;
            continue;
        }
        if byte == b'/' && bytes.get(i + 1) == Some(&b'/') {
            i = line_end(bytes, i);
            let is_doc = bytes.get(start + 2) == Some(&b'/') && bytes.get(start + 3) != Some(&b'/');
            if is_doc {
                let text = source[start + 3..i].trim();
                match doc {
                    Some(index) if doc_is_line => {
                        out.docs[index].push('\n');
                        out.docs[index].push_str(text);
                    }
                    _ => {
                        out.docs.push(text.to_owned());
                        doc = Some(out.docs.len() - 1);
                    }
                }
                doc_is_line = true;
            }
            continue;
        }
        if byte == b'/' && bytes.get(i + 1) == Some(&b'*') {
            let is_doc = bytes.get(i + 2) == Some(&b'*') && bytes.get(i + 3) != Some(&b'/');
            match source.get(i + 2..).and_then(|rest| rest.find("*/")) {
                Some(length) => {
                    i += length + 4;
                    if is_doc {
                        out.docs.push(block_doc(source.get(start + 3..i - 2).unwrap_or_default()));
                        doc = Some(out.docs.len() - 1);
                        doc_is_line = false;
                    }
                }
                None => {
                    i = line_end(bytes, i);
                    out.problems.push((Span { start, end: i }, "Unterminated comment".to_owned()));
                }
            }
            continue;
        }
        let kind = if is_ident_start(byte) {
            while i < bytes.len() && is_ident(bytes[i]) {
                i += 1;
            }
            // hex"..." and unicode"..." literals
            if matches!(&source[start..i], "hex" | "unicode") && matches!(bytes.get(i), Some(b'"' | b'\'')) {
                continue;
            }
            Kind::Ident
        } else if byte.is_ascii_digit() || (byte == b'.' && bytes.get(i + 1).is_some_and(u8::is_ascii_digit)) {
            while i < bytes.len()
                && (is_ident(bytes[i]) || (bytes[i] == b'.' && bytes.get(i + 1).is_some_and(u8::is_ascii_digit)))
            {
                i += 1;
            }
            Kind::Number
        } else if byte == b'"' || byte == b'\'' {
            i += 1;
            loop {
                match bytes.get(i) {
                    None | Some(b'\n' | b'\r') => {
                        out.problems.push((Span { start, end: i }, "Unterminated string".to_owned()));
                        break;
                    }
                    Some(b'\\') => i = (i + 2).min(bytes.len()),
                    Some(b) if *b == byte => {
                        i += 1;
                        break;
                    }
                    Some(_) => i += 1,
                }
            }
            Kind::Str
        } else if byte == b'=' && bytes.get(i + 1) == Some(&b'>') {
            i += 2;
            Kind::Arrow
        } else if byte.is_ascii() {
            i += 1;
            Kind::Punct(byte)
        } else {
            // Stray non-ASCII text outside strings and comments: skip the whole character.
            i += 1;
            while i < bytes.len() && !source.is_char_boundary(i) {
                i += 1;
            }
            out.problems.push((Span { start, end: i }, "Unexpected character".to_owned()));
            continue;
        };
        out.tokens.push(Token { kind, span: Span { start, end: i }, doc: doc.take() });
        doc_is_line = false;
    }
    out.tokens.push(Token { kind: Kind::End, span: Span { start: bytes.len(), end: bytes.len() }, doc: None });
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn texts(source: &str) -> Vec<&str> {
        lex(source).tokens.iter().map(|t| &source[t.span.start..t.span.end]).collect()
    }

    #[test]
    fn splits_tokens_and_ignores_comments() {
        assert_eq!(
            texts("a/*x*/=>b // c\n 1.5e3 hex\"00\" 'q\\'q' .5"),
            ["a", "=>", "b", "1.5e3", "\"00\"", "'q\\'q'", ".5", ""]
        );
    }

    #[test]
    fn attaches_natspec_to_the_next_token() {
        let lexed = lex("/// one\n/// two\nfunction\n/** three\n * four */ x //// no\n y");
        let docs: Vec<_> = lexed.tokens.iter().map(|t| t.doc.map(|d| lexed.docs[d].as_str())).collect();
        assert_eq!(docs, [Some("one\ntwo"), Some("three\nfour"), None, None]);
    }

    #[test]
    fn an_unfinished_string_or_comment_ends_at_the_line() {
        let source = "a \"unfinished\nb /* open\nc";
        assert_eq!(texts(source), ["a", "\"unfinished", "b", "c", ""]);
        assert_eq!(lex(source).problems.len(), 2);
    }

    #[test]
    fn survives_every_byte_prefix_of_unicode_text() {
        let source = "contract Ü { string s = unicode\"é😀\"; /** ✓ */ }";
        for end in 0..=source.len() {
            if source.is_char_boundary(end) {
                let lexed = lex(&source[..end]);
                assert_eq!(lexed.tokens.last().map(|t| t.kind), Some(Kind::End));
            }
        }
    }
}
