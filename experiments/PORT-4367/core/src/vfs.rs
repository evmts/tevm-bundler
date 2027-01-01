//! The file-system questions the resolver asks, and how many of them open something.
//!
//! On Windows `stat`, `real` and `read` each cost one `CreateFileW`. `list` opens the directory once and returns the
//! size and times of every entry with it. That is the fact this experiment is built on.

use crate::paths::{normalize, Flavor};
use std::{
    fs, io,
    path::Path,
    sync::atomic::{AtomicU64, Ordering::Relaxed},
    time::{SystemTime, UNIX_EPOCH},
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    File,
    Dir,
    /// A symbolic link or a junction. Its target decides what it is.
    Link,
    Other,
}

/// Identifies one version of a file's content without reading it. Times are nanoseconds since the Unix epoch.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct Stamp {
    pub size: u64,
    pub modified: u64,
    /// Creation time on Windows, inode change time elsewhere. Package managers extract every file with one fixed
    /// modification time, so size and modification time alone miss a same-size reinstall.
    pub extra: u64,
}

#[derive(Clone, Debug)]
pub struct Entry {
    pub name: String,
    pub kind: Kind,
    /// Present when the listing itself carries it, as on Windows.
    pub stamp: Option<Stamp>,
}

pub struct FileData {
    pub bytes: Vec<u8>,
    /// Taken from the open handle before reading.
    pub stamp: Stamp,
    pub hard_links: u64,
}

pub trait Vfs: Sync {
    fn flavor(&self) -> Flavor;
    /// Whether two names that differ only in case name one file.
    fn folds_case(&self) -> bool;
    fn list(&self, dir: &str) -> io::Result<Vec<Entry>>;
    fn stat(&self, path: &str) -> io::Result<(Kind, Stamp)>;
    /// The link-free path with the spelling stored on disk.
    fn real(&self, path: &str) -> io::Result<String>;
    fn read(&self, path: &str) -> io::Result<FileData>;
    /// The clock that stamps files.
    fn now(&self) -> u64;
}

/// How often each question was asked. Failed attempts count: they reach the file system too.
#[derive(Default)]
pub struct Ops {
    pub list: AtomicU64,
    pub stat: AtomicU64,
    pub real: AtomicU64,
    pub read: AtomicU64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct OpCounts {
    pub list: u64,
    pub stat: u64,
    pub real: u64,
    pub read: u64,
}

impl Ops {
    /// Returns the counts since the last call.
    pub fn take(&self) -> OpCounts {
        OpCounts {
            list: self.list.swap(0, Relaxed),
            stat: self.stat.swap(0, Relaxed),
            real: self.real.swap(0, Relaxed),
            read: self.read.swap(0, Relaxed),
        }
    }
}

/// The host file system.
#[derive(Default)]
pub struct OsFs {
    pub ops: Ops,
}

pub fn nanos(time: io::Result<SystemTime>) -> u64 {
    time.ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_nanos() as u64)
}

fn kind_of(file_type: fs::FileType) -> Kind {
    if file_type.is_symlink() {
        Kind::Link
    } else if file_type.is_dir() {
        Kind::Dir
    } else if file_type.is_file() {
        Kind::File
    } else {
        Kind::Other
    }
}

#[cfg(unix)]
fn stamp_of(meta: &fs::Metadata) -> Stamp {
    use std::os::unix::fs::MetadataExt;
    Stamp {
        size: meta.len(),
        modified: nanos(meta.modified()),
        extra: (meta.ctime().max(0) as u64) * 1_000_000_000 + meta.ctime_nsec().max(0) as u64,
    }
}

#[cfg(not(unix))]
fn stamp_of(meta: &fs::Metadata) -> Stamp {
    Stamp {
        size: meta.len(),
        modified: nanos(meta.modified()),
        extra: nanos(meta.created()),
    }
}

#[cfg(unix)]
fn hard_links(_: &fs::File, meta: &fs::Metadata) -> u64 {
    std::os::unix::fs::MetadataExt::nlink(meta)
}

#[cfg(windows)]
fn hard_links(file: &fs::File, _: &fs::Metadata) -> u64 {
    // Unknown means "do not trust the listing", so report more than one.
    winapi_util::file::information(file).map_or(2, |info| info.number_of_links())
}

#[cfg(not(any(unix, windows)))]
fn hard_links(_: &fs::File, _: &fs::Metadata) -> u64 {
    2
}

impl Vfs for OsFs {
    fn flavor(&self) -> Flavor {
        Flavor::HOST
    }

    fn folds_case(&self) -> bool {
        cfg!(any(windows, target_os = "macos"))
    }

    fn list(&self, dir: &str) -> io::Result<Vec<Entry>> {
        self.ops.list.fetch_add(1, Relaxed);
        let mut entries = Vec::new();
        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            // A Solidity import cannot spell a name that is not Unicode.
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            let kind = kind_of(entry.file_type()?);
            // On Windows this comes from the directory record and opens nothing.
            let stamp = if cfg!(windows) {
                entry.metadata().ok().map(|meta| stamp_of(&meta))
            } else {
                None
            };
            entries.push(Entry { name, kind, stamp });
        }
        Ok(entries)
    }

    fn stat(&self, path: &str) -> io::Result<(Kind, Stamp)> {
        self.ops.stat.fetch_add(1, Relaxed);
        let meta = fs::metadata(path)?;
        Ok((kind_of(meta.file_type()), stamp_of(&meta)))
    }

    fn real(&self, path: &str) -> io::Result<String> {
        self.ops.real.fetch_add(1, Relaxed);
        let real = fs::canonicalize(path)?;
        real.to_str()
            .and_then(|real| normalize(self.flavor(), None, real))
            .ok_or_else(|| {
                io::Error::new(io::ErrorKind::InvalidData, "path has no portable spelling")
            })
    }

    fn read(&self, path: &str) -> io::Result<FileData> {
        use io::Read;
        self.ops.read.fetch_add(1, Relaxed);
        let mut file = fs::File::open(Path::new(path))?;
        let meta = file.metadata()?;
        let mut bytes = Vec::with_capacity(meta.len() as usize + 1);
        file.read_to_end(&mut bytes)?;
        Ok(FileData {
            bytes,
            stamp: stamp_of(&meta),
            hard_links: hard_links(&file, &meta),
        })
    }

    fn now(&self) -> u64 {
        nanos(Ok(SystemTime::now()))
    }
}
