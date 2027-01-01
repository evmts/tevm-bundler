//! Breadth-first import graph over any number of entry files. Each file is read once.

use crate::resolve::{join, normalize, parent, ResolveError, Resolver};
use crate::scan::{self, Literal, SyntaxError};
use crate::sys::{self, Errno, Fd, ENOENT};
use alloc::collections::{BTreeMap, VecDeque};
use alloc::vec::Vec;

#[derive(Debug, PartialEq, Eq)]
pub enum Fault {
    Read(Errno),
    NotUtf8,
    Syntax(SyntaxError),
    Unresolved { import: Vec<u8>, why: ResolveError },
}

pub struct Edge {
    pub literal: Literal,
    pub target: usize,
    /// Set when the import spells the target's path differently from the target node.
    pub spelling: Option<Vec<u8>>,
}

pub struct Node {
    pub path: Vec<u8>,
    /// Device and inode, which identify a file reached through different paths.
    pub file: Option<(u64, u64)>,
    /// Kept only when the graph is loaded with sources.
    pub source: Vec<u8>,
    pub edges: Vec<Edge>,
    /// First problem of the file. A failed import does not hide the others.
    pub fault: Option<Fault>,
}

/// Files opened before their turn. The disk of a fresh container is slow to answer but serves
/// many requests at once, so waiting for one file at a time would dominate the first run.
const AHEAD: usize = 64;

pub struct Entry {
    pub path: Vec<u8>,
    pub source: Option<Vec<u8>>,
}

pub struct Graph {
    pub nodes: Vec<Node>,
    /// Node of each entry.
    pub entries: Vec<usize>,
    index: BTreeMap<Vec<u8>, usize>,
}

/// Path text that is equal for paths with equal components.
fn key(path: &[u8]) -> Vec<u8> {
    let plain = !path.ends_with(b"/")
        && !path.ends_with(b"/.")
        && !path.windows(2).any(|pair| pair == b"//")
        && !path.windows(3).any(|dot| dot == b"/./");
    if plain {
        return path.to_vec();
    }
    let mut out = Vec::with_capacity(path.len());
    for (i, part) in path.split(|&b| b == b'/').enumerate() {
        if (part.is_empty() || part == b".") && i > 0 {
            continue;
        }
        out.extend_from_slice(if i > 0 && out != b"/" { b"/" } else { b"" });
        out.extend_from_slice(if i == 0 && part.is_empty() {
            b"/"
        } else {
            part
        });
    }
    out
}

pub fn is_utf8(bytes: &[u8]) -> bool {
    bytes.is_ascii() || core::str::from_utf8(bytes).is_ok()
}

impl Graph {
    fn node(&mut self, path: Vec<u8>) -> usize {
        let key = key(&path);
        if let Some(&known) = self.index.get(&key) {
            return known;
        }
        let id = self.nodes.len();
        self.index.insert(key, id);
        self.nodes.push(Node {
            path,
            file: None,
            source: Vec::new(),
            edges: Vec::new(),
            fault: None,
        });
        id
    }

    /// Follows imports from `entries`. With `stop_at_fault`, traversal ends at the first file
    /// that has one, and that file is the last node with content.
    pub fn load(
        resolver: &mut Resolver,
        entries: Vec<Entry>,
        keep_sources: bool,
        stop_at_fault: bool,
    ) -> Graph {
        let mut graph = Graph {
            nodes: Vec::new(),
            entries: Vec::new(),
            index: BTreeMap::new(),
        };
        let mut given: BTreeMap<usize, Vec<u8>> = BTreeMap::new();
        for entry in entries {
            let id = graph.node(entry.path);
            graph.entries.push(id);
            if let Some(source) = entry.source {
                given.insert(id, source);
            }
        }
        let mut buffer = Vec::new();
        let mut literals = Vec::new();
        let mut opened: VecDeque<Option<Fd>> = VecDeque::with_capacity(AHEAD);
        let mut id = 0;
        while id < graph.nodes.len() {
            while opened.len() < AHEAD.min(graph.nodes.len() - id) {
                let next = id + opened.len();
                // A failure is reported when the file's turn comes.
                let skip = given.contains_key(&next);
                opened.push_back(if skip {
                    None
                } else {
                    sys::open_ahead(&graph.nodes[next].path).ok()
                });
            }
            let ahead = opened.pop_front().flatten();
            let path = graph.nodes[id].path.clone();
            let mut dir = parent(&path).unwrap_or(&path);
            let read = match given.remove(&id) {
                Some(source) => {
                    // The baseline lets a directory stand in for a file inside it.
                    if sys::stat(&path).is_ok_and(|stat| !stat.is_file()) {
                        dir = &path;
                    }
                    buffer = source;
                    Ok(None)
                }
                None => ahead
                    .map_or_else(|| sys::open_file(&path), Ok)
                    .and_then(|fd| sys::read_file(fd, &mut buffer))
                    .map(|stat| Some((stat.dev, stat.ino))),
            };
            let fault = match read {
                Err(errno) => Some(Fault::Read(errno)),
                Ok(file) => {
                    graph.nodes[id].file = file;
                    graph.scan(resolver, id, dir, &buffer, &mut literals)
                }
            };
            if keep_sources {
                graph.nodes[id].source = core::mem::take(&mut buffer);
            }
            let stop = stop_at_fault && fault.is_some();
            graph.nodes[id].fault = fault;
            if stop {
                break;
            }
            id += 1;
        }
        graph
    }

    fn scan(
        &mut self,
        resolver: &mut Resolver,
        id: usize,
        dir: &[u8],
        source: &[u8],
        literals: &mut Vec<Literal>,
    ) -> Option<Fault> {
        if !is_utf8(source) {
            return Some(Fault::NotUtf8);
        }
        literals.clear();
        let mut fault = scan::scan(source, literals).err().map(Fault::Syntax);
        let normal = normalize(dir);
        let mut edges = Vec::with_capacity(literals.len());
        for &literal in literals.iter() {
            let found = match scan::decode(literal.text(source), literal.start as usize + 1) {
                Err(error) => Err(Fault::Syntax(error)),
                Ok(import) => match resolver.resolve(dir, &normal, &import) {
                    Err(why) => Err(Fault::Unresolved {
                        import: import.into_owned(),
                        why,
                    }),
                    Ok(path) if !is_utf8(&path) => Err(Fault::NotUtf8),
                    Ok(path) => Ok(path),
                },
            };
            match found {
                Ok(path) => {
                    let next = self.nodes.len();
                    let known = self.index.get(&path).copied();
                    let (target, spelling) = match known {
                        Some(target) if self.nodes[target].path == path => (target, None),
                        _ => {
                            let target = self.node(path.clone());
                            (target, (target < next).then_some(path))
                        }
                    };
                    edges.push(Edge {
                        literal,
                        target,
                        spelling,
                    });
                }
                Err(error) => {
                    fault.get_or_insert(error);
                }
            }
        }
        self.nodes[id].edges = edges;
        fault
    }

    /// Entries that are, or import directly or indirectly, one of the `changed` files.
    ///
    /// An entry whose graph is incomplete is always reported: a missing or unreadable file may
    /// be the changed one. Files are matched by path and by inode, so a path through a symbolic
    /// link still matches.
    pub fn affected(
        &self,
        resolver: &mut Resolver,
        changed: &[Vec<u8>],
    ) -> Result<Vec<usize>, Errno> {
        let mut importers: Vec<Vec<u32>> = self.nodes.iter().map(|_| Vec::new()).collect();
        for (id, node) in self.nodes.iter().enumerate() {
            for edge in &node.edges {
                importers[edge.target].push(id as u32);
            }
        }
        let mut by_file: BTreeMap<(u64, u64), Vec<usize>> = BTreeMap::new();
        let mut marked: Vec<bool> = self.nodes.iter().map(|node| node.fault.is_some()).collect();
        for (id, node) in self.nodes.iter().enumerate() {
            if let Some(file) = node.file {
                by_file.entry(file).or_default().push(id);
            }
        }
        for path in changed {
            let path = normalize(&join(resolver.cwd()?, path));
            if let Some(&id) = self.index.get(&path) {
                marked[id] = true;
            }
            match sys::stat(&path) {
                Ok(stat) => by_file
                    .get(&(stat.dev, stat.ino))
                    .into_iter()
                    .flatten()
                    .for_each(|&id| marked[id] = true),
                // Deleted: anything that still imports it has a fault already.
                Err(ENOENT) => {}
                Err(errno) => return Err(errno),
            }
        }
        let mut work: Vec<usize> = (0..marked.len()).filter(|&id| marked[id]).collect();
        while let Some(id) = work.pop() {
            for &importer in &importers[id] {
                if !core::mem::replace(&mut marked[importer as usize], true) {
                    work.push(importer as usize);
                }
            }
        }
        Ok((0..self.entries.len())
            .filter(|&i| marked[self.entries[i]])
            .collect())
    }
}

/// Expands `roots` to absolute entry paths. A directory stands for every `.sol` file below it,
/// except below `node_modules` and dot directories. The order does not depend on the filesystem.
pub fn expand(
    resolver: &mut Resolver,
    roots: &[Vec<u8>],
) -> Result<Vec<Vec<u8>>, (Vec<u8>, Errno)> {
    let mut files = Vec::new();
    for root in roots {
        let cwd = resolver.cwd().map_err(|errno| (root.clone(), errno))?;
        let root = normalize(&join(cwd, root));
        if !sys::stat(&root)
            .map_err(|errno| (root.clone(), errno))?
            .is_dir()
        {
            files.push(root);
            continue;
        }
        let mut found = Vec::new();
        let mut dirs = Vec::from([root]);
        while let Some(dir) = dirs.pop() {
            let result = sys::read_dir(&dir, |name, kind| {
                let path = join(&dir, name);
                let is_sol = name.ends_with(b".sol") && name.len() > 4;
                match kind {
                    4 if name != b"node_modules" && !name.starts_with(b".") => dirs.push(path),
                    8 if is_sol => found.push(path),
                    // Symbolic link, or a filesystem that does not report types.
                    0 | 10 if is_sol && sys::stat(&path).is_ok_and(|stat| stat.is_file()) => {
                        found.push(path)
                    }
                    0 if sys::lstat(&path).is_ok_and(|stat| stat.is_dir())
                        && name != b"node_modules"
                        && !name.starts_with(b".") =>
                    {
                        dirs.push(path)
                    }
                    _ => {}
                }
            });
            result.map_err(|errno| (dir.clone(), errno))?;
        }
        found.sort_unstable();
        files.append(&mut found);
    }
    Ok(files)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::resolve::Config;
    use std::fs;
    use std::path::PathBuf;

    fn resolver() -> Resolver {
        Resolver::new(Config {
            remappings: Vec::new(),
            libs: Vec::new(),
        })
    }

    fn temp(name: &str, files: &[(&str, &str)]) -> PathBuf {
        let base =
            std::env::temp_dir().join(std::format!("solgraph-graph-{name}-{}", std::process::id()));
        for (file, text) in files {
            let path = base.join(file);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        }
        fs::canonicalize(base).unwrap()
    }

    fn bytes(path: PathBuf) -> Vec<u8> {
        path.to_str().unwrap().as_bytes().to_vec()
    }

    #[test]
    fn key_equates_what_std_paths_equate() {
        let texts = [
            "/a/b", "/a//b", "/a/./b", "/a/b/", "/a/b/.", "a/b", "./a/b", "a//b", "/", "//", "/.",
            "", ".", "/a/../b",
        ];
        for a in texts {
            for b in texts {
                let same = std::path::Path::new(a) == std::path::Path::new(b);
                assert_eq!(key(a.as_bytes()) == key(b.as_bytes()), same, "{a:?} {b:?}");
            }
        }
    }

    #[test]
    fn cycles_end_and_affected_follows_importers_links_and_faults() {
        let root = temp(
            "affected",
            &[
                ("src/A.sol", "import './B.sol';"),
                ("src/B.sol", "import './A.sol'; import './deep/C.sol';"),
                ("src/deep/C.sol", "contract C {}"),
                ("src/D.sol", "import './E.sol';"),
                ("src/E.sol", "contract E {}"),
                ("src/Broken.sol", "import './Gone.sol';"),
                ("src/Alone.sol", ""),
                ("src/node_modules/x/N.sol", ""),
                ("src/dir.sol/inner.txt", ""),
            ],
        );
        let _ = std::os::unix::fs::symlink("src/deep", root.join("link"));
        let mut resolver = resolver();
        let files = expand(&mut resolver, &[bytes(root.join("src"))]).unwrap();
        assert_eq!(files.len(), 7);
        let entries = files
            .iter()
            .map(|path| Entry {
                path: path.clone(),
                source: None,
            })
            .collect();
        let graph = Graph::load(&mut resolver, entries, false, false);
        let mut names = |changed: &str| -> Vec<std::string::String> {
            let hit = graph
                .affected(&mut resolver, &[bytes(root.join(changed))])
                .unwrap();
            hit.iter()
                .map(|&i| {
                    std::str::from_utf8(&files[i])
                        .unwrap()
                        .rsplit('/')
                        .next()
                        .unwrap()
                        .into()
                })
                .collect()
        };
        assert_eq!(
            names("src/deep/C.sol"),
            ["A.sol", "B.sol", "Broken.sol", "C.sol"]
        );
        assert_eq!(names("link/C.sol"), names("src/deep/C.sol"));
        assert_eq!(names("src/E.sol"), ["Broken.sol", "D.sol", "E.sol"]);
        assert_eq!(names("README.md"), ["Broken.sol"]);
        assert_eq!(
            graph
                .nodes
                .iter()
                .filter(|node| node.fault == Some(Fault::Read(ENOENT)))
                .count(),
            1
        );
    }
}
