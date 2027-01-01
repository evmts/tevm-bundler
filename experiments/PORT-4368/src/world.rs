//! Source files, import resolution, and symbol lookup.

use crate::abi::Interface;
use crate::lex::Span;
use crate::syntax::{parse, Contract, Import, Items, Unit};
use std::cell::RefCell;
use std::collections::hash_map::DefaultHasher;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::hash::{Hash, Hasher};
use std::path::{Component, Path, PathBuf};
use std::rc::Rc;
use std::time::SystemTime;

pub type FileId = usize;

/// Interfaces by file and contract name.
pub type Good = RefCell<HashMap<(PathBuf, String), Rc<Interface>>>;

/// A contract: file and index within the file.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct ContractId(pub FileId, pub usize);

/// Where an item is declared: a file, and the enclosing contract if there is one.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Scope {
    pub file: FileId,
    pub contract: Option<usize>,
}

impl Scope {
    pub fn contract_id(self) -> Option<ContractId> {
        self.contract.map(|index| ContractId(self.file, index))
    }
}

impl From<ContractId> for Scope {
    fn from(id: ContractId) -> Self {
        Scope { file: id.0, contract: Some(id.1) }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Symbol {
    Contract(ContractId),
    Struct(Scope, usize),
    Enum(Scope, usize),
    Alias(Scope, usize),
    Error(Scope, usize),
    Event(Scope, usize),
    Constant(Scope, usize),
    /// At least one function of this name exists in the scope.
    Function(Scope),
    Module(FileId),
}

type Stamp = Option<(SystemTime, u64)>;

struct File {
    path: PathBuf,
    /// Disk state at the last read. A host-supplied buffer keeps the disk stamp it was
    /// opened over, so a later save is still noticed.
    stamp: Stamp,
    hash: u64,
    unit: Rc<Unit>,
    imports: Vec<Option<FileId>>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Config {
    /// Longest prefix first.
    pub remappings: Vec<(String, String)>,
    pub libs: Vec<PathBuf>,
    pub base: PathBuf,
}

#[derive(Default)]
pub struct World {
    /// Last interface of each contract that had no problems. Outlives the project.
    pub good: Rc<Good>,
    files: Vec<File>,
    by_path: HashMap<PathBuf, FileId>,
    pub config: Config,
    /// Import targets that do not exist, so that creating one can be noticed.
    pub missing: Vec<PathBuf>,
    linearized: RefCell<HashMap<ContractId, Rc<Vec<ContractId>>>>,
    globals: RefCell<HashMap<(FileId, String), Option<Symbol>>>,
    pub interfaces: RefCell<HashMap<ContractId, Rc<Interface>>>,
}

fn stamp(path: &Path) -> Stamp {
    let meta = fs::metadata(path).ok()?;
    Some((meta.modified().ok()?, meta.len()))
}

fn hash_text(text: &str) -> u64 {
    let mut hasher = DefaultHasher::new();
    text.hash(&mut hasher);
    hasher.finish()
}

/// Removes `.` and `..` without touching the file system.
pub fn normalize(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for part in path.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other),
        }
    }
    out
}

impl World {
    pub fn new(config: Config) -> Self {
        World { config, ..World::default() }
    }

    pub fn path(&self, file: FileId) -> &Path {
        &self.files[file].path
    }

    pub fn unit(&self, file: FileId) -> &Unit {
        &self.files[file].unit
    }

    pub fn contract(&self, id: ContractId) -> &Contract {
        &self.files[id.0].unit.contracts[id.1]
    }

    pub fn items(&self, scope: Scope) -> &Items {
        match scope.contract_id() {
            Some(id) => &self.contract(id).items,
            None => &self.files[scope.file].unit.items,
        }
    }

    /// True if something `id` depends on is unfinished, so that parts of it may be missing.
    pub fn unfinished(&self, id: ContractId) -> bool {
        self.closure(id.0).into_iter().any(|file| {
            !self.files[file].unit.problems.is_empty() || self.files[file].imports.iter().any(Option::is_none)
        }) || self.linearize(id).iter().any(|id| self.bases(*id).any(|(_, _, base)| base.is_none()))
    }

    /// Files that `entry` imports, directly or not, including itself.
    pub fn closure(&self, entry: FileId) -> Vec<FileId> {
        let mut seen = HashSet::from([entry]);
        let mut order = vec![entry];
        let mut next = 0;
        while let Some(file) = order.get(next).copied() {
            next += 1;
            for import in self.files[file].imports.iter().flatten() {
                if seen.insert(*import) {
                    order.push(*import);
                }
            }
        }
        order
    }

    /// Order-independent fingerprint of every loaded file.
    pub fn fingerprint(&self) -> u64 {
        let mut all: Vec<_> = self.files.iter().map(|f| (&f.path, f.hash)).collect();
        all.sort_unstable();
        let mut hasher = DefaultHasher::new();
        all.hash(&mut hasher);
        self.missing.hash(&mut hasher);
        hasher.finish()
    }

    pub fn loaded(&self) -> impl Iterator<Item = &Path> {
        self.files.iter().map(|f| f.path.as_path())
    }

    /// Loads `path` with everything it imports. `text` is the host's live buffer; without it
    /// the file is read from disk.
    pub fn load(&mut self, path: &Path, text: Option<&str>) -> Option<FileId> {
        let mut fresh = HashSet::new();
        let entry = self.refresh(path, text, &mut fresh)?;
        let mut pending = vec![entry];
        let mut visited = HashSet::from([entry]);
        while let Some(file) = pending.pop() {
            if fresh.contains(&file) || self.files[file].imports.iter().any(Option::is_none) {
                self.link(file, &mut fresh);
            }
            for import in self.files[file].imports.clone().into_iter().flatten() {
                if visited.insert(import) {
                    let path = self.files[import].path.clone();
                    self.refresh(&path, None, &mut fresh);
                    pending.push(import);
                }
            }
        }
        Some(entry)
    }

    /// Re-reads one file if it changed, and records it in `fresh` when it was re-parsed.
    fn refresh(&mut self, path: &Path, text: Option<&str>, fresh: &mut HashSet<FileId>) -> Option<FileId> {
        let known = self.by_path.get(path).copied();
        let now = stamp(path);
        if let (Some(id), None) = (known, text) {
            if self.files[id].stamp == now || now.is_none() {
                return Some(id);
            }
        }
        let read;
        let source = match text {
            Some(text) => text,
            None => {
                read = String::from_utf8_lossy(&fs::read(path).ok()?).into_owned();
                &read
            }
        };
        let hash = hash_text(source);
        if let Some(id) = known {
            self.files[id].stamp = now;
            if self.files[id].hash == hash {
                return Some(id);
            }
        }
        let mut unit = parse(source);
        if let Some(id) = known {
            unit.carry_over(&self.files[id].unit);
        }
        self.forget();
        let file = File { path: path.to_owned(), stamp: now, hash, unit: Rc::new(unit), imports: Vec::new() };
        let id = match known {
            Some(id) => {
                self.files[id] = file;
                id
            }
            None => {
                self.files.push(file);
                self.by_path.insert(path.to_owned(), self.files.len() - 1);
                self.files.len() - 1
            }
        };
        fresh.insert(id);
        Some(id)
    }

    fn link(&mut self, file: FileId, fresh: &mut HashSet<FileId>) {
        let unit = Rc::clone(&self.files[file].unit);
        let from = self.files[file].path.clone();
        let mut imports = Vec::with_capacity(unit.imports.len());
        for import in &unit.imports {
            let target = self.resolve(&from, &import.path);
            let id = target.as_deref().and_then(|path| match self.by_path.get(path) {
                Some(id) => Some(*id),
                None => self.refresh(path, None, fresh),
            });
            if id.is_none() {
                if let Some(target) = target {
                    if !self.missing.contains(&target) {
                        self.missing.push(target);
                    }
                }
            }
            imports.push(id);
        }
        if self.files[file].imports != imports {
            self.forget();
        }
        self.files[file].imports = imports;
    }

    /// Drops everything derived from file contents.
    fn forget(&self) {
        self.linearized.borrow_mut().clear();
        self.globals.borrow_mut().clear();
        self.interfaces.borrow_mut().clear();
    }

    /// Follows the order of `@tevm/resolutions`: longest remapping, relative path, then Node
    /// resolution and `libs`. A remapped path may not leave its target.
    fn resolve(&self, from: &Path, import: &str) -> Option<PathBuf> {
        for (prefix, target) in &self.config.remappings {
            if let Some(rest) = import.strip_prefix(prefix.as_str()) {
                let root = normalize(&self.config.base.join(target));
                let resolved = normalize(&self.config.base.join(format!("{target}{rest}")));
                let directory = target.ends_with('/') || rest.starts_with('/');
                let inside = if directory {
                    resolved.starts_with(&root)
                } else {
                    resolved.to_string_lossy().starts_with(&*root.to_string_lossy())
                };
                return inside.then_some(resolved);
            }
        }
        if import.starts_with('.') || import.starts_with('/') {
            return Some(normalize(&from.parent()?.join(import)));
        }
        let mut directory = from.parent();
        while let Some(current) = directory {
            let candidate = normalize(&current.join("node_modules").join(import));
            if candidate.is_file() {
                return Some(candidate);
            }
            directory = current.parent();
        }
        self.config.libs.iter().map(|lib| normalize(&self.config.base.join(lib).join(import))).find(|p| p.is_file())
    }

    /// Imports of `file` that did not resolve.
    pub fn unresolved(&self, file: FileId) -> impl Iterator<Item = (Span, &str)> {
        let File { unit, imports, .. } = &self.files[file];
        unit.imports.iter().zip(imports).filter(|(_, id)| id.is_none()).map(|(i, _)| (i.span, i.path.as_str()))
    }

    fn own_symbol(&self, scope: Scope, name: &str) -> Option<Symbol> {
        let items = self.items(scope);
        if scope.contract.is_none() {
            if let Some(index) = self.unit(scope.file).contracts.iter().position(|c| c.name.name == name) {
                return Some(Symbol::Contract(ContractId(scope.file, index)));
            }
        }
        let at = |found: Option<usize>, make: fn(Scope, usize) -> Symbol| found.map(|index| make(scope, index));
        at(items.structs.iter().position(|x| x.name.name == name), Symbol::Struct)
            .or_else(|| at(items.enums.iter().position(|x| x.name == name), Symbol::Enum))
            .or_else(|| at(items.aliases.iter().position(|x| x.0.name == name), Symbol::Alias))
            .or_else(|| at(items.errors.iter().position(|x| x.name.name == name), Symbol::Error))
            .or_else(|| at(items.events.iter().position(|x| x.name.name == name), Symbol::Event))
            .or_else(|| at(items.variables.iter().position(|x| x.name.name == name), Symbol::Constant))
            .or_else(|| items.functions.iter().any(|f| f.name.name == name).then_some(Symbol::Function(scope)))
    }

    /// A name at file level: declared here or imported.
    fn global_symbol(&self, file: FileId, name: &str) -> Option<Symbol> {
        let key = (file, name.to_owned());
        if let Some(found) = self.globals.borrow().get(&key) {
            return *found;
        }
        let found = self.search(file, name, &mut HashSet::new());
        self.globals.borrow_mut().insert(key, found);
        found
    }

    /// Follows imports. Files may import each other, so no name is looked up twice in one file.
    fn search(&self, file: FileId, name: &str, visited: &mut HashSet<(FileId, String)>) -> Option<Symbol> {
        if !visited.insert((file, name.to_owned())) {
            return None;
        }
        let File { unit, imports, .. } = &self.files[file];
        self.own_symbol(Scope { file, contract: None }, name).or_else(|| {
            unit.imports.iter().zip(imports).find_map(|(import, target)| match &import.what {
                Import::All => self.search((*target)?, name, visited),
                Import::Module(local) => (local == name).then_some(Symbol::Module((*target)?)),
                Import::Names(names) => {
                    let (exported, _) = names.iter().find(|(_, local)| local == name)?;
                    self.search((*target)?, exported, visited)
                }
            })
        })
    }

    /// Resolves a dotted path as seen from `scope`.
    pub fn lookup(&self, scope: Scope, path: &[String]) -> Option<Symbol> {
        let (first, rest) = path.split_first()?;
        let mut symbol = scope
            .contract_id()
            .and_then(|id| self.member(id, first))
            .or_else(|| self.global_symbol(scope.file, first))?;
        for name in rest {
            symbol = match symbol {
                Symbol::Contract(id) => self.member(id, name)?,
                Symbol::Module(file) => self.global_symbol(file, name)?,
                _ => return None,
            };
        }
        Some(symbol)
    }

    /// A name declared by a contract or by one of its bases.
    fn member(&self, id: ContractId, name: &str) -> Option<Symbol> {
        self.linearize(id).iter().find_map(|base| self.own_symbol(Scope::from(*base), name))
    }

    pub fn bases(&self, id: ContractId) -> impl Iterator<Item = (Span, &str, Option<ContractId>)> {
        self.contract(id).bases.iter().map(move |(path, span)| {
            // Contracts do not nest, so only modules can qualify a base. Looking inside a contract
            // would need its bases, and those may be the ones being resolved.
            let symbol = path.split_first().and_then(|(first, rest)| {
                rest.iter().try_fold(self.global_symbol(id.0, first)?, |symbol, name| match symbol {
                    Symbol::Module(file) => self.global_symbol(file, name),
                    _ => None,
                })
            });
            let base = match symbol {
                Some(Symbol::Contract(base)) if base != id => Some(base),
                _ => None,
            };
            (*span, path.last().map_or("", String::as_str), base)
        })
    }

    /// C3 linearization, most derived first. Falls back to depth-first order when the
    /// hierarchy is cyclic or inconsistent, which only a half-finished edit produces.
    pub fn linearize(&self, id: ContractId) -> Rc<Vec<ContractId>> {
        self.linearize_within(id, &mut Vec::new())
    }

    fn linearize_within(&self, id: ContractId, active: &mut Vec<ContractId>) -> Rc<Vec<ContractId>> {
        if let Some(done) = self.linearized.borrow().get(&id) {
            return Rc::clone(done);
        }
        if active.contains(&id) {
            return Rc::new(vec![id]);
        }
        active.push(id);
        let mut direct: Vec<ContractId> = self.bases(id).filter_map(|(_, _, base)| base).collect();
        direct.reverse();
        let mut lists: Vec<Vec<ContractId>> =
            direct.iter().map(|base| self.linearize_within(*base, active).to_vec()).collect();
        lists.push(direct);
        let mut merged = vec![id];
        loop {
            lists.retain(|list| !list.is_empty());
            let Some(first) = lists.first().and_then(|list| list.first()).copied() else { break };
            let next = lists
                .iter()
                .map(|list| list[0])
                .find(|head| lists.iter().all(|list| !list[1..].contains(head)))
                .unwrap_or(first);
            if !merged.contains(&next) {
                merged.push(next);
            }
            lists.iter_mut().for_each(|list| list.retain(|c| *c != next));
        }
        active.pop();
        let merged = Rc::new(merged);
        if active.is_empty() {
            self.linearized.borrow_mut().insert(id, Rc::clone(&merged));
        }
        merged
    }
}

/// Reads the `prefix=target` lines of a `remappings.txt`.
pub fn parse_remappings(text: &str, into: &mut BTreeMap<String, String>) {
    for line in text.lines() {
        if let Some((prefix, target)) = line.split_once('=') {
            into.insert(prefix.trim().to_owned(), target.trim().to_owned());
        }
    }
}

impl Config {
    pub fn new(base: PathBuf, remappings: BTreeMap<String, String>, libs: Vec<PathBuf>) -> Self {
        let mut remappings: Vec<_> = remappings.into_iter().collect();
        remappings.sort_by_key(|(prefix, _)| std::cmp::Reverse(prefix.len()));
        Config { remappings, libs, base }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::abi::Resolver;

    /// Interfaces of every contract in the last file. All files are live buffers.
    fn interfaces(files: &[(&str, &str)]) -> Vec<Rc<Interface>> {
        let mut world = World::default();
        let mut last = None;
        for (name, text) in files.iter().chain(files) {
            last = world.load(&Path::new("/none").join(name), Some(text));
        }
        let file = last.expect("a file");
        (0..world.unit(file).contracts.len())
            .map(|i| Resolver { world: &world }.interface(ContractId(file, i)))
            .collect()
    }

    #[test]
    fn cyclic_names_end_the_search() {
        for files in [
            &[("A.sol", "import {X} from './A.sol'; contract A is X { function f(X x) external {} }")][..],
            &[("B.sol", "import {X} from './A.sol';"), ("A.sol", "import {X} from './B.sol'; contract A is X {}")],
            &[("B.sol", "import './A.sol';"), ("A.sol", "import './B.sol'; contract A is X {}")],
            &[("A.sol", "import * as M from './A.sol'; contract A is M.M.A {}")],
            &[("A.sol", "contract A is A.X {}")],
            &[("A.sol", "contract A is B.X {} contract B is A.X {}")],
            &[("A.sol", "contract A is B {} contract B is A {}")],
        ] {
            assert!(!interfaces(files).is_empty(), "{files:?}");
        }
    }

    #[test]
    fn names_resolve_through_files_that_import_each_other() {
        let found = interfaces(&[
            ("B.sol", "import {A} from './A.sol'; contract Base { function f(A a) external {} }"),
            ("A.sol", "import {Base as Root} from './B.sol'; contract A is Root {}"),
        ]);
        assert_eq!(found[0].entries.len(), 1);
        assert!(found[0].problems.is_empty());
    }
}
