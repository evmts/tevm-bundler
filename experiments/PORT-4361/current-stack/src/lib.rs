//! Import graph for the common case, in safe Rust on napi-rs. Returns `None` where the C core
//! would decline, so the caller falls back to JavaScript in the same way.
use napi_derive::napi;
use std::collections::{HashMap, HashSet};
use std::path::{Component, Path, PathBuf};

#[napi(object)]
pub struct Module {
    pub id: String,
    pub raw_code: String,
    pub imported_ids: Vec<String>,
    pub code: String,
}

fn is_ident(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'$'
}

fn last_import(text: &str) -> Option<usize> {
    let bytes = text.as_bytes();
    text.rmatch_indices("import")
        .map(|(at, _)| at)
        .find(|&at| {
            !bytes.get(at + 6).is_some_and(|&b| is_ident(b)) && (at == 0 || !is_ident(bytes[at - 1]))
        })
}

fn skip_comment(text: &str, at: usize) -> usize {
    let rest = &text.as_bytes()[at..];
    if rest.starts_with(b"//") {
        return rest.iter().position(|b| matches!(b, b'\n' | b'\r')).map_or(text.len(), |n| at + n);
    }
    if rest.starts_with(b"/*") {
        return text.get(at + 2..).and_then(|t| t.find("*/")).map_or(text.len(), |n| at + n + 4);
    }
    at
}

fn skip_string(bytes: &[u8], at: usize) -> usize {
    let quote = bytes[at];
    let mut i = at + 1;
    while i < bytes.len() {
        match bytes[i] {
            b'\\' if bytes[i + 1..].starts_with(b"\r\n") => i += 3,
            b'\\' => i += 2,
            b if b == quote => return i + 1,
            b'\n' | b'\r' => return i,
            _ => i += 1,
        }
    }
    bytes.len()
}

/// Byte ranges between the quotes of every import path.
fn scan(text: &str) -> Option<Vec<(usize, usize)>> {
    let bytes = text.as_bytes();
    let mut found = Vec::new();
    let Some(limit) = last_import(text) else { return Some(found) };
    let mut i = 0;
    while i <= limit {
        let after = skip_comment(text, i);
        if after != i {
            i = after;
        } else if matches!(bytes[i], b'"' | b'\'') {
            i = skip_string(bytes, i);
        } else if is_ident(bytes[i]) {
            let start = i;
            while i < bytes.len() && is_ident(bytes[i]) {
                i += 1;
            }
            if &bytes[start..i] != b"import" {
                continue;
            }
            while i < bytes.len() {
                let after = skip_comment(text, i);
                if after != i {
                    i = after;
                } else if bytes[i] == b';' {
                    i += 1;
                    break;
                } else if matches!(bytes[i], b'"' | b'\'') {
                    let end = skip_string(bytes, i);
                    if end < i + 3 || bytes[end - 1] != bytes[i] || bytes[i + 1..end - 1].contains(&b'\\') {
                        return None;
                    }
                    found.push((i + 1, end - 1));
                    i = end;
                    break;
                } else {
                    i += 1;
                }
            }
        } else {
            i += 1;
        }
    }
    Some(found)
}

fn normalize(path: &Path) -> PathBuf {
    let mut out = PathBuf::from("/");
    for part in path.components() {
        match part {
            Component::ParentDir => drop(out.pop()),
            Component::Normal(name) => out.push(name),
            _ => (),
        }
    }
    out
}

fn resolve(directory: &Path, spec: &str, remappings: &[(String, String)], libs: &[String]) -> Option<String> {
    let to_string = |path: PathBuf| path.into_os_string().into_string().ok();
    if let Some((key, value)) = remappings.iter().find(|(key, _)| spec.starts_with(key.as_str())) {
        let root = normalize(Path::new(value));
        let target = normalize(Path::new(&format!("{value}{}", &spec[key.len()..])));
        return (value.starts_with('/') && target.starts_with(&root)).then(|| to_string(target))?;
    }
    if spec.starts_with('.') {
        return to_string(normalize(&directory.join(spec)));
    }
    if !spec.ends_with(".sol") || spec.starts_with('/') {
        return None;
    }
    let ancestors = directory.ancestors().map(|dir| dir.join("node_modules"));
    for base in ancestors.chain(libs.iter().map(PathBuf::from)) {
        let candidate = normalize(&base.join(spec));
        if candidate.is_file() {
            return to_string(candidate);
        }
        if candidate.parent().is_some_and(Path::is_dir) {
            return None;
        }
    }
    None
}

fn version(text: &str) -> Option<&str> {
    let mut rest = text;
    for part in 0..3 {
        if part > 0 {
            rest = rest.strip_prefix('.')?;
        }
        let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
        rest = (digits > 0).then(|| &rest[digits..])?;
    }
    Some(rest)
}

fn has_pragma(text: &str) -> bool {
    let space = |c: char| c.is_ascii_whitespace() || c == '\x0b';
    text.match_indices("pragma").any(|(at, _)| {
        let rest = &text[at + 6..];
        let Some(rest) = rest.trim_start_matches(space).strip_prefix("solidity").filter(|_| rest.starts_with(space)) else {
            return false;
        };
        if !rest.starts_with(space) {
            return false;
        }
        let rest = rest.trim_start_matches(space);
        let bound = rest.strip_prefix(['^', '~']).or_else(|| {
            let bound = rest.strip_prefix(['<', '>'])?;
            Some(bound.strip_prefix('=').unwrap_or(bound))
        });
        let ends = |text: &str| text.trim_start_matches(space).starts_with(';');
        if version(bound.unwrap_or(rest).trim_start_matches(space)).is_some_and(ends) {
            return true;
        }
        let range = bound.filter(|_| rest.starts_with('>')).and_then(version);
        let upper = range.and_then(|tail| tail.trim_start_matches(space).strip_prefix('<'));
        upper.and_then(|tail| version(tail.trim_start_matches(space))).is_some_and(ends)
    })
}

#[napi]
pub fn module_factory_sync(
    path: String,
    raw_code: String,
    remappings: Vec<(String, String)>,
    libs: Vec<String>,
) -> Option<Vec<Module>> {
    // napi-rs replaces unpaired surrogates, which JavaScript strings may contain.
    if raw_code.contains('\u{fffd}') {
        return None;
    }
    let mut texts: HashMap<String, String> = HashMap::new();
    let mut seen = HashSet::new();
    let mut stack = vec![(path.clone(), Some(raw_code))];
    let mut modules = Vec::new();
    while let Some((id, entry)) = stack.pop() {
        if !seen.insert(id.clone()) {
            continue;
        }
        let raw_code = entry.or_else(|| texts.remove(&id))?;
        let directory = Path::new(&id).parent()?.to_owned();
        let mut code = String::with_capacity(raw_code.len() + 256);
        let mut imported_ids = Vec::new();
        let mut cursor = 0;
        for (start, end) in scan(&raw_code)? {
            let target = resolve(&directory, &raw_code[start..end], &remappings, &libs)?;
            if !target.bytes().all(|b| (0x20..0x7f).contains(&b) && !matches!(b, b'"' | b'\'' | b'\\')) {
                return None;
            }
            code.push_str(&raw_code[cursor..start]);
            code.push_str(&target);
            cursor = end;
            imported_ids.push(target);
        }
        code.push_str(&raw_code[cursor..]);
        if !has_pragma(&code) {
            return None;
        }
        for target in &imported_ids {
            // The entry's text came from the caller, but a cycle back to it still needs the file.
            if *target == path && !Path::new(target).is_file() {
                return None;
            }
            if !seen.contains(target) && !texts.contains_key(target) {
                texts.insert(target.clone(), std::fs::read_to_string(target).ok()?);
            }
            stack.push((target.clone(), None));
        }
        modules.push(Module { id, raw_code, imported_ids, code });
    }
    Some(modules)
}
