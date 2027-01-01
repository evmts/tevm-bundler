//! `oracle <solc-output.json> <out-dir> <types>`: packages/runtime-rs called as a Node caller
//! would call it, once per source and module type, with Node itself left out.

use serde_json::Value;
use std::error::Error;
use std::fs;
use std::path::Path;
use tevm_runtime_rs::generate_runtime_js;

fn main() -> Result<(), Box<dyn Error>> {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    let [input, out, types] = arguments.as_slice() else {
        return Err("usage: oracle <solc-output.json> <out-dir> <types>".into());
    };
    let mut document: Value = serde_json::from_str(&fs::read_to_string(input)?)?;
    let output = match document.get_mut("output") {
        Some(output) => output.take(),
        None => document,
    };
    let modules = output["contracts"].as_object().ok_or("no contracts")?;
    for (source, contracts) in modules {
        let contracts = contracts.to_string();
        for name in types.split(',') {
            let extension = if name == "dts" { "d.ts" } else { name };
            let path = Path::new(out).join(format!("{source}.{extension}"));
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent)?;
            }
            fs::write(
                path,
                generate_runtime_js(
                    contracts.clone(),
                    name.into(),
                    true,
                    "@tevm/contract".into(),
                )?,
            )?;
        }
    }
    let status = fs::read_to_string("/proc/self/status")?;
    println!(
        "{}",
        status
            .lines()
            .find(|line| line.starts_with("VmHWM"))
            .unwrap_or_default()
    );
    Ok(())
}
