//! Resolves import graphs from directory listings.
//!
//! An import resolves only if every component matches a name some listing contains. One rule therefore gives one id per
//! file, finds spellings that only work on a case-insensitive disk, and closes the Win32 aliases (`A.sol.`,
//! `A.sol::$DATA`, `LONGNA~1.SOL`) that open a file under a second name.

use crate::{
    paths::{file_name, fold, is_win32_alias, is_within, join, normalize, parent, Flavor},
    scan::{rewrite, scan_imports, Literal},
    store::{Record, Store},
    vfs::{Entry, Kind, Stamp, Vfs},
};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    fmt, io,
    path::PathBuf,
    sync::{
        atomic::{AtomicUsize, Ordering::Relaxed},
        Arc, OnceLock,
    },
};

/// A file changed this close to the run that read it can change again without a new time stamp. FAT stores 2 s steps.
const RACY_WINDOW: u64 = 2_000_000_000;
/// Directories with fewer entries are always listed.
const SPARSE_MIN: u32 = 1024;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Freshness {
    /// A file is unchanged if its directory lists the same size and times. Opens no unchanged file.
    #[default]
    Listing,
    /// Reads every file. The same guarantee as the current packages, at the same number of opens.
    Content,
}

#[derive(Clone, Debug, Default)]
pub struct Config {
    /// Relative remapping targets, libraries and entries resolve against this directory.
    pub root: String,
    /// The longest matching prefix wins, then the first.
    pub remappings: Vec<(String, String)>,
    pub libs: Vec<String>,
    pub store: Option<PathBuf>,
    pub freshness: Freshness,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Reason {
    /// `similar` is a name on disk that differs only in case.
    NotFound {
        similar: Option<String>,
    },
    LeavesRemapping {
        target: String,
    },
    Unreadable(String),
    /// The import resolves here but not on a case-sensitive disk.
    Spelling {
        portable: String,
    },
    /// The import uses `\` as a separator, which solc does not normalize.
    Backslash {
        portable: String,
    },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Problem {
    pub importer: String,
    /// 1-based, or 0 when the problem is not at an import.
    pub line: u32,
    pub spec: String,
    pub reason: Reason,
}

impl fmt::Display for Problem {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        let Problem {
            importer,
            line,
            spec,
            ..
        } = self;
        write!(f, "{importer}:{line}: import \"{spec}\" ")?;
        match &self.reason {
            Reason::NotFound { similar: None } => write!(f, "was not found"),
            Reason::NotFound {
                similar: Some(name),
            } => {
                write!(f, "was not found; the name on disk is \"{name}\"")
            }
            Reason::LeavesRemapping { target } => write!(f, "leaves its remapping target {target}"),
            Reason::Unreadable(cause) => write!(f, "cannot be read: {cause}"),
            Reason::Spelling { portable } => {
                write!(f, "fails on a case-sensitive disk; write \"{portable}\"")
            }
            Reason::Backslash { portable } => {
                write!(f, "uses a Windows-only separator; write \"{portable}\"")
            }
        }
    }
}

#[derive(Debug)]
pub struct Module {
    pub id: String,
    pub source: Arc<str>,
    pub literals: Arc<[Literal]>,
    /// The id behind each literal, or `None` if it did not resolve.
    pub targets: Vec<Option<String>>,
    problems: Vec<Problem>,
}

impl Module {
    /// The source with every import path replaced by the id it resolved to.
    pub fn code(&self) -> String {
        rewrite(&self.source, &self.literals, |i| {
            let target = self.targets.get(i).and_then(Option::as_deref);
            target.unwrap_or_else(|| self.literals.get(i).map_or("", |l| &l.path))
        })
    }
}

/// Everything reachable from one entry. Errors do not hide the modules that did resolve.
#[derive(Debug, Default)]
pub struct Graph {
    pub entry: String,
    pub modules: BTreeMap<String, Arc<Module>>,
    pub errors: Vec<Problem>,
    pub warnings: Vec<Problem>,
}

struct Listing {
    /// Keyed by folded name. More than one entry means the directory is case-sensitive.
    names: HashMap<String, Vec<Entry>>,
}

impl Listing {
    fn new(entries: Vec<Entry>) -> Self {
        let mut names: HashMap<String, Vec<Entry>> = HashMap::with_capacity(entries.len());
        for entry in entries {
            names.entry(fold(&entry.name)).or_default().push(entry);
        }
        Listing { names }
    }
    fn alike(&self, name: &str) -> &[Entry] {
        self.names.get(&fold(name)).map_or(&[], Vec::as_slice)
    }
    fn exact(&self, name: &str) -> Option<&Entry> {
        self.alike(name).iter().find(|entry| entry.name == name)
    }
}

#[derive(Clone)]
enum Directory {
    Listed(Arc<Listing>),
    /// Not a directory, or absent.
    Missing,
    /// Exists but may not be listed.
    Opaque,
}

#[derive(Clone, Debug)]
struct Located {
    path: String,
    /// The stamp from the directory listing, if it carried one.
    stamp: Option<Stamp>,
}

enum Node {
    Dir(String),
    File(Located),
}

/// One component looked up in one directory. `Err` holds a name that differs only in case.
type Step = Result<(Node, String), Option<String>>;

struct Walk {
    file: Located,
    /// The components as spelled on disk.
    names: Vec<String>,
}

pub struct Project<V> {
    pub fs: V,
    config: Config,
    root: String,
    store: Store,
    // One consistent view of the disk. `refresh` drops it.
    taken_at: u64,
    dirs: HashMap<String, Directory>,
    reals: HashMap<String, Option<String>>,
    /// Stamps of files that were probed instead of listed.
    probed: HashMap<String, Stamp>,
    packages: HashMap<String, u64>,
    modules: HashMap<String, Arc<Module>>,
}

impl<V: Vfs> Project<V> {
    pub fn open(fs: V, config: Config) -> io::Result<Self> {
        let root = normalize(fs.flavor(), None, &config.root).ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::InvalidInput,
                "the project root must be an absolute path",
            )
        })?;
        // Resolves links, short names and drive case once for everything below the root.
        let root = fs.real(&root)?;
        let store = config.store.as_deref().map(Store::load).unwrap_or_default();
        let taken_at = fs.now();
        Ok(Project {
            fs,
            config,
            root,
            store,
            taken_at,
            dirs: HashMap::new(),
            reals: HashMap::new(),
            probed: HashMap::new(),
            packages: HashMap::new(),
            modules: HashMap::new(),
        })
    }

    pub fn root(&self) -> &str {
        &self.root
    }

    /// Looks at the disk again on the next [`Project::graph`]. Graphs returned between refreshes agree with each other.
    pub fn refresh(&mut self) {
        self.taken_at = self.fs.now();
        self.dirs.clear();
        self.reals.clear();
        self.probed.clear();
        self.packages.clear();
        self.modules.clear();
    }

    /// Writes the store if this run learned something. Returns whether it wrote.
    pub fn save(&mut self) -> io::Result<bool> {
        let Some(path) = self.config.store.as_deref().filter(|_| self.store.dirty) else {
            return Ok(false);
        };
        let dirs = &self.dirs;
        self.store
            .files
            .retain(|id, _| match parent(id).and_then(|dir| dirs.get(dir)) {
                Some(Directory::Listed(listing)) => listing.exact(file_name(id)).is_some(),
                _ => true,
            });
        self.store.save(path)?;
        self.store.dirty = false;
        Ok(true)
    }

    /// Resolves everything `entry` imports. `code` replaces the entry's text on disk, for unsaved editor buffers.
    pub fn graph(&mut self, entry: &str, code: Option<&str>) -> Graph {
        let Some(entry) = self.locate_entry(entry, code.is_some()) else {
            return Graph {
                entry: entry.to_owned(),
                errors: vec![Problem {
                    importer: entry.to_owned(),
                    line: 0,
                    spec: String::new(),
                    reason: Reason::NotFound { similar: None },
                }],
                ..Graph::default()
            };
        };
        let id = entry.path.clone();
        let hinted: Vec<String> = self
            .store
            .hints
            .get(&id)
            .into_iter()
            .flatten()
            .cloned()
            .collect();
        self.list_all(&hinted);

        let mut graph = Graph {
            entry: id.clone(),
            ..Graph::default()
        };
        if let Some(code) = code {
            // An unsaved buffer belongs to this graph only.
            let module = self.link(&id, code.into(), scan_imports(code).into());
            graph.modules.insert(id.clone(), Arc::new(module));
        }
        let mut seen = BTreeSet::from([id.clone()]);
        let mut level = vec![entry];
        while !level.is_empty() {
            self.load(&level, &mut graph);
            let mut next = Vec::new();
            for file in level {
                let Some(module) = graph
                    .modules
                    .get(&file.path)
                    .or_else(|| self.modules.get(&file.path))
                    .cloned()
                else {
                    continue;
                };
                for target in module.targets.iter().flatten() {
                    if seen.insert(target.clone()) {
                        next.push(self.located(target));
                    }
                }
                for problem in &module.problems {
                    let is_warning = matches!(
                        problem.reason,
                        Reason::Spelling { .. } | Reason::Backslash { .. }
                    );
                    let list = if is_warning {
                        &mut graph.warnings
                    } else {
                        &mut graph.errors
                    };
                    list.push(problem.clone());
                }
                graph.modules.insert(file.path, module);
            }
            level = next;
        }

        let needed: BTreeSet<String> = seen
            .iter()
            .filter_map(|id| parent(id))
            .map(str::to_owned)
            .collect();
        if self.store.hints.get(&id) != Some(&needed) {
            self.store.hints.insert(id, needed);
            self.store.dirty = true;
        }
        graph
    }

    /// A resolved id with the stamp its listing carried.
    fn located(&self, id: &str) -> Located {
        let stamp = match parent(id).and_then(|dir| self.dirs.get(dir)) {
            Some(Directory::Listed(listing)) => {
                listing.exact(file_name(id)).and_then(|entry| entry.stamp)
            }
            _ => self.probed.get(id).copied(),
        };
        Located {
            path: id.to_owned(),
            stamp,
        }
    }

    fn locate_entry(&mut self, entry: &str, may_be_new: bool) -> Option<Located> {
        let root = self.root.clone();
        let path = normalize(self.fs.flavor(), Some(&root), entry)?;
        if is_within(&root, &path) {
            let rest = path[root.len()..].trim_start_matches('/').to_owned();
            if let Ok(walk) = self.walk(&root, &rest, None) {
                return Some(walk.file);
            }
        }
        // Outside the root as spelled: a link, a short name, another drive case, or another tree.
        let name = file_name(&path).to_owned();
        let dir = self.real(parent(&path)?)?;
        match self.step(&dir, &name, true) {
            Ok((Node::File(file), _)) => Some(file),
            _ => may_be_new.then(|| Located {
                path: join(&dir, &name),
                stamp: None,
            }),
        }
    }

    /// Reads and links every file of `level` that the store cannot supply.
    fn load(&mut self, level: &[Located], graph: &mut Graph) {
        let mut wanted = Vec::new();
        for file in level {
            if graph.modules.contains_key(&file.path) || self.modules.contains_key(&file.path) {
                continue;
            }
            let package = self.package_of(&file.path);
            if self.config.freshness == Freshness::Content || !self.is_unchanged(file, package) {
                wanted.push((file.path.clone(), package));
            }
        }
        let fs = &self.fs;
        let store = &self.store;
        let loaded = parallel(
            &wanted,
            |(path, package)| -> Result<(Record, bool), String> {
                let data = fs.read(path).map_err(|err| err.to_string())?;
                let text = String::from_utf8(data.bytes)
                    .map_err(|_| "the file is not valid UTF-8".to_owned())?;
                let known = store
                    .files
                    .get(path)
                    .filter(|record| *record.source == *text);
                let (source, literals) = match known {
                    Some(record) => (record.source.clone(), record.literals.clone()),
                    None => (text.as_str().into(), scan_imports(&text).into()),
                };
                Ok((
                    Record {
                        stamp: data.stamp,
                        observed: 0,
                        hard_links: data.hard_links,
                        package: *package,
                        source,
                        literals,
                    },
                    known.is_some_and(|known| {
                        known.stamp == data.stamp && known.package == *package && !is_racy(known)
                    }),
                ))
            },
        );
        for ((path, _), result) in wanted.into_iter().zip(loaded) {
            match result {
                Ok((record, already_known)) => {
                    if !already_known {
                        self.store.dirty = true;
                        let observed = self.taken_at;
                        self.store.files.insert(path, Record { observed, ..record });
                    }
                }
                Err(cause) => {
                    self.store.files.remove(&path);
                    graph.errors.push(Problem {
                        importer: path,
                        line: 0,
                        spec: String::new(),
                        reason: Reason::Unreadable(cause),
                    });
                }
            }
        }
        for file in level {
            if graph.modules.contains_key(&file.path) || self.modules.contains_key(&file.path) {
                continue;
            }
            if let Some(record) = self.store.files.get(&file.path) {
                let (source, literals) = (record.source.clone(), record.literals.clone());
                let module = self.link(&file.path, source, literals);
                self.modules.insert(file.path.clone(), Arc::new(module));
            }
        }
    }

    /// Identifies the installed version of the package `id` belongs to, for one open per package.
    ///
    /// A reinstall can leave every stamp in place: npm and pnpm extract with one fixed modification time, a version
    /// comment keeps its length, and NTFS gives a file the creation time of the one deleted under its name in the last
    /// 15 seconds. The package's own `package.json` still names another version.
    fn package_of(&mut self, id: &str) -> u64 {
        const DIR: &str = "/node_modules/";
        let Some(start) = id.rfind(DIR).map(|at| at + DIR.len()) else {
            return 0;
        };
        let parts = if id[start..].starts_with('@') { 2 } else { 1 };
        let Some((end, _)) = id[start..].match_indices('/').nth(parts - 1) else {
            return 0;
        };
        let package = &id[..start + end];
        if let Some(known) = self.packages.get(package) {
            return *known;
        }
        let manifest = self.fs.read(&join(package, "package.json"));
        let version = manifest.map_or(0, |data| {
            let hash = *blake3::hash(&data.bytes).as_bytes();
            hash.iter()
                .take(8)
                .fold(0, |all, byte| all << 8 | u64::from(*byte))
        });
        self.packages.insert(package.to_owned(), version);
        version
    }

    /// Whether the store's copy of `file` is current, judged without reading it.
    fn is_unchanged(&self, file: &Located, package: u64) -> bool {
        let usable = |record: &&Record| record.package == package && !is_racy(record);
        let Some(record) = self.store.files.get(&file.path).filter(usable) else {
            return false;
        };
        // NTFS updates a directory's copy of the size and times only for the name a write went through. A write through
        // another hard link is invisible here, so ask the file itself. Package managers hard-link node_modules to a
        // store whose files are replaced, not edited; opening them all would give up the point of listing.
        let listing_may_lag = record.hard_links > 1 && !file.path.contains("/node_modules/");
        let stamp = match file.stamp.filter(|_| !listing_may_lag) {
            Some(stamp) => Some(stamp),
            None => self.fs.stat(&file.path).ok().map(|(_, stamp)| stamp),
        };
        stamp == Some(record.stamp)
    }

    fn link(&mut self, id: &str, source: Arc<str>, literals: Arc<[Literal]>) -> Module {
        let dir = parent(id).unwrap_or(id).to_owned();
        let mut problems = Vec::new();
        let mut targets = Vec::with_capacity(literals.len());
        for literal in literals.iter() {
            let (target, reason) = match self.resolve(&dir, &literal.path) {
                Ok(walk) => {
                    let portable = respell(&literal.path, &walk.names);
                    let reason = if literal.path.contains('\\') {
                        Some(Reason::Backslash { portable })
                    } else {
                        (portable != literal.path).then_some(Reason::Spelling { portable })
                    };
                    (Some(walk.file.path), reason)
                }
                Err(reason) => (None, Some(reason)),
            };
            targets.push(target);
            problems.extend(reason.map(|reason| {
                Problem {
                    importer: id.to_owned(),
                    line: 1 + source.as_bytes()[..literal.start as usize]
                        .iter()
                        .filter(|b| **b == b'\n')
                        .count() as u32,
                    spec: literal.path.clone(),
                    reason,
                }
            }));
        }
        Module {
            id: id.to_owned(),
            source,
            literals,
            targets,
            problems,
        }
    }

    fn resolve(&mut self, dir: &str, spec: &str) -> Result<Walk, Reason> {
        let spec = &spec.replace('\\', "/");
        if spec.is_empty() || spec.contains('\0') {
            return Err(Reason::NotFound { similar: None });
        }
        if matches!(spec.split('/').next(), Some("." | "..")) {
            let target = join(dir, spec);
            // The importer's own directory is spelled as on disk, so walk only what the import adds to it.
            let mut base = dir;
            while !is_within(base, &target) {
                base = parent(base).unwrap_or(base);
            }
            let rest = target[base.len()..].trim_start_matches('/');
            return self.walk(base, rest, None);
        }
        let remapping = self
            .config
            .remappings
            .iter()
            .filter_map(|(prefix, target)| Some((spec.strip_prefix(prefix.as_str())?, target)))
            .min_by_key(|(rest, _)| rest.len());
        if let Some((rest, target)) = remapping {
            let leaves = || Reason::LeavesRemapping {
                target: target.clone(),
            };
            let rest = confined(rest.trim_start_matches('/')).ok_or_else(leaves)?;
            let base = normalize(self.fs.flavor(), Some(&self.root), target).ok_or_else(leaves)?;
            let base = self.real(&base).ok_or(Reason::NotFound { similar: None })?;
            return self.walk(&base, &rest, Some(&base));
        }
        let is_drive_path =
            self.fs.flavor() == Flavor::Windows && matches!(spec.as_bytes(), [_, b':', b'/', ..]);
        if spec.starts_with('/') || is_drive_path {
            let absent = Reason::NotFound { similar: None };
            let path = normalize(self.fs.flavor(), Some(dir), spec).ok_or(absent.clone())?;
            let base = parent(&path).and_then(|dir| self.real(dir)).ok_or(absent)?;
            return self.walk(&base, file_name(&path), None);
        }
        let Some(rest) = confined(spec) else {
            return Err(Reason::NotFound { similar: None });
        };
        let mut failure = match self.walk_node_modules(dir, &rest) {
            Ok(walk) => return Ok(walk),
            Err(failure) => failure,
        };
        for lib in self.config.libs.clone() {
            let base = normalize(self.fs.flavor(), Some(&self.root), &lib);
            let Some(base) = base.and_then(|base| self.real(&base)) else {
                continue;
            };
            for attempt in [
                self.walk(&base, &rest, None),
                self.walk_node_modules(&base, &rest),
            ] {
                match attempt {
                    Ok(walk) => return Ok(walk),
                    Err(Reason::NotFound { similar: None }) => {}
                    Err(better) => failure = better,
                }
            }
        }
        Err(failure)
    }

    fn walk_node_modules(&mut self, from: &str, rest: &str) -> Result<Walk, Reason> {
        let mut failure = Reason::NotFound { similar: None };
        let mut dir = Some(from);
        while let Some(at) = dir {
            if file_name(at) != "node_modules" {
                if let Ok((Node::Dir(modules), _)) = self.step(at, "node_modules", false) {
                    match self.walk(&modules, rest, None) {
                        Ok(walk) => return Ok(walk),
                        Err(Reason::NotFound { similar: None }) => {}
                        Err(better) => failure = better,
                    }
                }
            }
            dir = parent(at);
        }
        Err(failure)
    }

    /// Follows `rest` down from `base`, which is spelled as on disk. Links may not lead out of `confine`.
    fn walk(&mut self, base: &str, rest: &str, confine: Option<&str>) -> Result<Walk, Reason> {
        let mut dir = base.to_owned();
        let mut names = Vec::new();
        let mut parts = rest.split('/').peekable();
        while let Some(part) = parts.next() {
            let is_last = parts.peek().is_none();
            let (node, name) = self
                .step(&dir, part, is_last)
                .map_err(|similar| Reason::NotFound { similar })?;
            names.push(name);
            let path = match &node {
                Node::Dir(path) => path,
                Node::File(file) => &file.path,
            };
            if let Some(target) = confine.filter(|target| !is_within(target, path)) {
                return Err(Reason::LeavesRemapping {
                    target: target.to_owned(),
                });
            }
            match node {
                Node::File(file) if is_last => return Ok(Walk { file, names }),
                Node::Dir(path) if !is_last => dir = path,
                _ => break,
            }
        }
        Err(Reason::NotFound { similar: None })
    }

    fn step(&mut self, dir: &str, name: &str, is_last: bool) -> Step {
        if self.fs.flavor() == Flavor::Windows && is_win32_alias(name) {
            return Err(None);
        }
        // One open answers a question about one name. Listing pays off when a directory answers several.
        let one_name = file_name(dir) == "node_modules"
            || (name == "node_modules" && !is_within(&self.root, dir));
        if !self.dirs.contains_key(dir) && (one_name || self.is_sparse(dir)) {
            return self.probe(dir, name, is_last);
        }
        let listing = match self.directory(dir) {
            Directory::Listed(listing) => listing,
            Directory::Missing => return Err(None),
            Directory::Opaque => return self.probe(dir, name, is_last),
        };
        let folds = self.fs.folds_case();
        let alike = listing.alike(name);
        let Some(entry) = listing
            .exact(name)
            .or_else(|| alike.first().filter(|_| folds))
        else {
            return Err(alike.first().map(|entry| entry.name.clone()));
        };
        let path = join(dir, &entry.name);
        let node = match entry.kind {
            Kind::Dir => Node::Dir(path),
            Kind::File => Node::File(Located {
                path,
                stamp: entry.stamp,
            }),
            Kind::Other => return Err(None),
            Kind::Link => {
                let real = self.real(&path).ok_or(None)?;
                match self.directory(&real) {
                    Directory::Missing => Node::File(self.located(&real)),
                    _ => Node::Dir(real),
                }
            }
        };
        Ok((node, entry.name.clone()))
    }

    /// Looks up one name without listing its directory.
    fn probe(&mut self, dir: &str, name: &str, is_last: bool) -> Step {
        let real = self.real(&join(dir, name)).ok_or(None)?;
        let on_disk = file_name(&real);
        let is_same_dir = parent(&real) == Some(dir);
        let is_same_name = is_same_dir && fold(on_disk) == fold(name);
        let is_windows = self.fs.flavor() == Flavor::Windows;
        if is_windows && is_same_dir && !is_same_name && name.contains('~') {
            // A generated short name such as `OPENZE~1`. It differs between machines.
            return Err(None);
        }
        let true_name = if is_same_name { on_disk } else { name };
        let true_name = true_name.to_owned();
        if is_last {
            if let Ok((Kind::File, stamp)) = self.fs.stat(&real) {
                self.probed.insert(real.clone(), stamp);
                let file = Located {
                    path: real,
                    stamp: Some(stamp),
                };
                return Ok((Node::File(file), true_name));
            }
        }
        Ok((Node::Dir(real), true_name))
    }

    fn is_sparse(&self, dir: &str) -> bool {
        // A probe is two opens. A listing is one, plus one query for every few dozen entries.
        let known = self.store.sparse.get(dir);
        known.is_some_and(|(entries, needed)| {
            *entries >= SPARSE_MIN && needed.saturating_mul(64) < *entries
        })
    }

    fn directory(&mut self, dir: &str) -> Directory {
        if let Some(known) = self.dirs.get(dir) {
            return known.clone();
        }
        let found = classify(self.fs.list(dir));
        self.remember(dir, found.clone());
        found
    }

    fn remember(&mut self, dir: &str, found: Directory) {
        if let Directory::Listed(listing) = &found {
            let entries = listing.names.len() as u32;
            if entries >= SPARSE_MIN {
                let prefix = |id: &&String| parent(id) == Some(dir);
                let needed = self.store.files.keys().filter(prefix).count() as u32;
                if self.store.sparse.insert(dir.to_owned(), (entries, needed))
                    != Some((entries, needed))
                {
                    self.store.dirty = true;
                }
            }
        }
        self.dirs.insert(dir.to_owned(), found);
    }

    fn list_all(&mut self, dirs: &[String]) {
        let mut missing: Vec<&String> = dirs
            .iter()
            .filter(|dir| !self.dirs.contains_key(*dir))
            .collect();
        missing.retain(|dir| !self.is_sparse(dir));
        let fs = &self.fs;
        let found = parallel(&missing, |dir| classify(fs.list(dir)));
        for (dir, found) in missing.into_iter().zip(found) {
            self.remember(dir, found);
        }
    }

    fn real(&mut self, path: &str) -> Option<String> {
        if let Some(known) = self.reals.get(path) {
            return known.clone();
        }
        let real = self.fs.real(path).ok();
        self.reals.insert(path.to_owned(), real.clone());
        real
    }
}

fn is_racy(record: &Record) -> bool {
    let changed = record.stamp.modified.max(record.stamp.extra);
    changed.saturating_add(RACY_WINDOW) >= record.observed
}

fn classify(listed: io::Result<Vec<Entry>>) -> Directory {
    match listed {
        Ok(entries) => Directory::Listed(Arc::new(Listing::new(entries))),
        Err(err) => match err.kind() {
            io::ErrorKind::NotFound | io::ErrorKind::NotADirectory => Directory::Missing,
            // Windows reports ERROR_DIRECTORY for a file, which std leaves uncategorized on some versions.
            _ if err.raw_os_error() == Some(267) => Directory::Missing,
            _ => Directory::Opaque,
        },
    }
}

/// Resolves `.` and `..` in a path that may not climb above its start.
fn confined(rest: &str) -> Option<String> {
    let mut parts = Vec::new();
    for part in rest.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            name => parts.push(name),
        }
    }
    (!parts.is_empty()).then(|| parts.join("/"))
}

/// Rewrites the end of `spec` with the names on disk.
fn respell(spec: &str, names: &[String]) -> String {
    let slashed = spec.replace('\\', "/");
    let mut parts: Vec<&str> = slashed.split('/').collect();
    let mut on_disk = names.iter().rev();
    for part in parts.iter_mut().rev() {
        match (*part, on_disk.next()) {
            ("" | "." | "..", _) | (_, None) => break,
            (written, Some(name)) if fold(written) == fold(name) => *part = name,
            _ => break,
        }
    }
    parts.join("/")
}

/// Runs `work` on every item and returns the results in order.
fn parallel<T: Sync, R: Send>(items: &[T], work: impl Fn(&T) -> R + Sync) -> Vec<R> {
    // Ask the host once, and not for little work: on Linux every answer reads the cgroup files again.
    static CORES: OnceLock<usize> = OnceLock::new();
    let cores =
        || *CORES.get_or_init(|| std::thread::available_parallelism().map_or(1, |n| n.get()));
    let threads = if items.len() < 8 {
        1
    } else {
        cores().min(items.len() / 4).min(8)
    };
    if threads < 2 {
        return items.iter().map(work).collect();
    }
    let next = AtomicUsize::new(0);
    let run = || {
        let mut done = Vec::new();
        loop {
            let index = next.fetch_add(1, Relaxed);
            let Some(item) = items.get(index) else {
                return done;
            };
            done.push((index, work(item)));
        }
    };
    let mut done: Vec<(usize, R)> = std::thread::scope(|scope| {
        let handles: Vec<_> = (0..threads).map(|_| scope.spawn(run)).collect();
        let join = |handle: std::thread::ScopedJoinHandle<_>| match handle.join() {
            Ok(done) => done,
            Err(panic) => std::panic::resume_unwind(panic),
        };
        handles.into_iter().flat_map(join).collect()
    });
    done.sort_unstable_by_key(|(index, _)| *index);
    done.into_iter().map(|(_, result)| result).collect()
}
