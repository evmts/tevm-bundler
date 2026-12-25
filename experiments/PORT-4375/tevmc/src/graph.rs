//! Reads each Solidity file once, resolves its imports, and records the import graph.

use crate::config::Config;
use crate::{paths, scan};
use std::collections::{HashMap, HashSet};

pub struct Source {
    /// Text handed to solc, with every import path replaced by the target's source name.
    pub code: String,
    /// Absolute paths of the imported files.
    imports: Vec<String>,
}

pub struct Graph {
    root: String,
    config: Config,
    relocatable: bool,
    sources: HashMap<String, Result<Source, String>>,
}

impl Graph {
    pub fn new(root: String, config: Config, relocatable: bool) -> Self {
        Self { root, config, relocatable, sources: HashMap::new() }
    }

    /// The name solc knows a file by. It ends up in the bytecode's metadata hash.
    pub fn name(&self, path: &str) -> String {
        if !self.relocatable {
            return path.to_owned();
        }
        match path.strip_prefix(&self.root).and_then(|rest| rest.strip_prefix('/')) {
            Some(relative) => relative.to_owned(),
            None => format!("__external__{path}"),
        }
    }

    pub fn source(&self, path: &str) -> Option<&Source> {
        self.sources.get(path).and_then(|s| s.as_ref().ok())
    }

    /// Every file reachable from `entry`, the entry first.
    pub fn closure(&mut self, entry: &str) -> Result<Vec<String>, String> {
        let mut seen: HashSet<String> = HashSet::from([entry.to_owned()]);
        let mut order = vec![entry.to_owned()];
        let mut next = 0;
        while next < order.len() {
            let path = order[next].clone();
            next += 1;
            if !self.sources.contains_key(&path) {
                let source = self.read(&path);
                self.sources.insert(path.clone(), source);
            }
            match &self.sources[&path] {
                Ok(source) => {
                    for import in &source.imports {
                        if seen.insert(import.clone()) {
                            order.push(import.clone());
                        }
                    }
                }
                Err(message) => return Err(message.clone()),
            }
        }
        Ok(order)
    }

    fn read(&self, path: &str) -> Result<Source, String> {
        let bytes = std::fs::read(path).map_err(|e| format!("cannot read {path}: {e}"))?;
        let text = String::from_utf8_lossy(&bytes);
        let found = scan::imports(&text);
        let imports = found.iter().map(|i| self.resolve(path, &i.path)).collect::<Result<Vec<_>, _>>()?;
        let names: Vec<String> = imports.iter().map(|p| self.name(p)).collect();
        Ok(Source { code: scan::rewrite(&text, &found, &names), imports })
    }

    /// Longest remapping first, then a relative path, then `node_modules` and `libs`.
    fn resolve(&self, importer: &str, import: &str) -> Result<String, String> {
        let error = |why: &str| {
            Err(format!("cannot resolve import {import:?} from {importer}: {why}. Check your remappings and libs."))
        };
        if import.is_empty() {
            return error("the path is empty");
        }
        if let Some((prefix, target)) = self.config.remappings.iter().find(|(p, _)| import.starts_with(p.as_str())) {
            let rest = &import[prefix.len()..];
            let forward = |s: &str| s.replace('\\', "/");
            let resolved = paths::resolve(&self.root, &forward(&format!("{target}{rest}")));
            let base = paths::resolve(&self.root, &forward(target));
            let is_directory = target.ends_with(['/', '\\']) || rest.starts_with(['/', '\\']);
            let inside = resolved == base
                || resolved.starts_with(&format!("{}/", base.trim_end_matches('/')))
                || (!is_directory && resolved.starts_with(&base));
            return if inside { Ok(resolved) } else { error(&format!("it leaves the remapping target {target}")) };
        }
        if import.starts_with('.') {
            return Ok(paths::resolve(paths::parent(importer), &import.replace('\\', "/")));
        }
        let mut candidates = Vec::new();
        if import.starts_with('/') {
            candidates.push(import.to_owned());
        } else {
            let mut dir = paths::parent(importer);
            loop {
                if !dir.ends_with("/node_modules") {
                    candidates.push(paths::resolve(dir, &format!("node_modules/{import}")));
                }
                if dir == "/" {
                    break;
                }
                dir = paths::parent(dir);
            }
            candidates.extend(self.config.libs.iter().map(|lib| paths::resolve(&self.root, &format!("{lib}/{import}"))));
        }
        match candidates.into_iter().find(|c| std::path::Path::new(c).is_file()) {
            Some(path) => Ok(path),
            None => error("no such file"),
        }
    }
}
