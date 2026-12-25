//! Import path to file path, with the rules of `@tevm/resolutions-rs`:
//! relative imports first, then the longest matching remapping, then Node's `node_modules`
//! walk, then the configured library directories.
//!
//! Answers are cached for the lifetime of one query and never across queries.

use crate::sys::{self, Errno, Stat, ELOOP, ENOENT, ENOTDIR};
use alloc::collections::BTreeMap;
use alloc::vec::Vec;

pub struct Config {
    pub remappings: Vec<(Vec<u8>, Vec<u8>)>,
    pub libs: Vec<Vec<u8>>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ResolveError {
    NotFound,
    LeavesTarget,
    Nul,
    Io(Errno),
}

type Resolved = Result<Vec<u8>, ResolveError>;

/// Appends one path component.
pub fn push(path: &mut Vec<u8>, component: &[u8]) {
    if !path.is_empty() && !path.ends_with(b"/") {
        path.push(b'/');
    }
    path.extend_from_slice(component);
}

pub fn join(base: &[u8], rest: &[u8]) -> Vec<u8> {
    if rest.starts_with(b"/") {
        return rest.to_vec();
    }
    let mut out = Vec::with_capacity(base.len() + rest.len() + 1);
    out.extend_from_slice(base);
    push(&mut out, rest);
    out
}

/// Removes the last component. Returns false at the root and for an empty path.
fn pop(path: &mut Vec<u8>) -> bool {
    match path.iter().rposition(|&b| b == b'/') {
        Some(0) if path.len() == 1 => false,
        Some(0) => {
            path.truncate(1);
            true
        }
        Some(at) => {
            path.truncate(at);
            true
        }
        None => {
            let had_component = !path.is_empty();
            path.clear();
            had_component
        }
    }
}

/// Applies `.` and `..` textually. `..` at the start of the path has nothing to remove.
pub fn normalize(path: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(path.len());
    if path.starts_with(b"/") {
        out.push(b'/');
    }
    apply(&mut out, path);
    out
}

fn apply(out: &mut Vec<u8>, path: &[u8]) {
    for part in path.split(|&b| b == b'/') {
        match part {
            b"" | b"." => {}
            b".." => {
                pop(out);
            }
            _ => push(out, part),
        }
    }
}

/// The directory part of a path, or `None` for the root and the empty path.
pub fn parent(path: &[u8]) -> Option<&[u8]> {
    fn trim(mut path: &[u8]) -> &[u8] {
        loop {
            path = match path {
                [b'/', b'.'] => b"/",
                [head @ .., b'/'] | [head @ .., b'/', b'.'] if !head.is_empty() => head,
                _ => return path,
            }
        }
    }
    let path = trim(path);
    if path.is_empty() || path == b"/" {
        return None;
    }
    match path.iter().rposition(|&b| b == b'/') {
        Some(at) => Some(trim(&path[..at.max(1)])),
        None => Some(b""),
    }
}

fn is_within(path: &[u8], root: &[u8]) -> bool {
    match path.strip_prefix(root) {
        Some(rest) => rest.is_empty() || rest.starts_with(b"/") || root.ends_with(b"/"),
        None => false,
    }
}

struct Directory {
    /// `<directory>/node_modules`, when it exists.
    modules: Option<Vec<u8>>,
    /// Nearest enclosing directory with a `node_modules`.
    next: Option<usize>,
}

pub struct Resolver {
    config: Config,
    cwd: Option<Result<Vec<u8>, Errno>>,
    /// Directory text to its physical path.
    physical: BTreeMap<Vec<u8>, Result<Vec<u8>, Errno>>,
    directories: Vec<Directory>,
    directory_index: BTreeMap<Vec<u8>, usize>,
    remapping_roots: Vec<Option<Result<Vec<u8>, Errno>>>,
    /// Non-relative imports. A remapped import does not depend on the importing file, and other
    /// imports depend only on the nearest `node_modules`. The key starts with that choice.
    seen: BTreeMap<Vec<u8>, Resolved>,
}

impl Resolver {
    pub fn new(config: Config) -> Self {
        let remapping_roots = config.remappings.iter().map(|_| None).collect();
        Resolver {
            config,
            cwd: None,
            physical: BTreeMap::new(),
            directories: Vec::new(),
            directory_index: BTreeMap::new(),
            remapping_roots,
            seen: BTreeMap::new(),
        }
    }

    pub fn cwd(&mut self) -> Result<&[u8], Errno> {
        match self.cwd.get_or_insert_with(sys::current_dir) {
            Ok(cwd) => Ok(cwd),
            Err(errno) => Err(*errno),
        }
    }

    /// Resolves symbolic links one component at a time, like `realpath(3)`.
    fn walk(&mut self, path: &[u8]) -> Result<(Vec<u8>, Option<Stat>), Errno> {
        if path.is_empty() {
            return Err(ENOENT);
        }
        let mut out = if path.starts_with(b"/") {
            b"/".to_vec()
        } else {
            self.cwd()?.to_vec()
        };
        let mut todo = path.to_vec();
        let mut at = 0;
        let mut links = 0;
        let mut last = None;
        while let Some(rest) = todo.get(at..).filter(|rest| !rest.is_empty()) {
            let len = rest.iter().position(|&b| b == b'/').unwrap_or(rest.len());
            let must_be_dir = len < rest.len();
            let component = &rest[..len];
            at += len + must_be_dir as usize;
            match component {
                b"" | b"." => continue,
                b".." => {
                    pop(&mut out);
                    last = None;
                    continue;
                }
                _ => {}
            }
            let depth = out.len();
            push(&mut out, component);
            let stat = sys::lstat(&out)?;
            if stat.is_symlink() {
                links += 1;
                if links > 40 {
                    return Err(ELOOP);
                }
                let mut target = sys::read_link(&out)?;
                if must_be_dir {
                    target.push(b'/');
                    target.extend_from_slice(&todo[at..]);
                }
                out.truncate(if target.starts_with(b"/") { 1 } else { depth });
                todo = target;
                at = 0;
                last = None;
            } else if must_be_dir && !stat.is_dir() {
                return Err(ENOTDIR);
            } else {
                last = Some(stat);
            }
        }
        Ok((out, last))
    }

    /// Physical path of `path`, and whether it is a regular file.
    fn canonical(&mut self, path: &[u8]) -> Result<(Vec<u8>, bool), Errno> {
        let split = path.iter().rposition(|&b| b == b'/');
        let leaf = &path[split.map_or(0, |at| at + 1)..];
        let is_file = |stat: Option<Stat>| stat.is_some_and(|stat| stat.is_file());
        let Some(split) = split.filter(|_| !matches!(leaf, b"" | b"." | b"..")) else {
            let (out, stat) = self.walk(path)?;
            return Ok((out, is_file(stat)));
        };
        let dir = &path[..split.max(1)];
        let known = match self.physical.get(dir) {
            Some(known) => known.clone(),
            None => {
                let found = self.walk(dir).map(|(out, _)| out);
                self.physical.insert(dir.to_vec(), found.clone());
                found
            }
        };
        let mut out = known?;
        push(&mut out, leaf);
        let stat = sys::lstat(&out)?;
        if stat.is_symlink() {
            let (out, stat) = self.walk(&out)?;
            return Ok((out, is_file(stat)));
        }
        Ok((out, stat.is_file()))
    }

    /// Index of the nearest directory at or above `dir` that has a `node_modules`.
    fn modules_near(&mut self, dir: &[u8]) -> Option<usize> {
        let mut fresh = Vec::new();
        let mut at = Some(dir);
        let mut below = None;
        while let Some(dir) = at {
            if let Some(&index) = self.directory_index.get(dir) {
                below = Some(index);
                break;
            }
            fresh.push(dir);
            at = parent(dir);
        }
        for dir in fresh.into_iter().rev() {
            let modules = join(dir, b"node_modules");
            let exists = sys::stat(&modules).is_ok_and(|stat| stat.is_dir());
            let next = below.and_then(|i| self.nearest(i));
            below = Some(self.directories.len());
            self.directory_index
                .insert(dir.to_vec(), self.directories.len());
            self.directories.push(Directory {
                modules: exists.then_some(modules),
                next,
            });
        }
        below.and_then(|i| self.nearest(i))
    }

    fn nearest(&self, index: usize) -> Option<usize> {
        let dir = self.directories.get(index)?;
        if dir.modules.is_some() {
            Some(index)
        } else {
            dir.next
        }
    }

    fn file(&mut self, path: &[u8]) -> Option<Vec<u8>> {
        self.canonical(path)
            .ok()
            .filter(|found| found.1)
            .map(|found| found.0)
    }

    fn in_modules(&mut self, mut near: Option<usize>, import: &[u8]) -> Option<Vec<u8>> {
        while let Some(index) = near {
            let dir = self.directories.get(index)?;
            near = dir.next;
            if let Some(path) = dir.modules.as_ref().map(|modules| join(modules, import)) {
                if let Some(found) = self.file(&path) {
                    return Some(found);
                }
            }
        }
        None
    }

    fn in_libs(&mut self, import: &[u8]) -> Option<Vec<u8>> {
        for i in 0..self.config.libs.len() {
            let lib = self.config.libs[i].clone();
            let mut direct = lib.clone();
            push(&mut direct, b".");
            push(&mut direct, import);
            if let Some(found) = self.file(&direct) {
                return Some(found);
            }
            if !import.starts_with(b"/") {
                let near = self.modules_near(&lib);
                if let Some(found) = self.in_modules(near, import) {
                    return Some(found);
                }
            }
        }
        None
    }

    /// Fails when the remapped path leaves the remapping target through a symbolic link. Checks
    /// existing ancestors too, so a missing file below an escaping link is also rejected.
    fn check_target(
        &mut self,
        mapping: usize,
        path: &[u8],
        suffix: &[u8],
    ) -> Result<(), ResolveError> {
        if self.remapping_roots[mapping].is_none() {
            let target = self.config.remappings[mapping].1.clone();
            let root = self
                .walk(if target.is_empty() { b"." } else { &target })
                .map(|(out, _)| out);
            self.remapping_roots[mapping] = Some(root);
        }
        let root = match &self.remapping_roots[mapping] {
            Some(Ok(root)) => root.clone(),
            Some(Err(ENOENT)) | None => return Ok(()),
            Some(Err(errno)) => return Err(ResolveError::Io(*errno)),
        };
        let base = path.len() - suffix.len();
        let mut rest = suffix;
        while !rest.is_empty() {
            let ancestor = &path[..base + rest.len()];
            match self.canonical(ancestor) {
                Ok((physical, _)) if is_within(&physical, &root) => return Ok(()),
                Ok(_) => return Err(ResolveError::LeavesTarget),
                Err(ENOENT) if !sys::lstat(ancestor).is_ok_and(|stat| stat.is_symlink()) => {}
                Err(errno) => return Err(ResolveError::Io(errno)),
            }
            rest = &rest[..rest.iter().rposition(|&b| b == b'/').unwrap_or(0)];
        }
        Ok(())
    }

    fn remapped(&mut self, mapping: usize, rest: &[u8]) -> Resolved {
        let start = rest
            .iter()
            .position(|b| !matches!(b, b'/' | b'\\'))
            .unwrap_or(rest.len());
        let mut suffix = Vec::with_capacity(rest.len());
        for part in rest[start..].split(|&b| b == b'/') {
            match part {
                b"" | b"." => {}
                b".." => {
                    if !pop(&mut suffix) {
                        return Err(ResolveError::LeavesTarget);
                    }
                }
                _ => push(&mut suffix, part),
            }
        }
        let path = join(&self.config.remappings[mapping].1, &suffix);
        self.check_target(mapping, &path, &suffix)?;
        Ok(path)
    }

    /// `dir` is the importing file's directory as given and `normal` is `normalize(dir)`.
    pub fn resolve(&mut self, dir: &[u8], normal: &[u8], import: &[u8]) -> Resolved {
        if import.contains(&0) {
            return Err(ResolveError::Nul);
        }
        let first = import.split(|&b| b == b'/').next().unwrap_or(&[]);
        if matches!(first, b"." | b"..") {
            let mut out = Vec::with_capacity(normal.len() + import.len() + 1);
            out.extend_from_slice(normal);
            apply(&mut out, import);
            return Ok(out);
        }
        // Longest prefix, and the first of equal prefixes.
        let mut mapping: Option<(usize, usize)> = None;
        for (i, (prefix, _)) in self.config.remappings.iter().enumerate() {
            if import.starts_with(prefix) && mapping.is_none_or(|(_, len)| prefix.len() > len) {
                mapping = Some((i, prefix.len()));
            }
        }
        let absolute = import.starts_with(b"/");
        let near = if mapping.is_some() || absolute {
            None
        } else {
            self.modules_near(dir)
        };
        let mut key = Vec::with_capacity(import.len() + 4);
        key.extend_from_slice(&near.map_or(u32::MAX, |near| near as u32).to_le_bytes());
        key.extend_from_slice(import);
        if let Some(known) = self.seen.get(&key) {
            return known.clone();
        }
        let found = match mapping {
            Some((index, len)) => self.remapped(index, &import[len..]),
            None => {
                let found = if absolute {
                    self.file(import)
                } else {
                    self.in_modules(near, import)
                };
                found
                    .or_else(|| self.in_libs(import))
                    .ok_or(ResolveError::NotFound)
            }
        };
        self.seen.insert(key, found.clone());
        found
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::string::ToString;

    fn text(path: &Path) -> Vec<u8> {
        path.to_str().unwrap().as_bytes().to_vec()
    }

    fn temp(name: &str) -> PathBuf {
        let base =
            std::env::temp_dir().join(std::format!("solgraph-{name}-{}", std::process::id()));
        fs::create_dir_all(&base).unwrap();
        fs::canonicalize(base).unwrap()
    }

    fn touch(path: PathBuf) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, "").unwrap();
    }

    #[test]
    fn text_helpers_match_std_path() {
        for path in [
            "", "/", "a", "/a", "a/", "/a/", "a/b", "/a/b", "//a//b//", "a/.", "a/./", "a/./b",
            "./a", ".", "/.", "a/..", "/a/../b",
        ] {
            let got = parent(path.as_bytes()).map(|p| std::str::from_utf8(p).unwrap().to_string());
            let want = Path::new(path)
                .parent()
                .map(|p| p.to_str().unwrap().to_string());
            assert_eq!(
                got.as_deref().map(Path::new),
                want.as_deref().map(Path::new),
                "{path:?}"
            );
            assert_eq!(
                join(path.as_bytes(), b"x"),
                text(&Path::new(path).join("x")),
                "{path:?}"
            );
        }
        assert_eq!(normalize(b"/a//b/./../../../c/"), b"/c");
        assert_eq!(normalize(b"../a/../../b"), b"b");
        assert!(
            is_within(b"/a/b", b"/a")
                && is_within(b"/a", b"/a")
                && is_within(b"/a", b"/")
                && !is_within(b"/ab", b"/a")
        );
    }

    #[test]
    fn canonical_matches_std_canonicalize() {
        let root = temp("canonical");
        touch(root.join("real/deep/a.sol"));
        let links = [
            ("real", "dir-link"),
            ("dir-link/deep/a.sol", "file-link"),
            ("loop-b", "loop-a"),
            ("loop-a", "loop-b"),
            ("gone", "broken"),
        ];
        for (target, name) in links {
            let _ = std::os::unix::fs::symlink(target, root.join(name));
        }
        let _ = std::os::unix::fs::symlink(root.join("real/deep"), root.join("real/absolute"));
        for path in [
            "real/deep/a.sol",
            "dir-link/deep/a.sol",
            "file-link",
            "real/absolute/a.sol",
            "real/absolute/../deep/a.sol",
            "loop-a",
            "broken",
            "broken/x",
            "real/deep/a.sol/",
            "real/deep/a.sol/x",
            "real/deep/a.sol/..",
            "real/deep/",
            "dir-link",
            "dir-link/.",
            "gone",
            ".",
            "",
        ] {
            let path = root.join(path);
            let mut resolver = Resolver::new(Config {
                remappings: Vec::new(),
                libs: Vec::new(),
            });
            for _ in 0..2 {
                let got = resolver.canonical(&text(&path));
                match fs::canonicalize(&path) {
                    Ok(want) => assert_eq!(got, Ok((text(&want), want.is_file())), "{path:?}"),
                    Err(e) => assert_eq!(got.err(), e.raw_os_error(), "{path:?}"),
                }
            }
        }
    }

    #[test]
    fn precedence_and_confinement() {
        let root = temp("precedence");
        for file in [
            "node_modules/pkg/A.sol",
            "src/node_modules/near/A.sol",
            "lib/direct/A.sol",
            "lib/node_modules/inlib/A.sol",
            "one/A.sol",
            "two/A.sol",
            "outside/A.sol",
        ] {
            touch(root.join(file));
        }
        let _ = std::os::unix::fs::symlink("../outside", root.join("one/escape"));
        let at = |p: &str| text(&root.join(p));
        let mut resolver = Resolver::new(Config {
            remappings: [
                ("m/", "one"),
                ("m/sub/", "two/"),
                ("m/sub/", "outside"),
                ("./", "outside"),
                ("new/", "missing"),
            ]
            .map(|(k, v)| (k.as_bytes().to_vec(), at(v)))
            .to_vec(),
            libs: [at("lib")].to_vec(),
        });
        let dir = at("src/deep/er");
        let mut resolve = |import: &str| resolver.resolve(&dir, &dir, import.as_bytes());
        assert_eq!(resolve("./A.sol"), Ok(at("src/deep/er/A.sol")));
        assert_eq!(resolve("../../x/./A.sol"), Ok(at("src/x/A.sol")));
        assert_eq!(resolve("m/A.sol"), Ok(at("one/A.sol")));
        assert_eq!(resolve("m/sub/A.sol"), Ok(at("two/A.sol")));
        assert_eq!(resolve("m/a/../A.sol"), Ok(at("one/A.sol")));
        assert_eq!(resolve("m/../A.sol"), Err(ResolveError::LeavesTarget));
        assert_eq!(resolve("m/escape/A.sol"), Err(ResolveError::LeavesTarget));
        assert_eq!(
            resolve("m/escape/missing.sol"),
            Err(ResolveError::LeavesTarget)
        );
        assert_eq!(resolve("m/missing/B.sol"), Ok(at("one/missing/B.sol")));
        assert_eq!(resolve("new/B.sol"), Ok(at("missing/B.sol")));
        assert_eq!(resolve("pkg/A.sol"), Ok(at("node_modules/pkg/A.sol")));
        assert_eq!(resolve("near/A.sol"), Ok(at("src/node_modules/near/A.sol")));
        assert_eq!(resolve("direct/A.sol"), Ok(at("lib/direct/A.sol")));
        assert_eq!(
            resolve("inlib/A.sol"),
            Ok(at("lib/node_modules/inlib/A.sol"))
        );
        assert_eq!(resolve("pkg/B.sol"), Err(ResolveError::NotFound));
        assert_eq!(resolve("pkg"), Err(ResolveError::NotFound));
        assert_eq!(resolve("a\0b"), Err(ResolveError::Nul));
        let absolute = root.join("two/A.sol").to_str().unwrap().to_string();
        assert_eq!(resolve(&absolute), Ok(at("two/A.sol")));
    }
}
