//! Finds import paths without parsing the rest of the file, so a half-typed function body does not hide the graph.

/// The path literal of one import statement.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Literal {
    /// Byte range of the literal in the source, including its quotes.
    pub start: u32,
    pub end: u32,
    /// The decoded path.
    pub path: String,
}

enum Token<'a> {
    Word(&'a [u8]),
    Text(usize, usize),
    Mark(u8),
}

struct Lexer<'a> {
    src: &'a [u8],
    at: usize,
}

fn is_word(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'$')
}

impl<'a> Lexer<'a> {
    fn starts_with(&self, text: &[u8]) -> bool {
        self.src[self.at..].starts_with(text)
    }

    fn skip_line_comment(&mut self) {
        while let Some(&byte) = self.src.get(self.at) {
            // Solidity also ends a line at U+2028 and U+2029.
            if matches!(byte, b'\n' | b'\r')
                || self.starts_with("\u{2028}".as_bytes())
                || self.starts_with("\u{2029}".as_bytes())
            {
                return;
            }
            self.at += 1;
        }
    }

    fn skip_block_comment(&mut self) {
        self.at += 2;
        while self.at < self.src.len() && !self.starts_with(b"*/") {
            self.at += 1;
        }
        self.at = (self.at + 2).min(self.src.len());
    }

    /// Consumes a string. Returns `None` when the line or the file ends first.
    fn text(&mut self, quote: u8) -> Option<Token<'a>> {
        let start = self.at;
        self.at += 1;
        while let Some(&byte) = self.src.get(self.at) {
            match byte {
                b'\\' => {
                    self.at += if self.src[self.at + 1..].starts_with(b"\r\n") {
                        3
                    } else {
                        2
                    }
                }
                b'\n' | b'\r' => return None,
                _ => {
                    self.at += 1;
                    if byte == quote {
                        return Some(Token::Text(start, self.at));
                    }
                }
            }
        }
        self.at = self.src.len();
        None
    }
}

impl<'a> Iterator for Lexer<'a> {
    type Item = Token<'a>;

    fn next(&mut self) -> Option<Token<'a>> {
        loop {
            let &byte = self.src.get(self.at)?;
            match byte {
                b' ' | b'\t' | b'\n' | b'\r' => self.at += 1,
                b'/' if self.starts_with(b"//") => self.skip_line_comment(),
                b'/' if self.starts_with(b"/*") => self.skip_block_comment(),
                b'"' | b'\'' => {
                    if let Some(token) = self.text(byte) {
                        return Some(token);
                    }
                }
                _ if is_word(byte) => {
                    let start = self.at;
                    while self.src.get(self.at).copied().is_some_and(is_word) {
                        self.at += 1;
                    }
                    return Some(Token::Word(&self.src[start..self.at]));
                }
                _ => {
                    self.at += 1;
                    return Some(Token::Mark(byte));
                }
            }
        }
    }
}

/// Decodes the body of a Solidity string literal. An invalid escape is kept as written, so the path will not resolve.
fn decode(body: &str) -> String {
    if !body.contains('\\') {
        return body.to_owned();
    }
    let hex = |at: usize, len: usize| {
        let digits = body.get(at..at + len)?;
        let valid = digits.bytes().all(|b| b.is_ascii_hexdigit());
        valid
            .then(|| u32::from_str_radix(digits, 16).ok())
            .flatten()
    };
    let bytes = body.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while let Some(&byte) = bytes.get(at) {
        let (decoded, used) = match (byte, bytes.get(at + 1)) {
            (b'\\', Some(&quote @ (b'\\' | b'\'' | b'"'))) => (Some(quote as u32), 2),
            (b'\\', Some(b'n')) => (Some(10), 2),
            (b'\\', Some(b'r')) => (Some(13), 2),
            (b'\\', Some(b't')) => (Some(9), 2),
            // A line continuation contributes nothing.
            (b'\\', Some(b'\r')) if bytes.get(at + 2) == Some(&b'\n') => (None, 3),
            (b'\\', Some(b'\n' | b'\r')) => (None, 2),
            (b'\\', Some(b'x')) => match hex(at + 2, 2) {
                Some(value) => (Some(value), 4),
                None => (Some(byte as u32), 1),
            },
            (b'\\', Some(b'u')) => {
                if let Some(c) = hex(at + 2, 4).and_then(char::from_u32) {
                    out.extend_from_slice(c.encode_utf8(&mut [0; 4]).as_bytes());
                    (None, 6)
                } else {
                    (Some(byte as u32), 1)
                }
            }
            _ => (Some(byte as u32), 1),
        };
        out.extend(decoded.map(|value| value as u8));
        at += used;
    }
    String::from_utf8(out).unwrap_or_else(|_| body.to_owned())
}

/// Returns the path of every import statement, in source order.
pub fn scan_imports(source: &str) -> Vec<Literal> {
    let mut found = Vec::new();
    let mut lexer = Lexer {
        src: source.as_bytes(),
        at: if source.starts_with('\u{feff}') { 3 } else { 0 },
    };
    let mut depth = 0usize;
    // An import can only start where a new top-level item can.
    let mut at_item = true;
    while let Some(token) = lexer.next() {
        match token {
            Token::Word(b"import") if at_item && depth == 0 => {
                at_item = scan_statement(source, &mut lexer, &mut found);
                continue;
            }
            Token::Mark(b'{') => depth += 1,
            Token::Mark(b'}') => {
                depth = depth.saturating_sub(1);
                at_item = depth == 0;
                continue;
            }
            Token::Mark(b';') => {
                at_item = depth == 0;
                continue;
            }
            _ => {}
        }
        at_item = false;
    }
    found
}

/// Reads one statement after its `import` keyword. The first string is the path in every import form.
/// Returns whether the next token can start another item.
fn scan_statement(source: &str, lexer: &mut Lexer, found: &mut Vec<Literal>) -> bool {
    loop {
        let before = lexer.at;
        match lexer.next() {
            Some(Token::Text(start, end)) => {
                // solc rejects a path with unescaped non-ASCII letters. Leave the statement alone, so solc reports it.
                if let Some(body) = source
                    .get(start + 1..end - 1)
                    .filter(|body| body.is_ascii())
                {
                    found.push(Literal {
                        start: start as u32,
                        end: end as u32,
                        path: decode(body),
                    });
                }
                // Do not let a missing `;` swallow the next import.
                return true;
            }
            Some(Token::Mark(b'{' | b'}' | b',' | b'*')) => {}
            Some(Token::Word(b"import" | b"pragma" | b"contract" | b"interface" | b"library")) => {
                lexer.at = before;
                return true;
            }
            Some(Token::Word(_)) => {}
            Some(Token::Mark(mark)) => return mark == b';',
            None => return false,
        }
    }
}

/// Replaces each literal with its target. Targets are encoded as Solidity strings inside the original quotes.
pub fn rewrite<'t>(
    source: &str,
    literals: &[Literal],
    target: impl Fn(usize) -> &'t str,
) -> String {
    use std::fmt::Write;
    let mut out = String::with_capacity(source.len() + literals.len() * 48);
    let mut copied = 0;
    for (index, literal) in literals.iter().enumerate() {
        let (start, end) = (literal.start as usize, literal.end as usize);
        out.push_str(source.get(copied..=start).unwrap_or_default());
        let quote = source.as_bytes().get(start).copied().unwrap_or(b'"');
        for byte in target(index).bytes() {
            match byte {
                b'\\' => out.push_str("\\\\"),
                _ if byte == quote => out.extend(['\\', byte as char]),
                0x20..=0x7e => out.push(byte as char),
                _ => {
                    // Writing to a String cannot fail.
                    let _ = write!(out, "\\x{byte:02x}");
                }
            }
        }
        copied = end - 1;
    }
    out.push_str(source.get(copied..).unwrap_or_default());
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn paths(source: &str) -> Vec<String> {
        scan_imports(source).into_iter().map(|l| l.path).collect()
    }

    #[test]
    fn every_import_form() {
        let source = r#"
            import "./a.sol"; import './b.sol' as B;
            import * as C from "./c.sol";
            import {D, E as F} from "./d.sol";
            import/**/{
                G // "./no.sol"
            } from /* './no.sol' */ "./g.sol";
        "#;
        assert_eq!(
            paths(source),
            ["./a.sol", "./b.sol", "./c.sol", "./d.sol", "./g.sol"]
        );
    }

    #[test]
    fn comments_strings_and_bodies_are_not_imports() {
        let source = r#"
            // import "./no.sol";
            /* import "./no.sol"; */
            string constant S = "import './no.sol';";
            contract A { function f() public { string memory import_ = "x"; assembly { let x := 1 } } }
            import "./yes.sol";
            contract importer {}
        "#;
        assert_eq!(paths(source), ["./yes.sol"]);
    }

    #[test]
    fn a_half_typed_body_or_import_keeps_the_other_imports() {
        assert_eq!(
            paths("import \"./a.sol\";\ncontract A { function f( "),
            ["./a.sol"]
        );
        assert_eq!(
            paths("import \"./a.sol\"\nimport \"./b.sol\";"),
            ["./a.sol", "./b.sol"]
        );
        assert_eq!(paths("import {A,\nimport \"./b.sol\";"), ["./b.sol"]);
        assert_eq!(paths("import \"./a\nimport \"./b.sol\";"), ["./b.sol"]);
        assert_eq!(paths("import"), [""; 0]);
    }

    #[test]
    fn windows_text_is_accepted() {
        assert_eq!(
            paths("\u{feff}import \"./a.sol\";\r\nimport \".\\\\b.sol\";\r\n"),
            ["./a.sol", ".\\b.sol"]
        );
    }

    #[test]
    fn escapes_decode_like_solidity() {
        assert_eq!(
            paths(r#"import "./\x41\u00e9\'\"\\.sol";"#),
            ["./A\u{e9}'\"\\.sol"]
        );
        assert_eq!(paths(r#"import "./\xc3\xa9.sol";"#), ["./\u{e9}.sol"]);
        assert_eq!(paths("import \"./a\\\n.sol\";"), ["./a.sol"]);
        assert_eq!(paths(r#"import "./\xzz.sol";"#), [r"./\xzz.sol"]);
        assert_eq!(paths("import \"./\u{e9}.sol\";"), [""; 0]);
    }

    #[test]
    fn rewriting_changes_only_the_literals_and_round_trips() {
        let source = "import './a.sol' as A; // './a.sol'\nimport \"b.sol\";\ncontract X {}\n";
        let literals = scan_imports(source);
        let targets = ["C:/p/it's é.sol", "C:/p/b.sol"];
        let rewritten = rewrite(source, &literals, |i| targets[i]);
        assert_eq!(
            rewritten,
            "import 'C:/p/it\\'s \\xc3\\xa9.sol' as A; // './a.sol'\nimport \"C:/p/b.sol\";\ncontract X {}\n"
        );
        assert_eq!(paths(&rewritten), targets);
    }
}
