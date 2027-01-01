use napi_derive::napi;
use std::path::Path;
use tevm_modgen::{generate_project as generate, ModuleType, Options};

#[napi(object)]
pub struct Report {
    pub modules: u32,
    pub contracts: u32,
    pub written: u32,
    pub unchanged: u32,
    pub failures: Vec<String>,
}

fn error(message: impl ToString) -> napi::Error {
    napi::Error::from_reason(message.to_string())
}

/// File in, files out: no compiler output crosses into the JavaScript heap.
#[napi(catch_unwind)]
pub fn generate_project(
    input: String,
    out: String,
    types: Vec<String>,
    include_bytecode: bool,
    package: String,
    root: Option<String>,
) -> napi::Result<Report> {
    let types = types
        .iter()
        .map(|name| {
            ModuleType::parse(name).ok_or_else(|| error(format!("invalid module type: {name}")))
        })
        .collect::<napi::Result<Vec<_>>>()?;
    let options = Options {
        types: &types,
        include_bytecode,
        package: &package,
        root: root.as_deref(),
    };
    let report = generate(Path::new(&input), Path::new(&out), &options).map_err(error)?;
    Ok(Report {
        modules: report.modules,
        contracts: report.contracts,
        written: report.written,
        unchanged: report.unchanged,
        failures: report.failures,
    })
}
