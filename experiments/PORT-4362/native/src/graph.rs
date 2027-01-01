//! Resolves an entry file and everything it imports.
//!
//! The walk is breadth-first and level-synchronous: all files of one level are read and scanned
//! (on several threads when the host lends some), then their imports are resolved in source
//! order on one thread. The result never depends on timing.
#![forbid(unsafe_code)]

use crate::scan::{position, rewrite, scan, Import, Problem};
use alloc::borrow::{Cow, ToOwned};
use alloc::collections::BTreeMap;
use alloc::format;
use alloc::string::String;
use alloc::vec::Vec;

/// A Linux error number.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Errno(pub i32);

impl Errno {
    pub const ENOENT: Errno = Errno(2);
    pub const EACCES: Errno = Errno(13);
    pub const ENOTDIR: Errno = Errno(20);
    pub const EISDIR: Errno = Errno(21);
    pub const EINVAL: Errno = Errno(22);
    pub const ELOOP: Errno = Errno(40);
    pub const EILSEQ: Errno = Errno(84);

    fn text(self) -> Cow<'static, str> {
        Cow::Borrowed(match self {
            Errno::ENOENT => "file not found",
            Errno::EACCES => "permission denied",
            Errno::ENOTDIR => "a parent of this path is not a directory",
            Errno::EISDIR => "not a regular file",
            Errno::ELOOP => "too many symbolic links",
            Errno::EILSEQ => "not valid UTF-8",
            Errno(number) => return Cow::Owned(format!("system error {number}")),
        })
    }
}

/// The only file system operations the resolver needs.
pub trait Fs: Sync {
    /// Reads a regular file. `follow: false` fails with `ELOOP` when the last component is a link.
    fn read(&self, path: &str, follow: bool) -> Result<Vec<u8>, Errno>;
    /// Reads a link. Fails with `EINVAL` when the path exists and is not a link.
    fn readlink(&self, path: &str) -> Result<String, Errno>;
    fn cwd(&self) -> Result<String, Errno>;
}

/// Runs `job` on every item. An implementation may use several threads.
pub trait Pool {
    fn each<T: Send, F: Fn(&mut T) + Sync>(&self, items: &mut [T], job: F);
}

pub struct Serial;
impl Pool for Serial {
    fn each<T: Send, F: Fn(&mut T) + Sync>(&self, items: &mut [T], job: F) {
        items.iter_mut().for_each(job)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Failure {
    pub message: String,
    /// The file that has the problem, or that has the import that has the problem.
    pub file: String,
    pub line: usize,
    pub column: usize,
}

#[derive(Debug)]
pub struct Module {
    pub id: String,
    pub raw: Vec<u8>,
    /// `None` when the module has no imports. Its code is then `raw`.
    pub code: Option<Vec<u8>>,
    pub imports: Vec<Import>,
    /// For each import, the index of the imported module.
    pub targets: Vec<usize>,
    from: Option<(usize, usize)>,
    state: State,
}

#[derive(Debug, PartialEq)]
enum State {
    Named,
    Loaded,
    Scanned,
    Unreadable(Errno),
    Broken(Problem, usize),
}

#[derive(Clone, Default)]
pub struct Config {
    /// Longest prefix first. The first of two equal prefixes wins.
    pub remappings: Vec<(String, String)>,
    pub libs: Vec<String>,
}

impl Config {
    pub fn new(mut remappings: Vec<(String, String)>, libs: Vec<String>) -> Self {
        remappings.sort_by_key(|(prefix, _)| core::cmp::Reverse(prefix.len()));
        Config { remappings, libs }
    }
}

/// Removes `.`, `..`, and empty components from an absolute path. Does not touch the disk.
pub fn normalize(base: &str, path: &str) -> String {
    let mut out = String::with_capacity(base.len() + path.len() + 1);
    let absolute = path.starts_with('/');
    for part in (if absolute { "" } else { base }).split('/').chain(path.split('/')) {
        match part {
            "" | "." => {}
            ".." => out.truncate(out.rfind('/').unwrap_or(0)),
            _ => {
                out.push('/');
                out.push_str(part);
            }
        }
    }
    if out.is_empty() {
        out.push('/');
    }
    out
}

/// Splits off the last component. The directory of `/a` is the empty string.
fn split(path: &str) -> (&str, &str) {
    path.rsplit_once('/').unwrap_or(("", path))
}

fn is_within(root: &str, path: &str) -> bool {
    let rest = path.strip_prefix(root.trim_end_matches('/'));
    rest.is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
}

/// Remembers what the disk said, so each directory is examined once per call.
struct Links<'a, F: Fs> {
    fs: &'a F,
    seen: BTreeMap<String, Result<Option<String>, Errno>>,
    dirs: BTreeMap<String, Result<String, Errno>>,
}

impl<F: Fs> Links<'_, F> {
    fn link(&mut self, path: &str) -> Result<Option<String>, Errno> {
        if let Some(known) = self.seen.get(path) {
            return known.clone();
        }
        let answer = match self.fs.readlink(path) {
            Ok(target) => Ok(Some(target)),
            Err(Errno::EINVAL) => Ok(None),
            Err(err) => Err(err),
        };
        self.seen.insert(path.to_owned(), answer.clone());
        answer
    }

    /// `realpath(3)`: resolves every link in an absolute path.
    fn real(&mut self, path: &str) -> Result<String, Errno> {
        let mut out = String::with_capacity(path.len());
        let mut todo: Vec<String> = Vec::new();
        todo.push(path.to_owned());
        let mut followed = 0;
        while let Some(text) = todo.pop() {
            let (part, rest) = match text.split_once('/') {
                Some((part, rest)) => (part, Some(rest)),
                None => (text.as_str(), None),
            };
            if let Some(rest) = rest {
                todo.push(rest.to_owned());
            }
            match part {
                "" | "." => continue,
                ".." => out.truncate(out.rfind('/').unwrap_or(0)),
                _ => {
                    let parent = out.len();
                    out.push('/');
                    out.push_str(part);
                    if let Some(target) = self.link(&out)? {
                        followed += 1;
                        if followed > 40 {
                            return Err(Errno::ELOOP);
                        }
                        out.truncate(if target.starts_with('/') { 0 } else { parent });
                        todo.push(target);
                    }
                }
            }
        }
        if out.is_empty() {
            out.push('/');
        }
        Ok(out)
    }

    /// `real` for a directory, answered from memory after the first time.
    fn real_dir(&mut self, dir: &str) -> Result<String, Errno> {
        if let Some(known) = self.dirs.get(dir) {
            return known.clone();
        }
        let answer = self.real(dir);
        self.dirs.insert(dir.to_owned(), answer.clone());
        answer
    }
}

enum Refusal {
    Escapes,
    NotFound,
    Disk(Errno),
}

struct Walk<'a, F: Fs> {
    fs: &'a F,
    cfg: &'a Config,
    cwd: String,
    links: Links<'a, F>,
    index: BTreeMap<String, usize>,
    modules: Vec<Module>,
}

impl<F: Fs> Walk<'_, F> {
    fn intern(&mut self, id: String, raw: Option<Vec<u8>>, from: Option<(usize, usize)>) -> usize {
        if let Some(&known) = self.index.get(&id) {
            return known;
        }
        let at = self.modules.len();
        self.index.insert(id.clone(), at);
        let state = if raw.is_some() { State::Loaded } else { State::Named };
        let raw = raw.unwrap_or_default();
        self.modules.push(Module { id, raw, code: None, imports: Vec::new(), targets: Vec::new(), from, state });
        at
    }

    /// Finds `path` on disk. Returns the module under its real path, or `None` when `path` is not a file.
    fn probe(&mut self, path: &str, from: (usize, usize)) -> Result<Option<usize>, Errno> {
        let absent = |err| matches!(err, Errno::ENOENT | Errno::ENOTDIR | Errno::EISDIR);
        let (dir, leaf) = split(path);
        let mut real = if matches!(leaf, "" | "." | "..") {
            match self.links.real(path) {
                Ok(real) => real,
                Err(err) if absent(err) => return Ok(None),
                Err(err) => return Err(err),
            }
        } else {
            match self.links.real_dir(dir) {
                Ok(dir) => format!("{}/{leaf}", dir.trim_end_matches('/')),
                Err(err) if absent(err) => return Ok(None),
                Err(err) => return Err(err),
            }
        };
        for _ in 0..2 {
            if let Some(&known) = self.index.get(&real) {
                return Ok(Some(known));
            }
            match self.fs.read(&real, false) {
                Ok(raw) => return Ok(Some(self.intern(real, Some(raw), Some(from)))),
                Err(Errno::ELOOP) => match self.links.real(&real) {
                    Ok(target) => real = target,
                    Err(err) if absent(err) => return Ok(None),
                    Err(err) => return Err(err),
                },
                Err(err) if absent(err) => return Ok(None),
                Err(err) => return Err(err),
            }
        }
        Err(Errno::ELOOP)
    }

    fn node_modules(&mut self, dir: &str, import: &str, from: (usize, usize)) -> Result<Option<usize>, Errno> {
        let mut dir = dir.trim_end_matches('/');
        loop {
            let packages = format!("{dir}/node_modules");
            if self.links.real_dir(&packages).is_ok() {
                if let Some(found) = self.probe(&format!("{packages}/{import}"), from)? {
                    return Ok(Some(found));
                }
            }
            if dir.is_empty() {
                return Ok(None);
            }
            dir = split(dir).0;
        }
    }

    /// The remapped file may be a link, but it has to stay inside the real remapping target.
    fn confined(&mut self, root: &str, path: &str) -> Result<(), Refusal> {
        let real_root = match self.links.real_dir(root) {
            Ok(real) => real,
            Err(Errno::ENOENT) => return Ok(()),
            Err(err) => return Err(Refusal::Disk(err)),
        };
        let mut path = path;
        while path.len() > root.len() {
            // A link that points nowhere is refused: only a truly absent name may be skipped.
            match self.links.link(path) {
                Err(Errno::ENOENT) => path = split(path).0,
                _ => {
                    return match self.links.real(path) {
                        Ok(real) if is_within(&real_root, &real) => Ok(()),
                        Ok(_) => Err(Refusal::Escapes),
                        Err(err) => Err(Refusal::Disk(err)),
                    }
                }
            }
        }
        Ok(())
    }

    fn resolve(&mut self, importer: &str, import: &str, from: (usize, usize)) -> Result<usize, Refusal> {
        if import.contains('\0') {
            return Err(Refusal::Disk(Errno::EINVAL));
        }
        if matches!(import.split('/').next(), Some("." | "..")) {
            return Ok(self.intern(normalize(importer, import), None, Some(from)));
        }

        let cfg = self.cfg;
        let mapping = cfg.remappings.iter().find_map(|(prefix, to)| import.strip_prefix(prefix.as_str()).map(|rest| (rest, to)));
        if let Some((rest, target)) = mapping {
            let rest = rest.trim_start_matches(['/', '\\']);
            let mut depth = 0_usize;
            for part in rest.split('/') {
                match part {
                    "" | "." => {}
                    ".." => depth = depth.checked_sub(1).ok_or(Refusal::Escapes)?,
                    _ => depth += 1,
                }
            }
            let root = normalize(&self.cwd, target);
            let path = normalize(&root, rest);
            if !self.index.contains_key(&path) {
                self.confined(&root, &path)?;
            }
            return Ok(self.intern(path, None, Some(from)));
        }

        let disk = Refusal::Disk;
        if import.starts_with('/') {
            return self.probe(import, from).map_err(disk)?.ok_or(Refusal::NotFound);
        }
        if let Some(found) = self.node_modules(importer, import, from).map_err(disk)? {
            return Ok(found);
        }
        for lib in &cfg.libs {
            let lib = if lib.starts_with('/') { lib.clone() } else { format!("{}/{lib}", self.cwd.trim_end_matches('/')) };
            let direct = format!("{}/{import}", lib.trim_end_matches('/'));
            if let Some(found) = self.probe(&direct, from).map_err(disk)? {
                return Ok(found);
            }
            if let Some(found) = self.node_modules(&lib, import, from).map_err(disk)? {
                return Ok(found);
            }
        }
        Err(Refusal::NotFound)
    }

    fn failure(&self, module: usize, offset: usize, message: String) -> Failure {
        let Module { id, raw, .. } = &self.modules[module];
        let (line, column) = position(raw, offset);
        Failure { message: format!("{message}\n    at {id}:{line}:{column}"), file: id.clone(), line, column }
    }

    fn check(&self, at: usize) -> Result<(), Failure> {
        let module = &self.modules[at];
        match module.state {
            State::Broken(problem, offset) => Err(self.failure(at, offset, format!("Cannot scan Solidity source: {}", problem.text()))),
            State::Unreadable(errno) => {
                let message = format!("Cannot read {}: {}", module.id, errno.text());
                Err(match module.from {
                    Some((importer, import)) => self.failure(importer, self.modules[importer].imports[import].start, message),
                    None => Failure { message, file: module.id.clone(), line: 0, column: 0 },
                })
            }
            _ => Ok(()),
        }
    }

    fn connect(&mut self, at: usize) -> Result<(), Failure> {
        let imports = core::mem::take(&mut self.modules[at].imports);
        let importer = normalize(&self.cwd, &format!("{}/..", self.modules[at].id));
        let mut targets = Vec::with_capacity(imports.len());
        let mut refused = None;
        for (n, import) in imports.iter().enumerate() {
            match self.resolve(&importer, &import.path, (at, n)) {
                Ok(target) => targets.push(target),
                Err(refusal) => {
                    let path = &import.path;
                    let message = match refusal {
                        Refusal::Escapes => format!("Import {path:?} leaves its remapping target"),
                        Refusal::NotFound => format!("Cannot find import {path:?} in node_modules or in {} lib path(s)", self.cfg.libs.len()),
                        Refusal::Disk(errno) => format!("Cannot resolve import {path:?}: {}", errno.text()),
                    };
                    refused = Some(self.failure(at, import.start, message));
                    break;
                }
            }
        }
        self.modules[at].imports = imports;
        self.modules[at].targets = targets;
        refused.map_or(Ok(()), Err)
    }
}

fn load<F: Fs>(fs: &F, module: &mut Module) {
    if module.state == State::Named {
        match fs.read(&module.id, true) {
            Ok(raw) => module.raw = raw,
            Err(errno) => {
                module.state = State::Unreadable(errno);
                return;
            }
        }
    }
    module.state = if core::str::from_utf8(&module.raw).is_err() {
        State::Unreadable(Errno::EILSEQ)
    } else {
        match scan(&module.raw) {
            Ok(imports) => {
                module.imports = imports;
                State::Scanned
            }
            Err((problem, offset)) => State::Broken(problem, offset),
        }
    };
}

/// Walks the import graph of `entry`. Module 0 is the entry, and the rest follow in breadth-first
/// source order. With `deep: false`, only the entry is scanned and the other modules are names.
pub fn walk<F: Fs, P: Pool>(fs: &F, pool: &P, entry: &str, code: Vec<u8>, cfg: &Config, deep: bool) -> Result<Vec<Module>, Failure> {
    let cwd = if entry.starts_with('/') && cfg.libs.iter().chain(cfg.remappings.iter().map(|(_, to)| to)).all(|p| p.starts_with('/')) {
        String::new()
    } else {
        fs.cwd().map_err(|e| Failure { message: format!("Cannot read the working directory: {}", e.text()), file: entry.to_owned(), line: 0, column: 0 })?
    };
    let links = Links { fs, seen: BTreeMap::new(), dirs: BTreeMap::new() };
    let mut walk = Walk { fs, cfg, cwd, links, index: BTreeMap::new(), modules: Vec::new() };
    walk.intern(entry.to_owned(), Some(code), None);
    let mut level = 0;
    while level < walk.modules.len() {
        let end = walk.modules.len();
        pool.each(&mut walk.modules[level..end], |module| load(fs, module));
        for at in level..end {
            walk.check(at)?;
            walk.connect(at)?;
        }
        if !deep {
            break;
        }
        level = end;
    }
    let mut modules = walk.modules;
    if deep {
        let ids: Vec<String> = modules.iter().map(|m| m.id.clone()).collect();
        pool.each(&mut modules, |module| {
            if !module.imports.is_empty() {
                let edits = module.imports.iter().zip(module.targets.iter().map(|&t| ids[t].as_str()));
                module.code = Some(rewrite(&module.raw, edits));
            }
        });
    }
    Ok(modules)
}
