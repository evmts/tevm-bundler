//! Compiled contracts stored by the hash of everything that produced them.
//!
//! File times and locations are not part of the key, so an entry written in one checkout is
//! valid in the next one. A damaged or unwritable cache only costs a recompile.

use serde_json::Value;
use sha2::{Digest, Sha256};
use std::path::PathBuf;

/// Bump when the key or the stored value changes meaning.
const SCHEMA: &str = "tevmc-1";

pub fn hash(parts: &[&str]) -> String {
    let mut hasher = Sha256::new();
    for part in parts {
        // The length prefix keeps ("ab", "c") apart from ("a", "bc").
        hasher.update((part.len() as u64).to_le_bytes());
        hasher.update(part.as_bytes());
    }
    hasher.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

pub struct Cache {
    dir: Option<PathBuf>,
}

impl Cache {
    pub fn new(dir: Option<PathBuf>) -> Self {
        Self { dir }
    }

    pub fn key(parts: &[&str]) -> String {
        let mut all = vec![SCHEMA];
        all.extend(parts);
        hash(&all)
    }

    fn path(&self, key: &str) -> Option<PathBuf> {
        Some(self.dir.as_ref()?.join(&key[..2]).join(format!("{key}.json")))
    }

    pub fn read(&self, key: &str) -> Option<Value> {
        let text = std::fs::read_to_string(self.path(key)?).ok()?;
        let (digest, body) = text.split_once('\n')?;
        if digest != hash(&[key, body]) {
            return None;
        }
        serde_json::from_str(body).ok()
    }

    /// Returns why the entry could not be stored, if it could not.
    pub fn write(&self, key: &str, value: &Value) -> Option<String> {
        let path = self.path(key)?;
        let body = value.to_string();
        let digest = hash(&[key, &body]);
        let partial = path.with_extension(format!("{}.tmp", std::process::id()));
        // Rename last, so a reader or a second writer never sees half an entry.
        path.parent()
            .map_or(Ok(()), std::fs::create_dir_all)
            .and_then(|()| std::fs::write(&partial, format!("{digest}\n{body}")))
            .and_then(|()| std::fs::rename(&partial, &path))
            .err()
            .map(|e| format!("cannot cache in {}: {e}", path.display()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn key_separates_fields() {
        assert_ne!(Cache::key(&["ab", "c"]), Cache::key(&["a", "bc"]));
        assert_ne!(Cache::key(&["a"]), Cache::key(&["a", ""]));
        assert_eq!(Cache::key(&["a"]).len(), 64);
    }
}
