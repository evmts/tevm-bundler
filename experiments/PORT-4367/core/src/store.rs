//! What survives between runs: file contents keyed by path and [`Stamp`], in one file.
//!
//! The store holds no resolution results. A run always resolves imports against fresh listings, so a new file that
//! shadows an old one, a deleted file and a changed remapping need no invalidation rules.

use crate::{scan::Literal, vfs::Stamp};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    fs, io,
    path::Path,
    sync::{
        atomic::{AtomicU32, Ordering::Relaxed},
        Arc,
    },
};

const MAGIC: &[u8; 8] = b"SOLGRAF1";

#[derive(Clone, Debug, PartialEq)]
pub struct Record {
    pub stamp: Stamp,
    /// When the run that read this content started.
    pub observed: u64,
    pub hard_links: u64,
    /// Identity of the installed package the file belongs to, or 0. See `Project::package_of`.
    pub package: u64,
    pub source: Arc<str>,
    pub literals: Arc<[Literal]>,
}

#[derive(Default, Debug, PartialEq)]
pub struct Store {
    pub files: HashMap<String, Record>,
    /// Directories each entry needed last time. Only a hint for listing them in parallel.
    pub hints: BTreeMap<String, BTreeSet<String>>,
    /// Directories too large to list for a few names: (entries, names needed).
    pub sparse: BTreeMap<String, (u32, u32)>,
    pub dirty: bool,
}

#[derive(Default)]
struct Writer(Vec<u8>);

impl Writer {
    fn num(&mut self, value: u64) {
        self.0.extend_from_slice(&value.to_le_bytes());
    }
    fn bytes(&mut self, value: &[u8]) {
        self.num(value.len() as u64);
        self.0.extend_from_slice(value);
    }
}

/// Reads fields and fails, rather than panics, on any malformed input.
struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn take(&mut self, len: usize) -> Option<&'a [u8]> {
        let (head, tail) = (self.0.get(..len)?, self.0.get(len..)?);
        self.0 = tail;
        Some(head)
    }
    fn num(&mut self) -> Option<u64> {
        Some(u64::from_le_bytes(self.take(8)?.try_into().ok()?))
    }
    fn small(&mut self) -> Option<u32> {
        self.num()?.try_into().ok()
    }
    fn text(&mut self) -> Option<&'a str> {
        let len = self.num()?.try_into().ok()?;
        std::str::from_utf8(self.take(len)?).ok()
    }
}

impl Store {
    pub fn encode(&self) -> Vec<u8> {
        let mut out = Writer::default();
        let mut files: Vec<_> = self.files.iter().collect();
        files.sort_unstable_by_key(|(id, _)| *id);
        out.num(files.len() as u64);
        for (id, file) in files {
            out.bytes(id.as_bytes());
            let Stamp {
                size,
                modified,
                extra,
            } = file.stamp;
            for value in [
                size,
                modified,
                extra,
                file.observed,
                file.hard_links,
                file.package,
            ] {
                out.num(value);
            }
            out.bytes(file.source.as_bytes());
            out.num(file.literals.len() as u64);
            for literal in file.literals.iter() {
                out.num(literal.start.into());
                out.num(literal.end.into());
                out.bytes(literal.path.as_bytes());
            }
        }
        out.num(self.hints.len() as u64);
        for (entry, dirs) in &self.hints {
            out.bytes(entry.as_bytes());
            out.num(dirs.len() as u64);
            dirs.iter().for_each(|dir| out.bytes(dir.as_bytes()));
        }
        out.num(self.sparse.len() as u64);
        for (dir, (entries, needed)) in &self.sparse {
            out.bytes(dir.as_bytes());
            out.num((*entries).into());
            out.num((*needed).into());
        }
        let mut file = MAGIC.to_vec();
        file.extend_from_slice(blake3::hash(&out.0).as_bytes());
        file.extend_from_slice(&out.0);
        file
    }

    /// Returns `None` for a file this version did not write or that changed since it was written.
    pub fn decode(file: &[u8]) -> Option<Store> {
        let mut reader = Reader(file);
        if reader.take(MAGIC.len())? != MAGIC {
            return None;
        }
        let expected: [u8; 32] = reader.take(32)?.try_into().ok()?;
        if blake3::hash(reader.0) != blake3::Hash::from_bytes(expected) {
            return None;
        }
        let mut store = Store::default();
        for _ in 0..reader.num()? {
            let id = reader.text()?.to_owned();
            let mut fields = [0; 6];
            for field in &mut fields {
                *field = reader.num()?;
            }
            let [size, modified, extra, observed, hard_links, package] = fields;
            let source: Arc<str> = reader.text()?.into();
            let mut literals = Vec::new();
            for _ in 0..reader.num()? {
                let (start, end) = (reader.small()?, reader.small()?);
                // A literal holds at least two quotes and lies inside the source.
                source
                    .get(start as usize..end as usize)
                    .filter(|text| text.len() >= 2)?;
                literals.push(Literal {
                    start,
                    end,
                    path: reader.text()?.to_owned(),
                });
            }
            store.files.insert(
                id,
                Record {
                    stamp: Stamp {
                        size,
                        modified,
                        extra,
                    },
                    observed,
                    hard_links,
                    package,
                    source,
                    literals: literals.into(),
                },
            );
        }
        for _ in 0..reader.num()? {
            let entry = reader.text()?.to_owned();
            let mut dirs = BTreeSet::new();
            for _ in 0..reader.num()? {
                dirs.insert(reader.text()?.to_owned());
            }
            store.hints.insert(entry, dirs);
        }
        for _ in 0..reader.num()? {
            let dir = reader.text()?.to_owned();
            store.sparse.insert(dir, (reader.small()?, reader.small()?));
        }
        reader.0.is_empty().then_some(store)
    }

    /// A missing, damaged or foreign file is an empty store.
    pub fn load(path: &Path) -> Store {
        fs::read(path)
            .ok()
            .and_then(|file| Store::decode(&file))
            .unwrap_or_default()
    }

    /// Replaces the file in one step, so a concurrent reader sees the old or the new store.
    pub fn save(&self, path: &Path) -> io::Result<()> {
        if let Some(dir) = path.parent() {
            fs::create_dir_all(dir)?;
        }
        // Two projects of one process, or of two, may save at the same time. The last rename wins with a whole file.
        static SAVES: AtomicU32 = AtomicU32::new(0);
        let mut temporary = path.as_os_str().to_owned();
        temporary.push(format!(
            ".{}.{}",
            std::process::id(),
            SAVES.fetch_add(1, Relaxed)
        ));
        let written =
            fs::write(&temporary, self.encode()).and_then(|()| fs::rename(&temporary, path));
        if written.is_err() {
            let _ = fs::remove_file(&temporary);
        }
        written
    }
}
