//! `Project` for Node. Modules have the shape `@tevm/resolutions` returns, so they go to solc unchanged.

use napi::{Error, Result, Status};
use napi_derive::napi;
use solgraph::{Config, Freshness, OsFs};
use std::collections::HashMap;

#[napi(object)]
#[derive(Default)]
pub struct ProjectOptions {
    /// Prefix and target pairs. The longest matching prefix wins, then the first.
    pub remappings: Option<Vec<(String, String)>>,
    pub libs: Option<Vec<String>>,
    /// Where file contents are kept between runs. Nothing is written without it.
    pub cache_file: Option<String>,
    /// Read every file instead of trusting directory records.
    pub read_every_file: Option<bool>,
}

#[napi(object)]
pub struct ModuleInfo {
    pub id: String,
    pub code: String,
    pub raw_code: String,
    pub imported_ids: Vec<String>,
}

#[napi(object)]
pub struct ImportGraph {
    pub entry: String,
    pub modules: HashMap<String, ModuleInfo>,
    /// Imports that do not resolve. The rest of the graph is still in `modules`.
    pub errors: Vec<String>,
    /// Imports that resolve here but not on a case-sensitive disk.
    pub warnings: Vec<String>,
}

#[napi]
pub struct Project {
    inner: solgraph::Project<OsFs>,
}

fn failure(err: std::io::Error) -> Error {
    Error::new(Status::GenericFailure, err.to_string())
}

#[napi]
impl Project {
    #[napi(constructor)]
    pub fn new(root: String, options: Option<ProjectOptions>) -> Result<Self> {
        let options = options.unwrap_or_default();
        let config = Config {
            root,
            remappings: options.remappings.unwrap_or_default(),
            libs: options.libs.unwrap_or_default(),
            store: options.cache_file.map(Into::into),
            freshness: match options.read_every_file {
                Some(true) => Freshness::Content,
                _ => Freshness::Listing,
            },
        };
        let inner = solgraph::Project::open(OsFs::default(), config).map_err(failure)?;
        Ok(Project { inner })
    }

    /// Resolves everything `entry` imports. `code` replaces the entry's text on disk.
    #[napi(catch_unwind)]
    pub fn graph(&mut self, entry: String, code: Option<String>) -> ImportGraph {
        let graph = self.inner.graph(&entry, code.as_deref());
        let text =
            |problems: &[solgraph::Problem]| problems.iter().map(ToString::to_string).collect();
        ImportGraph {
            entry: graph.entry,
            errors: text(&graph.errors),
            warnings: text(&graph.warnings),
            modules: graph
                .modules
                .into_iter()
                .map(|(id, module)| {
                    let info = ModuleInfo {
                        id: id.clone(),
                        code: module.code(),
                        raw_code: module.source.to_string(),
                        imported_ids: module.targets.iter().flatten().cloned().collect(),
                    };
                    (id, info)
                })
                .collect(),
        }
    }

    /// Looks at the disk again on the next `graph` call.
    #[napi]
    pub fn refresh(&mut self) {
        self.inner.refresh();
    }

    /// Writes the cache file if something changed. Returns whether it did.
    #[napi]
    pub fn save(&mut self) -> Result<bool> {
        self.inner.save().map_err(failure)
    }
}
