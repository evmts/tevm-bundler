//! Writes a file only if its content changes, in constant memory.
//!
//! Flash storage is slow and wears out, and bundlers rebuild whatever has a new
//! modification time. The new content is compared with the old file as it is
//! produced. Nothing is written until the first difference, and then the finished
//! file replaces the old one in one rename.

use crate::{fail, Result};
use std::fs::{self, File, OpenOptions};
use std::io::{self, ErrorKind, Read, Write};
use std::path::{Path, PathBuf};

const CHUNK: usize = 16 * 1024;

pub struct Update {
    path: PathBuf,
    /// Pending output, at most one chunk.
    pending: Vec<u8>,
    /// The current file, for as long as the new content agrees with it.
    old: Option<File>,
    matched: u64,
    new: Option<(PathBuf, File)>,
}

impl Update {
    pub fn open(path: &Path) -> Result<Self> {
        let old = match File::open(path) {
            Ok(file) => Some(file),
            Err(error) if error.kind() == ErrorKind::NotFound => None,
            Err(error) => return fail(format!("{}: {error}", path.display())),
        };
        Ok(Self {
            path: path.to_owned(),
            pending: Vec::with_capacity(CHUNK),
            old,
            matched: 0,
            new: None,
        })
    }

    /// Finishes the file. Returns false if it already had this content.
    pub fn commit(mut self) -> Result<bool> {
        self.flush()?;
        if let Some(old) = &self.old {
            if old.metadata()?.len() == self.matched {
                return Ok(false);
            }
        }
        self.start_new()?;
        if let Some((temporary, _)) = &self.new {
            fs::rename(temporary, &self.path)?;
        }
        self.new = None;
        Ok(true)
    }

    fn agrees(&mut self, bytes: &[u8]) -> io::Result<bool> {
        let Some(old) = &mut self.old else {
            return Ok(false);
        };
        let mut current = [0; CHUNK];
        let current = &mut current[..bytes.len()];
        match old.read_exact(current) {
            Ok(()) => Ok(current == bytes),
            Err(error) if error.kind() == ErrorKind::UnexpectedEof => Ok(false),
            Err(error) => Err(error),
        }
    }

    /// Opens the replacement and copies the part that agreed.
    fn start_new(&mut self) -> io::Result<()> {
        if self.new.is_some() {
            return Ok(());
        }
        let mut name = std::ffi::OsString::from(".");
        name.push(self.path.file_name().unwrap_or_default());
        name.push(format!(".{}.tmp", std::process::id()));
        let temporary = self.path.with_file_name(name);
        let file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary)?;
        let (_, file) = self.new.insert((temporary, file));
        if self.old.take().is_some() && self.matched > 0 {
            io::copy(&mut File::open(&self.path)?.take(self.matched), file)?;
        }
        Ok(())
    }

    fn put(&mut self, bytes: &[u8]) -> io::Result<()> {
        if !self.agrees(bytes)? {
            self.start_new()?;
            if let Some((_, file)) = &mut self.new {
                file.write_all(bytes)?;
            }
        }
        self.matched += bytes.len() as u64;
        Ok(())
    }
}

impl Write for Update {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        let taken = bytes.len().min(CHUNK - self.pending.len());
        self.pending.extend_from_slice(&bytes[..taken]);
        if self.pending.len() == CHUNK {
            self.flush()?;
        }
        Ok(taken)
    }

    fn flush(&mut self) -> io::Result<()> {
        let mut pending = std::mem::take(&mut self.pending);
        let result = if pending.is_empty() {
            Ok(())
        } else {
            self.put(&pending)
        };
        pending.clear();
        self.pending = pending;
        result
    }
}

impl Drop for Update {
    /// An abandoned update leaves the old file alone and removes the partial one.
    fn drop(&mut self) {
        if let Some((temporary, _)) = self.new.take() {
            let _ = fs::remove_file(temporary);
        }
    }
}
