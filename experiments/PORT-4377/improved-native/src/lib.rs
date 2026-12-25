//! Generates modules for a whole solc output or build-info file, one source file at a time.
//!
//! Only the contracts of the current source file are held in memory. The module text comes from the
//! original `tevm_runtime_rs::generate_runtime`, so its output is the original's output.

use foundry_compilers_artifacts_solc::Contract;
use napi_derive::napi;
use serde::de::{DeserializeSeed, Deserializer, Error as _, IgnoredAny, MapAccess, Visitor};
use std::collections::BTreeMap;
use std::fmt;
use std::fs::File;
use std::io::BufReader;
use std::path::PathBuf;
use tevm_runtime_rs::{generate_runtime, ContractPackage, ModuleType};

struct Job {
    out_dir: PathBuf,
    formats: Vec<ModuleType>,
    include_bytecode: bool,
    files: Vec<String>,
}

impl Job {
    /// Writes `<index>.<format>` for the next source file that has contracts.
    fn write(
        &mut self,
        file: String,
        contracts: BTreeMap<String, Contract>,
    ) -> std::io::Result<()> {
        if contracts.is_empty() {
            return Ok(());
        }
        let index = self.files.len();
        for format in &self.formats {
            let text = generate_runtime(
                contracts.clone().into_iter().collect(),
                *format,
                ContractPackage::TevmContractScoped,
                self.include_bytecode,
            );
            std::fs::write(self.out_dir.join(format!("{index}.{format}")), text)?;
        }
        self.files.push(file);
        Ok(())
    }
}

/// Visits `contracts`, either at the top level or inside `output`.
struct Project<'a>(&'a mut Job);
struct Contracts<'a>(&'a mut Job);

impl<'de> DeserializeSeed<'de> for Project<'_> {
    type Value = ();
    fn deserialize<D: Deserializer<'de>>(self, deserializer: D) -> Result<(), D::Error> {
        deserializer.deserialize_map(self)
    }
}

impl<'de> Visitor<'de> for Project<'_> {
    type Value = ();
    fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str("solc output or a build-info file")
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<(), A::Error> {
        while let Some(key) = map.next_key::<String>()? {
            match key.as_str() {
                "contracts" => map.next_value_seed(Contracts(self.0))?,
                "output" => map.next_value_seed(Project(self.0))?,
                _ => drop(map.next_value::<IgnoredAny>()?),
            }
        }
        Ok(())
    }
}

impl<'de> DeserializeSeed<'de> for Contracts<'_> {
    type Value = ();
    fn deserialize<D: Deserializer<'de>>(self, deserializer: D) -> Result<(), D::Error> {
        deserializer.deserialize_map(self)
    }
}

impl<'de> Visitor<'de> for Contracts<'_> {
    type Value = ();
    fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str("a map from source file to contracts")
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<(), A::Error> {
        while let Some((file, contracts)) = map.next_entry()? {
            self.0.write(file, contracts).map_err(A::Error::custom)?;
        }
        Ok(())
    }
}

/// `whole_file` reads the input into one buffer first, which parses faster and needs that much
/// contiguous address space. Returns the source names in output order.
#[napi]
pub fn generate_project(
    input: String,
    out_dir: String,
    formats: Vec<String>,
    include_bytecode: bool,
    whole_file: bool,
) -> napi::Result<Vec<String>> {
    let fail = |error: &dyn fmt::Display| napi::Error::from_reason(error.to_string());
    let formats = formats
        .iter()
        .map(|format| format.parse().map_err(|error| fail(&error)))
        .collect::<napi::Result<_>>()?;
    let mut job = Job {
        out_dir: out_dir.into(),
        formats,
        include_bytecode,
        files: Vec::new(),
    };
    std::fs::create_dir_all(&job.out_dir).map_err(|error| fail(&error))?;
    if whole_file {
        let bytes = std::fs::read(&input).map_err(|error| fail(&error))?;
        let mut json = serde_json::Deserializer::from_slice(&bytes);
        Project(&mut job)
            .deserialize(&mut json)
            .and_then(|()| json.end())
            .map_err(|error| fail(&error))?;
    } else {
        let file = File::open(&input).map_err(|error| fail(&error))?;
        let mut json =
            serde_json::Deserializer::from_reader(BufReader::with_capacity(1 << 18, file));
        Project(&mut job)
            .deserialize(&mut json)
            .and_then(|()| json.end())
            .map_err(|error| fail(&error))?;
    }
    Ok(job.files)
}
