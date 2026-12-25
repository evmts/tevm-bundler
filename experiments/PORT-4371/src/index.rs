//! First pass: where every contract's ABI and bytecode are in the compiler output.

use crate::abi::is_identifier;
use crate::scan::{Hex, Scanner};
use crate::{fail, Result};
use std::fs::File;

/// A contract costs its name plus a few integers, whatever the size of its bytecode.
pub struct ContractRef {
    pub name: String,
    /// Offset of the ABI array.
    pub abi: Option<u64>,
    pub bytecode: Hex,
    pub deployed_bytecode: Hex,
}

pub struct ModuleRef {
    /// Source unit name, as the compiler was given it.
    pub source: String,
    /// Sorted by name.
    pub contracts: Vec<ContractRef>,
}

/// Indexes a solc standard-JSON output, or a Hardhat or Foundry build-info file, which has the
/// same object under `output`. The whole file is checked before this returns.
pub fn index(file: &File) -> Result<Vec<ModuleRef>> {
    let mut scanner = Scanner::new(file);
    let mut modules = None;
    scanner.object(|scanner, key| match key {
        "contracts" => read_modules(scanner, &mut modules),
        "output" if scanner.token()? == b'{' => scanner.object(|scanner, key| match key {
            "contracts" => read_modules(scanner, &mut modules),
            _ => scanner.skip(),
        }),
        _ => scanner.skip(),
    })?;
    scanner.end()?;
    match modules {
        Some(modules) => Ok(modules),
        None => {
            fail("the input has no `contracts`: is it solc output, and did the compile succeed?")
        }
    }
}

fn read_modules(scanner: &mut Scanner, found: &mut Option<Vec<ModuleRef>>) -> Result<()> {
    if found.is_some() {
        return scanner.error("second `contracts` object");
    }
    let mut modules: Vec<ModuleRef> = Vec::new();
    scanner.object(|scanner, source| {
        let mut contracts = Vec::new();
        scanner.object(|scanner, name| {
            if !is_identifier(name) {
                return scanner.error(&format!("{name:?} is not a Solidity identifier"));
            }
            contracts.push(read_contract(scanner, name)?);
            Ok(())
        })?;
        contracts.sort_by(|a, b| a.name.cmp(&b.name));
        if let Some(pair) = contracts
            .windows(2)
            .find(|pair| pair[0].name == pair[1].name)
        {
            return scanner.error(&format!(
                "{source} has two contracts named {}",
                pair[0].name
            ));
        }
        modules.push(ModuleRef {
            source: source.to_owned(),
            contracts,
        });
        Ok(())
    })?;
    *found = Some(modules);
    Ok(())
}

fn read_contract(scanner: &mut Scanner, name: &str) -> Result<ContractRef> {
    let mut contract = ContractRef {
        name: name.to_owned(),
        abi: None,
        bytecode: Hex::Absent,
        deployed_bytecode: Hex::Absent,
    };
    scanner.object(|scanner, key| match key {
        "abi" if scanner.token()? == b'[' => {
            contract.abi = Some(scanner.offset());
            scanner.skip()
        }
        "evm" if scanner.token()? == b'{' => scanner.object(|scanner, key| {
            let object = match key {
                "bytecode" => &mut contract.bytecode,
                "deployedBytecode" => &mut contract.deployed_bytecode,
                _ => return scanner.skip(),
            };
            if scanner.null()? {
                return Ok(());
            }
            scanner.object(|scanner, key| {
                if key != "object" {
                    return scanner.skip();
                }
                *object = scanner.hex()?;
                Ok(())
            })
        }),
        _ => scanner.skip(),
    })?;
    Ok(contract)
}
