//! POSIX path arithmetic with the semantics of Node's `path.resolve`, and file globbing.

use std::path::Path;

/// Joins `path` to `base` unless it is absolute, then removes `.`, `..` and empty segments.
pub fn resolve(base: &str, path: &str) -> String {
    let joined = if path.starts_with('/') { path.to_owned() } else { format!("{base}/{path}") };
    let mut parts: Vec<&str> = Vec::new();
    for part in joined.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            part => parts.push(part),
        }
    }
    format!("/{}", parts.join("/"))
}

pub fn parent(path: &str) -> &str {
    match path.rfind('/') {
        Some(0) | None => "/",
        Some(i) => &path[..i],
    }
}

/// Files below `root` that match any comma-separated pattern, sorted, as absolute paths.
/// `**` spans directories, `*` and `?` stay inside one name, `{a,b}` tries both.
/// Hidden names match only a pattern that spells out the dot.
pub fn glob(root: &Path, patterns: &str) -> Vec<String> {
    let patterns: Vec<Vec<String>> = split_top_level(patterns)
        .iter()
        .flat_map(|p| expand_braces(p))
        .map(|p| p.trim_start_matches("./").split('/').map(str::to_owned).collect())
        .collect();
    let mut found = Vec::new();
    walk(root, &mut Vec::new(), &patterns, &mut found);
    found.sort();
    found
}

fn walk(dir: &Path, prefix: &mut Vec<String>, patterns: &[Vec<String>], found: &mut Vec<String>) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let Ok(name) = entry.file_name().into_string() else { continue };
        prefix.push(name);
        let path = entry.path();
        // `file_type` does not follow links, so a linked directory cannot start a cycle.
        let is_dir = entry.file_type().is_ok_and(|t| t.is_dir());
        if is_dir {
            if patterns.iter().any(|p| matches(p, prefix, true)) {
                walk(&path, prefix, patterns, found);
            }
        } else if path.is_file() && patterns.iter().any(|p| matches(p, prefix, false)) {
            if let Some(path) = path.to_str() {
                found.push(path.to_owned());
            }
        }
        prefix.pop();
    }
}

/// With `partial`, asks whether something below `path` could still match.
fn matches(pattern: &[String], path: &[String], partial: bool) -> bool {
    match (pattern.split_first(), path.split_first()) {
        (None, None) => !partial,
        (None, Some(_)) => false,
        (Some(_), None) => partial || pattern.iter().all(|p| p == "**"),
        (Some((head, rest)), Some((name, tail))) => {
            if head == "**" {
                return matches(rest, path, partial) || (!name.starts_with('.') && matches(pattern, tail, partial));
            }
            name_matches(head.as_bytes(), name.as_bytes(), true) && matches(rest, tail, partial)
        }
    }
}

fn name_matches(pattern: &[u8], name: &[u8], first: bool) -> bool {
    let hidden = first && name.first() == Some(&b'.');
    match pattern.first() {
        None => name.is_empty(),
        Some(b'*') if !hidden => {
            name_matches(&pattern[1..], name, false) || (!name.is_empty() && name_matches(pattern, &name[1..], false))
        }
        Some(b'?') if !hidden => !name.is_empty() && name_matches(&pattern[1..], &name[1..], false),
        Some(c) => name.first() == Some(c) && name_matches(&pattern[1..], &name[1..], false),
    }
}

fn split_top_level(text: &str) -> Vec<String> {
    let (mut parts, mut depth) = (vec![String::new()], 0);
    for c in text.chars() {
        match c {
            '{' => depth += 1,
            '}' => depth -= 1,
            ',' if depth == 0 => {
                parts.push(String::new());
                continue;
            }
            _ => {}
        }
        if let Some(last) = parts.last_mut() {
            last.push(c);
        }
    }
    parts.retain(|p| !p.is_empty());
    parts
}

fn expand_braces(pattern: &str) -> Vec<String> {
    let Some(open) = pattern.find('{') else { return vec![pattern.to_owned()] };
    let Some(close) = pattern[open..].find('}').map(|i| i + open) else { return vec![pattern.to_owned()] };
    pattern[open + 1..close]
        .split(',')
        .flat_map(|choice| expand_braces(&format!("{}{choice}{}", &pattern[..open], &pattern[close + 1..])))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hit(pattern: &str, path: &str) -> bool {
        let split = |s: &str| s.split('/').map(str::to_owned).collect::<Vec<_>>();
        matches(&split(pattern), &split(path), false)
    }

    #[test]
    fn resolves_like_node() {
        assert_eq!(resolve("/a/b", "../c/./d.sol"), "/a/c/d.sol");
        assert_eq!(resolve("/a", "/x//y/"), "/x/y");
        assert_eq!(resolve("/", "../../a"), "/a");
        assert_eq!(parent("/a.sol"), "/");
        assert_eq!(parent("/x/a.sol"), "/x");
    }

    #[test]
    fn globs() {
        assert!(hit("src/**/*.sol", "src/A.sol"));
        assert!(hit("src/**/*.sol", "src/a/b/A.s.sol"));
        assert!(!hit("src/**/*.sol", "src/.hidden/A.sol"));
        assert!(!hit("src/**/*.sol", "lib/A.sol"));
        assert!(!hit("src/*.sol", "src/a/A.sol"));
        assert!(!hit("src/*.sol", "src/A.sol.ts"));
        assert_eq!(expand_braces("a/{b,c}/*.{x,y}").len(), 4);
        assert_eq!(split_top_level("a,{b,c}d"), ["a", "{b,c}d"]);
    }
}
