//! An in-memory disk with the Win32 behaviour that matters here and cannot be provoked on demand on a real one:
//! case-insensitive names, aliases, junctions, a coarse clock, directory records that lag behind hard links and open
//! handles, and creation times that survive a delete (tunneling).

use solgraph::{
    paths::{fold, join, normalize, parent, Flavor},
    vfs::{Entry, FileData, Kind, Ops, Stamp, Vfs},
};
use std::{
    cell::RefCell,
    collections::BTreeMap,
    io::{self, ErrorKind::NotFound},
    sync::Mutex,
};

#[derive(Clone, Debug)]
struct Inode {
    bytes: Vec<u8>,
    stamp: Stamp,
    links: u64,
}

#[derive(Clone, Debug)]
enum Node {
    Dir,
    Junction(String),
    /// The inode and this name's own copy of the stamp.
    File(usize, Stamp),
}

#[derive(Default)]
struct State {
    /// Keyed by folded path. The value keeps the spelling on disk.
    nodes: BTreeMap<String, (String, Node)>,
    inodes: Vec<Inode>,
    /// Creation times of names deleted recently, and when that was.
    tunnel: BTreeMap<String, (u64, u64)>,
    clock: u64,
}

pub struct Disk {
    state: Mutex<State>,
    pub ops: Ops,
    pub case_sensitive: bool,
}

pub const SECOND: u64 = 1_000_000_000;

thread_local! {
    static EXTRACTED: RefCell<Option<u64>> = const { RefCell::new(None) };
}

impl Disk {
    pub fn new(files: &[(&str, &str)]) -> Disk {
        Disk::with(files, false)
    }

    pub fn case_sensitive(files: &[(&str, &str)]) -> Disk {
        Disk::with(files, true)
    }

    fn with(files: &[(&str, &str)], case_sensitive: bool) -> Disk {
        let disk = Disk {
            state: Mutex::new(State {
                clock: 1_000_000 * SECOND,
                ..State::default()
            }),
            ops: Ops::default(),
            case_sensitive,
        };
        for (path, text) in files {
            disk.write(path, text);
        }
        disk.pass(10 * SECOND);
        disk
    }

    pub fn pass(&self, nanos: u64) {
        self.state.lock().unwrap().clock += nanos;
    }

    fn key(&self, path: &str) -> String {
        if self.case_sensitive {
            path.to_owned()
        } else {
            fold(path)
        }
    }

    /// Opens a path the way `CreateFileW` does: aliases collapse and junctions are followed.
    fn open(&self, state: &State, path: &str) -> io::Result<(String, Node)> {
        let path = normalize(Flavor::Windows, None, path).ok_or(NotFound)?;
        let mut at = path[..3].to_owned();
        for part in path[3..].split('/').filter(|part| !part.is_empty()) {
            let part = if self.case_sensitive {
                part
            } else {
                part.trim_end_matches("::$DATA")
                    .trim_end_matches(['.', ' '])
            };
            let found = state.nodes.get(&self.key(&join(&at, part))).or_else(|| {
                // `LONGNA~1` opens the first name that starts with `LONGNA`.
                let long = self.key(&join(&at, part.strip_suffix("~1")?));
                let is_child = |path: &str| parent(path) == Some(&at);
                let mut after = state.nodes.range(long.clone()..);
                let (_, first) = after.find(|(_, (path, _))| is_child(path))?;
                fold(&first.0).starts_with(&long).then_some(first)
            });
            let (spelled, node) = found.ok_or(NotFound)?;
            at = match node {
                Node::Junction(target) => self.open(state, target)?.0,
                _ => spelled.clone(),
            };
        }
        let node = if at.len() == 3 {
            Node::Dir
        } else {
            state.nodes.get(&self.key(&at)).ok_or(NotFound)?.1.clone()
        };
        Ok((at, node))
    }

    fn insert(&self, state: &mut State, path: &str, node: Node) {
        let mut dirs = vec![];
        let mut dir = path;
        while let Some(up) = parent(dir) {
            dirs.push(up.to_owned());
            dir = up;
        }
        for dir in dirs {
            state
                .nodes
                .entry(self.key(&dir))
                .or_insert((dir, Node::Dir));
        }
        state.nodes.insert(self.key(path), (path.to_owned(), node));
    }

    /// Writes through this name. Only this name's directory record is updated.
    pub fn write(&self, path: &str, text: &str) {
        let state = &mut *self.state.lock().unwrap();
        let now = state.clock;
        let existing = match self.open(state, path) {
            Ok((spelled, Node::File(inode, _))) => Some((spelled, inode)),
            _ => None,
        };
        let (spelled, inode) = existing.unwrap_or_else(|| {
            let created = match state.tunnel.get(&self.key(path)) {
                Some((created, deleted)) if now - deleted < 15 * SECOND => *created,
                _ => now,
            };
            state.inodes.push(Inode {
                bytes: vec![],
                stamp: Stamp {
                    extra: created,
                    ..Stamp::default()
                },
                links: 1,
            });
            (path.to_owned(), state.inodes.len() - 1)
        });
        let file = &mut state.inodes[inode];
        file.bytes = text.as_bytes().to_vec();
        file.stamp.size = text.len() as u64;
        file.stamp.modified = EXTRACTED.with_borrow(|fixed| fixed.unwrap_or(now));
        let stamp = file.stamp;
        self.insert(state, &spelled, Node::File(inode, stamp));
    }

    /// Writes files with one fixed modification time, as npm and pnpm do.
    pub fn extract(&self, path: &str, text: &str) {
        EXTRACTED.set(Some(500_000 * SECOND));
        self.remove(path);
        self.write(path, text);
        EXTRACTED.set(None);
    }

    pub fn remove(&self, path: &str) {
        let state = &mut *self.state.lock().unwrap();
        if let Some((_, Node::File(inode, _))) = state.nodes.remove(&self.key(path)) {
            let created = state.inodes[inode].stamp.extra;
            state.tunnel.insert(self.key(path), (created, state.clock));
        }
    }

    /// Writes without closing the file, so its directory record keeps the old size and time.
    pub fn write_unclosed(&self, path: &str, text: &str) {
        let recorded = |state: &State| state.nodes[&self.key(path)].1.clone();
        let before = recorded(&self.state.lock().unwrap());
        self.write(path, text);
        let state = &mut *self.state.lock().unwrap();
        state.nodes.get_mut(&self.key(path)).unwrap().1 = before;
    }

    /// Closes what `write_unclosed` left open.
    pub fn close(&self, path: &str) {
        let state = &mut *self.state.lock().unwrap();
        let State { nodes, inodes, .. } = state;
        if let Node::File(inode, record) = &mut nodes.get_mut(&self.key(path)).unwrap().1 {
            *record = inodes[*inode].stamp;
        }
    }

    pub fn hard_link(&self, from: &str, to: &str) {
        let state = &mut *self.state.lock().unwrap();
        let Ok((_, Node::File(inode, stamp))) = self.open(state, from) else {
            panic!("no such file {from}");
        };
        state.inodes[inode].links += 1;
        self.insert(state, to, Node::File(inode, stamp));
    }

    pub fn junction(&self, path: &str, target: &str) {
        self.insert(
            &mut self.state.lock().unwrap(),
            path,
            Node::Junction(target.to_owned()),
        );
    }
}

impl Vfs for &Disk {
    fn flavor(&self) -> Flavor {
        Flavor::Windows
    }

    fn folds_case(&self) -> bool {
        !self.case_sensitive
    }

    fn list(&self, dir: &str) -> io::Result<Vec<Entry>> {
        self.ops
            .list
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let state = &*self.state.lock().unwrap();
        let (dir, node) = self.open(state, dir)?;
        if !matches!(node, Node::Dir) {
            return Err(io::ErrorKind::NotADirectory.into());
        }
        let children = state
            .nodes
            .values()
            .filter(|(path, _)| parent(path) == Some(&dir));
        let entry = |(path, node): &(String, Node)| Entry {
            name: path.rsplit('/').next().unwrap().to_owned(),
            kind: match node {
                Node::Dir => Kind::Dir,
                Node::Junction(_) => Kind::Link,
                Node::File(..) => Kind::File,
            },
            stamp: Some(match node {
                Node::File(_, recorded) => *recorded,
                _ => Stamp::default(),
            }),
        };
        Ok(children.map(entry).collect())
    }

    fn stat(&self, path: &str) -> io::Result<(Kind, Stamp)> {
        self.ops
            .stat
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let state = &*self.state.lock().unwrap();
        Ok(match self.open(state, path)?.1 {
            Node::File(inode, _) => (Kind::File, state.inodes[inode].stamp),
            _ => (Kind::Dir, Stamp::default()),
        })
    }

    fn real(&self, path: &str) -> io::Result<String> {
        self.ops
            .real
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        Ok(self.open(&self.state.lock().unwrap(), path)?.0)
    }

    fn read(&self, path: &str) -> io::Result<FileData> {
        self.ops
            .read
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let state = &*self.state.lock().unwrap();
        match self.open(state, path)?.1 {
            Node::File(inode, _) => {
                let file = &state.inodes[inode];
                Ok(FileData {
                    bytes: file.bytes.clone(),
                    stamp: file.stamp,
                    hard_links: file.links,
                })
            }
            _ => Err(io::ErrorKind::PermissionDenied.into()),
        }
    }

    fn now(&self) -> u64 {
        self.state.lock().unwrap().clock
    }
}
