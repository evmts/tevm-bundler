//! What `@tevm/resolutions-rs` could answer today without a new architecture.
//!
//! `project` visits every file of a project once, keeps going after an error, names the importer of each
//! broken import, and remembers parsed files by signature between calls. Parsing (Solar), resolution
//! (node-resolve), the async runtime (tokio), and the binding layer (napi-rs) are the production ones.
use futures::{stream::FuturesUnordered, StreamExt};
use napi::bindgen_prelude::*;
use napi_derive::napi;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::os::unix::fs::MetadataExt;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tevm_resolutions_rs::{resolve_imports::resolve_imports_detailed, Config};

type Signature = (u64, u64, u64, i64, i64, i64, i64);

#[derive(Clone)]
struct Parsed {
    signature: Signature,
    sha256: String,
    imports: Vec<String>,
}

#[napi(object)]
pub struct ProjectFile {
    pub path: String,
    pub sha256: String,
    pub imports: Vec<String>,
}

#[napi(object)]
pub struct ProjectResult {
    pub files: Vec<ProjectFile>,
    pub errors: Vec<String>,
}

#[napi]
pub struct Project {
    config: Config,
    cache: Arc<Mutex<HashMap<String, Parsed>>>,
}

type Loaded = (String, std::result::Result<Parsed, String>);

async fn load(path: String, config: Config, cache: Arc<Mutex<HashMap<String, Parsed>>>) -> Loaded {
    let work = path.clone();
    let task = tokio::task::spawn_blocking(move || {
        let fail = |e: std::io::Error| format!("{work}: {e}");
        let meta = std::fs::metadata(&work).map_err(fail)?;
        let signature = (
            meta.dev(),
            meta.ino(),
            meta.size(),
            meta.mtime(),
            meta.mtime_nsec(),
            meta.ctime(),
            meta.ctime_nsec(),
        );
        if let Some(hit) = cache.lock().ok().and_then(|c| c.get(&work).cloned()) {
            if hit.signature == signature {
                return Ok(hit);
            }
        }
        let code = std::fs::read_to_string(&work).map_err(fail)?;
        let imports = resolve_imports_detailed(&PathBuf::from(&work), &code, &config)
            .map_err(|e| format!("{work}: {e:?}"))?
            .into_iter()
            .map(|import| import.absolute)
            .collect();
        let sha256 = Sha256::digest(&code)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        let parsed = Parsed {
            signature,
            sha256,
            imports,
        };
        if let Ok(mut c) = cache.lock() {
            c.insert(work, parsed.clone());
        }
        Ok(parsed)
    });
    let result = task
        .await
        .unwrap_or_else(|e| Err(format!("task failed: {e}")));
    (path, result)
}

#[napi]
impl Project {
    #[napi(constructor)]
    pub fn new(remappings: Option<Vec<(String, String)>>, libs: Option<Vec<String>>) -> Self {
        Self {
            config: Config::from((libs, remappings)),
            cache: Default::default(),
        }
    }

    #[napi]
    pub async fn refresh(&self, entries: Vec<String>) -> Result<ProjectResult> {
        let mut seen: HashSet<String> = entries.iter().cloned().collect();
        let mut importer: HashMap<String, String> = HashMap::new();
        let mut in_flight: FuturesUnordered<_> = seen
            .iter()
            .map(|path| load(path.clone(), self.config.clone(), self.cache.clone()))
            .collect();
        let (mut files, mut errors) = (Vec::new(), Vec::new());
        while let Some((path, loaded)) = in_flight.next().await {
            match loaded {
                Ok(parsed) => {
                    for import in &parsed.imports {
                        if seen.insert(import.clone()) {
                            importer.insert(import.clone(), path.clone());
                            in_flight.push(load(
                                import.clone(),
                                self.config.clone(),
                                self.cache.clone(),
                            ));
                        }
                    }
                    files.push(ProjectFile {
                        path,
                        sha256: parsed.sha256,
                        imports: parsed.imports,
                    });
                }
                Err(error) => errors.push(match importer.get(&path) {
                    Some(from) => format!("{error} (imported by {from})"),
                    None => error,
                }),
            }
        }
        Ok(ProjectResult { files, errors })
    }
}
