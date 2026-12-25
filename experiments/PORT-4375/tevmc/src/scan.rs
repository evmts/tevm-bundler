//! Finds Solidity import paths and rewrites them, leaving every other byte alone.
//!
//! The output must equal what `@tevm/resolutions` hands to solc: solc hashes the source text
//! into the bytecode's metadata, so one different byte here is a different contract there.

pub struct Import {
    /// The path after decoding string escapes.
    pub path: String,
    /// Byte range of the raw path, without its quotes.
    start: usize,
    end: usize,
}

fn is_identifier(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'$'
}

/// The index after a comment that starts at `i`, or `i` when none does.
fn skip_comment(code: &[u8], i: usize) -> usize {
    if code[i] != b'/' {
        return i;
    }
    match code.get(i + 1) {
        Some(b'/') => code[i..].iter().position(|b| matches!(b, b'\n' | b'\r')).map_or(code.len(), |n| i + n),
        Some(b'*') => code[i + 2..].windows(2).position(|w| w == b"*/").map_or(code.len(), |n| i + n + 4),
        _ => i,
    }
}

/// The index after the string that opens at `i`. An unterminated string ends at its line.
fn skip_string(code: &[u8], i: usize) -> usize {
    let quote = code[i];
    let mut at = i + 1;
    while at < code.len() {
        match code[at] {
            b'\\' if code[at + 1..].starts_with(b"\r\n") => at += 3,
            b'\\' => at += 2,
            b if b == quote => return at + 1,
            b'\n' | b'\r' => return at,
            _ => at += 1,
        }
    }
    code.len()
}

pub fn imports(source: &str) -> Vec<Import> {
    let code = source.as_bytes();
    let mut found = Vec::new();
    let mut i = 0;
    while i < code.len() {
        let after = skip_comment(code, i);
        if after != i {
            i = after;
        } else if matches!(code[i], b'"' | b'\'') {
            i = skip_string(code, i);
        } else if is_identifier(code[i]) {
            let start = i;
            while i < code.len() && is_identifier(code[i]) {
                i += 1;
            }
            if &code[start..i] == b"import" {
                i = import_path(source, i, &mut found);
            }
        } else {
            i += 1;
        }
    }
    found
}

/// Reads up to the first string or semicolon after `import`. Returns where scanning resumes.
fn import_path(source: &str, mut i: usize, found: &mut Vec<Import>) -> usize {
    let code = source.as_bytes();
    while i < code.len() {
        let after = skip_comment(code, i);
        if after != i {
            i = after;
            continue;
        }
        match code[i] {
            b';' => return i + 1,
            quote @ (b'"' | b'\'') => {
                let next = skip_string(code, i);
                let end = if next - 1 > i && code[next - 1] == quote { next - 1 } else { next };
                found.push(Import { path: decode(&source[i + 1..end]), start: i + 1, end });
                return next;
            }
            _ => i += 1,
        }
    }
    i
}

fn hex(bytes: &[u8]) -> Option<u32> {
    let text = std::str::from_utf8(bytes).ok()?;
    if !text.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    u32::from_str_radix(text, 16).ok()
}

/// Length of a backslash-newline at `i`, which contributes no bytes to the string.
fn continuation(raw: &[u8], i: usize) -> usize {
    match &raw[i..] {
        [b'\\', b'\r', b'\n', ..] => 3,
        [b'\\', b'\r' | b'\n', ..] => 2,
        _ => 0,
    }
}

fn decode(raw: &str) -> String {
    if !raw.contains('\\') {
        return raw.to_owned();
    }
    let raw = raw.as_bytes();
    // Continuations vanish first, so an escape may be split across lines.
    let mut joined = Vec::with_capacity(raw.len());
    let mut i = 0;
    while i < raw.len() {
        let skip = continuation(raw, i);
        if skip > 0 {
            i += skip;
        } else if raw[i..].starts_with(b"\\\\") {
            joined.extend(b"\\\\");
            i += 2;
        } else {
            joined.push(raw[i]);
            i += 1;
        }
    }
    let mut out = Vec::with_capacity(joined.len());
    let mut i = 0;
    while i < joined.len() {
        let rest = &joined[i..];
        if rest.len() < 2 || rest[0] != b'\\' {
            out.push(joined[i]);
            i += 1;
            continue;
        }
        let simple = match rest[1] {
            b'r' => Some(b'\r'),
            b't' => Some(b'\t'),
            b'n' => Some(b'\n'),
            c @ (b'\\' | b'"' | b'\'') => Some(c),
            _ => None,
        };
        if let Some(byte) = simple {
            out.push(byte);
            i += 2;
        } else if let Some(byte) = (rest[1] == b'x').then(|| rest.get(2..4).and_then(hex)).flatten() {
            out.push(byte as u8);
            i += 4;
        } else if let Some(unit) = (rest[1] == b'u').then(|| rest.get(2..6).and_then(hex)).flatten() {
            let low = (rest.get(6..8) == Some(b"\\u")).then(|| rest.get(8..12).and_then(hex)).flatten();
            let (units, used) = match low {
                Some(low) if (0xd800..0xdc00).contains(&unit) && (0xdc00..0xe000).contains(&low) => {
                    (vec![unit as u16, low as u16], 12)
                }
                _ => (vec![unit as u16], 6),
            };
            out.extend(String::from_utf16_lossy(&units).as_bytes());
            i += used;
        } else {
            out.push(b'\\');
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Spells `path` as the body of a Solidity string literal delimited by `quote`.
fn encode(path: &str, quote: u8) -> String {
    let mut out = String::with_capacity(path.len());
    for c in path.chars() {
        match c {
            '\\' => out.push_str("\\\\"),
            c if c == quote as char => {
                out.push('\\');
                out.push(c);
            }
            ' '..='~' => out.push(c),
            c if (c as u32) < 0x10000 => out.push_str(&format!("\\u{:04x}", c as u32)),
            // solc encodes each \u separately, so characters above U+FFFF need their UTF-8 bytes.
            c => c.encode_utf8(&mut [0; 4]).bytes().for_each(|b| out.push_str(&format!("\\x{b:x}"))),
        }
    }
    out
}

/// Replaces the i-th import path with `targets[i]`.
pub fn rewrite(source: &str, imports: &[Import], targets: &[String]) -> String {
    let code = source.as_bytes();
    let mut out = String::with_capacity(source.len() + imports.len() * 64);
    let mut last = 0;
    for (import, target) in imports.iter().zip(targets) {
        out.push_str(&source[last..import.start]);
        out.push_str(&encode(target, code[import.start - 1]));
        // Keep line continuations so that later diagnostics report the right line.
        let mut i = import.start;
        while i < import.end {
            let length = continuation(&code[..import.end], i);
            // `i` can point inside a multi-byte character, so slice only at a continuation.
            if length > 0 {
                out.push_str(&source[i..i + length]);
            }
            i += length.max(1);
        }
        last = import.end;
    }
    out.push_str(&source[last..]);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn paths(source: &str) -> Vec<String> {
        imports(source).into_iter().map(|i| i.path).collect()
    }

    #[test]
    fn finds_every_import_form_and_nothing_else() {
        let source = r#"
            import "./a.sol"; import './b.sol' as B; import {X as Y, Z} from "c/d.sol";
            import * as All from /* "no.sol" */ "./e.sol";
            // import "./comment.sol";
            /* import "./block.sol"; */
            string constant s = 'import "./string.sol";';
            uint important = 1; uint $import;
        "#;
        assert_eq!(paths(source), ["./a.sol", "./b.sol", "c/d.sol", "./e.sol"]);
    }

    #[test]
    fn survives_truncated_input() {
        for source in ["import", "import \"", "import 'x", "/*", "/", "\"\\", "import \"a\\", "'\\\r"] {
            imports(source);
        }
        assert_eq!(paths("import \"x"), ["x"]);
    }

    #[test]
    fn decodes_escapes() {
        assert_eq!(paths(r#"import "\x61\x2esol";"#), ["a.sol"]);
        assert_eq!(paths(r#"import "\u6f22\\x\"";"#), ["漢\\x\""]);
        assert_eq!(paths("import \"a\\\nb\";"), ["ab"]);
        assert_eq!(paths(r#"import "\ud83d\udea2.sol";"#), ["🚢.sol"]);
    }

    #[test]
    fn rewrites_only_the_path() {
        let source = "// é\nimport {A} from './a.sol'; // './a.sol'\nstring s = './a.sol';";
        let out = rewrite(source, &imports(source), &["/p/it's/漢.sol".into()]);
        assert_eq!(out, "// é\nimport {A} from '/p/it\\'s/\\u6f22.sol'; // './a.sol'\nstring s = './a.sol';");
    }

    #[test]
    fn keeps_line_continuations() {
        let source = "import \"a\\\n.sol\";";
        assert_eq!(rewrite(source, &imports(source), &["/x".into()]), "import \"/x\\\n\";");
        let source = "import './é\\\n漢.sol';";
        assert_eq!(rewrite(source, &imports(source), &["/x".into()]), "import '/x\\\n';");
    }
}
