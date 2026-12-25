//! Turns solc output into TEVM modules without loading it.
//!
//! The first pass indexes the file: names and offsets only. The second pass writes each
//! module, copying bytecode straight from the input. Memory depends on the number of
//! contracts and on the largest ABI, never on the size of the file.

mod abi;
mod emit;
mod index;
mod scan;
mod update;

pub use emit::ModuleType;

use emit::Module;
use std::collections::HashSet;
use std::fmt;
use std::fs::{self, File};
use std::path::{Path, PathBuf};
use update::Update;

#[derive(Debug)]
pub struct Error(String);

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for Error {}

impl From<std::io::Error> for Error {
    fn from(error: std::io::Error) -> Self {
        Self(error.to_string())
    }
}

pub type Result<T> = std::result::Result<T, Error>;

fn fail<T>(message: impl Into<String>) -> Result<T> {
    Err(Error(message.into()))
}

pub struct Options<'a> {
    pub types: &'a [ModuleType],
    pub include_bytecode: bool,
    /// Module that generated code imports `createContract` from.
    pub package: &'a str,
    /// Absolute project directory. Absolute source names below it become relative.
    pub root: Option<&'a str>,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Report {
    pub modules: u32,
    pub contracts: u32,
    pub written: u32,
    pub unchanged: u32,
    /// One message per source that could not be generated. The others were.
    pub failures: Vec<String>,
}

/// Generates every module of the compiler output `input` below `out`.
///
/// Malformed input is an error before anything is written.
pub fn generate_project(input: &Path, out: &Path, options: &Options) -> Result<Report> {
    if !matches!(options.package, "tevm/contract" | "@tevm/contract") {
        return fail(format!("invalid contract package {:?}", options.package));
    }
    let file = match File::open(input) {
        Ok(file) => file,
        Err(error) => return fail(format!("{}: {error}", input.display())),
    };
    if !file.metadata()?.is_file() {
        return fail(format!(
            "{} is not a regular file, which two passes need",
            input.display()
        ));
    }
    let modules = index::index(&file)?;
    let targets = modules
        .iter()
        .map(|module| module_path(&module.source, options.root))
        .collect::<Result<Vec<_>>>()?;
    let mut taken = HashSet::new();
    if let Some(target) = targets.iter().find(|target| !taken.insert(*target)) {
        return fail(format!("two sources map to {}", target.display()));
    }

    let mut report = Report::default();
    for (module, target) in modules.iter().zip(targets) {
        let loaded = match Module::load(&file, module, options.package, options.include_bytecode) {
            Ok(loaded) => loaded,
            Err(error) => {
                report.failures.push(format!("{}: {error}", module.source));
                continue;
            }
        };
        report.modules += 1;
        report.contracts += module.contracts.len() as u32;
        let target = out.join(target);
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)?;
        }
        for &module_type in options.types {
            let mut path = target.clone().into_os_string();
            path.push(module_type.extension());
            let mut update = Update::open(Path::new(&path))?;
            loaded.write(module_type, &mut update)?;
            if update.commit()? {
                report.written += 1;
            } else {
                report.unchanged += 1;
            }
        }
    }
    Ok(report)
}

/// Maps a source unit name to a path that stays below the output directory.
///
/// Names outside the project go below `__external__`, and a project directory of that name gets
/// one more underscore, as in `@tevm/bundler-cache`.
fn module_path(source: &str, root: Option<&str>) -> Result<PathBuf> {
    let root = root.map(|root| root.trim_end_matches('/'));
    let project = root
        .and_then(|root| source.strip_prefix(root))
        .and_then(|rest| rest.strip_prefix('/'));
    let (outside, relative) = match (project, source.strip_prefix('/')) {
        (Some(inside), _) => (false, inside),
        (None, Some(absolute)) => (true, absolute),
        (None, None) => (false, source),
    };
    let unsafe_segment =
        |segment: &str| matches!(segment, "" | "." | "..") || segment.contains(['\\', '\0']);
    // The `.ts` module of `A.d` would be the declaration file of `A`.
    if relative.split('/').any(unsafe_segment) || relative.ends_with(".d") {
        return fail(format!(
            "source name {source:?} cannot be used as an output path"
        ));
    }
    let first = relative.split('/').next().unwrap_or_default();
    let reserved = first.starts_with("__") && first.trim_start_matches('_') == "external__";
    Ok(PathBuf::from(match (outside, reserved) {
        (true, _) => format!("__external__/{relative}"),
        (false, true) => format!("_{relative}"),
        (false, false) => relative.to_owned(),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn module_paths_stay_inside_and_apart() {
        let path = |source, root| {
            module_path(source, root)
                .ok()
                .map(|path| path.display().to_string())
        };
        assert_eq!(path("src/A.sol", None).as_deref(), Some("src/A.sol"));
        assert_eq!(
            path("/work/app/src/A.sol", Some("/work/app")).as_deref(),
            Some("src/A.sol")
        );
        assert_eq!(
            path("/work/app/src/A.sol", Some("/work/app/")).as_deref(),
            Some("src/A.sol")
        );
        assert_eq!(
            path("/work/application/A.sol", Some("/work/app")).as_deref(),
            Some("__external__/work/application/A.sol")
        );
        assert_eq!(
            path("__external__/A.sol", None).as_deref(),
            Some("___external__/A.sol")
        );
        assert_eq!(
            path("___external__/A.sol", None).as_deref(),
            Some("____external__/A.sol")
        );
        for hostile in [
            "",
            "/",
            "../A.sol",
            "a/../../A.sol",
            "a//A.sol",
            "./A.sol",
            "a\\..\\A.sol",
            "a\0.sol",
            "/work/app",
        ] {
            assert_eq!(
                path(hostile, None).filter(|path| !path.starts_with("__external__/")),
                None,
                "{hostile:?}"
            );
        }
        assert_eq!(path("/../etc/A.sol", None), None);
        assert_eq!(path("A.sol.d", None), None);
    }
}
