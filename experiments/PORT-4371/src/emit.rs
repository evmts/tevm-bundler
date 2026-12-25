//! Second pass: writes one module, copying bytecode from the input to the output in small pieces.

use crate::abi::Abi;
use crate::index::{ContractRef, ModuleRef};
use crate::scan::{Hex, Scanner};
use crate::{fail, Result};
use std::collections::HashSet;
use std::fs::File;
use std::io::Write;
use std::os::unix::fs::FileExt;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ModuleType {
    Ts,
    Cjs,
    Mjs,
    Dts,
}

impl ModuleType {
    pub fn parse(text: &str) -> Option<Self> {
        Some(match text {
            "ts" => Self::Ts,
            "cjs" => Self::Cjs,
            "mjs" => Self::Mjs,
            "dts" => Self::Dts,
            _ => return None,
        })
    }

    pub fn extension(self) -> &'static str {
        match self {
            Self::Ts => ".ts",
            Self::Cjs => ".cjs",
            Self::Mjs => ".mjs",
            Self::Dts => ".d.ts",
        }
    }
}

/// Names that cannot be declared in a generated module: ECMAScript strict-mode exclusions,
/// then the names the module uses itself.
const RESERVED: &[&str] = &[
    "arguments",
    "await",
    "break",
    "case",
    "catch",
    "class",
    "const",
    "continue",
    "debugger",
    "default",
    "delete",
    "do",
    "else",
    "enum",
    "eval",
    "export",
    "extends",
    "false",
    "finally",
    "for",
    "function",
    "if",
    "implements",
    "import",
    "in",
    "instanceof",
    "interface",
    "let",
    "new",
    "null",
    "package",
    "private",
    "protected",
    "public",
    "return",
    "static",
    "super",
    "switch",
    "this",
    "throw",
    "true",
    "try",
    "typeof",
    "var",
    "void",
    "while",
    "with",
    "yield",
    "__proto__",
    "artifacts",
    "createContract",
];

struct Contract<'a> {
    source: &'a ContractRef,
    abi: Abi,
    /// Exported binding.
    export: String,
    /// Module-private binding of the artifact.
    local: String,
}

/// A module whose ABIs are loaded. It can be written once per module type.
pub struct Module<'a> {
    input: &'a File,
    contracts: Vec<Contract<'a>>,
    contract_type: String,
    package: &'a str,
    include_bytecode: bool,
}

/// Claims `_` + `name`, with as many `$` as it takes to be unique.
fn claim(name: &str, used: &mut HashSet<String>) -> String {
    let mut local = format!("_{name}");
    while !used.insert(local.clone()) {
        local.push('$');
    }
    local
}

impl<'a> Module<'a> {
    pub fn load(
        input: &'a File,
        module: &'a ModuleRef,
        package: &'a str,
        include_bytecode: bool,
    ) -> Result<Self> {
        let mut scanner = Scanner::new(input);
        let mut contracts = Vec::with_capacity(module.contracts.len());
        for source in &module.contracts {
            let abi = match source.abi {
                None => Abi::empty(),
                Some(offset) => {
                    scanner.seek(offset);
                    match Abi::read(&mut scanner) {
                        Ok(abi) => abi,
                        Err(error) => return fail(format!("{}: {error}", source.name)),
                    }
                }
            };
            let export = export_name(&source.name, module);
            contracts.push(Contract {
                source,
                abi,
                export,
                local: String::new(),
            });
        }
        let mut used: HashSet<String> = contracts
            .iter()
            .map(|contract| contract.export.clone())
            .collect();
        // Only declarations import this type, so only they have to avoid a contract of that name.
        // Its alias starts like the private names, which are therefore claimed after it.
        let contract_type = if used.contains("Contract") {
            claim("ContractType", &mut used)
        } else {
            "Contract".to_owned()
        };
        for contract in &mut contracts {
            contract.local = claim(&contract.export, &mut used);
        }
        Ok(Self {
            input,
            contracts,
            contract_type,
            package,
            include_bytecode,
        })
    }

    pub fn write(&self, module_type: ModuleType, out: &mut impl Write) -> Result<()> {
        if self.contracts.is_empty() {
            out.write_all(b"// No contracts found in the solc output")?;
            return Ok(());
        }
        if module_type == ModuleType::Dts {
            return self.write_declarations(out);
        }
        let package = self.package;
        let (export, assertion) = match module_type {
            ModuleType::Cjs => {
                write!(
                    out,
                    "const {{ createContract }} = require('{package}');\n\n"
                )?;
                ("module.exports.", "")
            }
            _ => {
                write!(out, "import {{ createContract }} from '{package}';\n\n")?;
                (
                    "export const ",
                    if module_type == ModuleType::Ts {
                        " as const"
                    } else {
                        ""
                    },
                )
            }
        };
        for contract in &self.contracts {
            let Contract {
                export: name,
                local,
                ..
            } = contract;
            write!(out, "const {local} = ")?;
            self.write_artifact(contract, !contract.abi.is_lossy(), out)?;
            write!(
                out,
                "{assertion};\n\n/**\n * Contract implementation for {name}\n * @see [contract docs](https://tevm.sh/learn/contracts/) for more documentation\n */\n{export}{name} = "
            )?;
            if contract.abi.is_lossy() && module_type == ModuleType::Ts {
                write!(
                    out,
                    "{{ ...createContract({local}), abi: {local}.abi }};\n\n"
                )?;
            } else {
                write!(out, "createContract({local});\n\n")?;
            }
        }
        write!(out, "{export}artifacts = {{\n")?;
        for (index, contract) in self.contracts.iter().enumerate() {
            let name = &contract.source.name;
            out.write_all(if index > 0 { b",\n  " } else { b"  " })?;
            // A computed key keeps __proto__ an ordinary property.
            if name == "__proto__" {
                write!(out, "[\"{name}\"]: ")?;
            } else {
                write!(out, "\"{name}\": ")?;
            }
            self.write_artifact(contract, true, out)?;
        }
        write!(out, "\n}}{assertion};\n")?;
        Ok(())
    }

    /// Writes the artifact literal. `createContract` takes one ABI format, so its argument
    /// drops the signatures when they are lossy. The `artifacts` export keeps both.
    fn write_artifact(
        &self,
        contract: &Contract,
        with_signatures: bool,
        out: &mut impl Write,
    ) -> Result<()> {
        let name = &contract.source.name;
        let json = contract.abi.json(Some(2));
        out.write_all(b"{\n")?;
        if let (false, Some(json)) = (with_signatures, &json) {
            write!(out, "  \"abi\": {json},\n")?;
        }
        for (field, hex) in self.bytecodes(contract) {
            if let Hex::Linked { offset, digits } = hex {
                write!(out, "  \"{field}\": \"0x")?;
                self.copy_hex(offset, digits, out)?;
                out.write_all(b"\",\n")?;
            }
        }
        write!(out, "  \"name\": \"{name}\"")?;
        if with_signatures {
            out.write_all(b",\n  \"humanReadableAbi\": [")?;
            for (index, signature) in contract.abi.signatures.iter().enumerate() {
                write!(
                    out,
                    "{}\n    \"{signature}\"",
                    if index > 0 { "," } else { "" }
                )?;
            }
            out.write_all(if contract.abi.signatures.is_empty() {
                b"]"
            } else {
                b"\n  ]"
            })?;
            if let Some(json) = &json {
                write!(out, ",\n  \"abi\": {json}")?;
            }
        }
        out.write_all(b"\n}")?;
        Ok(())
    }

    fn write_declarations(&self, out: &mut impl Write) -> Result<()> {
        let Self {
            package,
            contract_type,
            ..
        } = self;
        if contract_type == "Contract" {
            write!(out, "import type {{ Contract }} from '{package}';\n\n")?;
        } else {
            write!(
                out,
                "import type {{ Contract as {contract_type} }} from '{package}';\n\n"
            )?;
        }
        for contract in &self.contracts {
            let Contract {
                source,
                abi,
                export,
                local,
            } = contract;
            write!(
                out,
                "declare const {local}: {{\n  readonly name: \"{}\";\n  readonly humanReadableAbi: readonly [",
                source.name
            )?;
            for (index, signature) in abi.signatures.iter().enumerate() {
                write!(out, "{}\"{signature}\"", if index > 0 { "," } else { "" })?;
            }
            out.write_all(b"];\n")?;
            let mut types = [String::from("undefined"), String::from("undefined")];
            for ((field, hex), ty) in self.bytecodes(contract).into_iter().zip(&mut types) {
                if let Hex::Linked { offset, digits } = hex {
                    write!(out, "  readonly {field}: \"0x")?;
                    self.copy_hex(offset, digits, out)?;
                    out.write_all(b"\";\n")?;
                    *ty = format!("typeof {local}.{field}");
                }
            }
            let json = abi.json(None);
            if let Some(json) = &json {
                write!(out, "  readonly abi: readonly {json};\n")?;
            }
            let (open, close) = match json {
                Some(_) => (
                    "Omit<",
                    format!(", \"abi\"> & {{ abi: typeof {local}.abi }}"),
                ),
                None => ("", String::new()),
            };
            let [bytecode, deployed] = types;
            write!(
                out,
                "}};\nexport const {export}: {open}{contract_type}<\n  typeof {local}.name,\n  typeof {local}.humanReadableAbi,\n  undefined,\n  {bytecode},\n  {deployed},\n  undefined\n>{close};\n\n"
            )?;
        }
        out.write_all(b"export const artifacts: {\n")?;
        for contract in &self.contracts {
            write!(
                out,
                "  \"{}\": typeof {};\n",
                contract.source.name, contract.local
            )?;
        }
        out.write_all(b"};\n")?;
        Ok(())
    }

    fn bytecodes(&self, contract: &Contract) -> [(&'static str, Hex); 2] {
        let pick = |hex| {
            if self.include_bytecode {
                hex
            } else {
                Hex::Absent
            }
        };
        [
            ("bytecode", pick(contract.source.bytecode)),
            ("deployedBytecode", pick(contract.source.deployed_bytecode)),
        ]
    }

    fn copy_hex(&self, mut offset: u64, mut digits: u64, out: &mut impl Write) -> Result<()> {
        let mut piece = [0; 8 * 1024];
        while digits > 0 {
            let take = digits.min(piece.len() as u64) as usize;
            let piece = &mut piece[..take];
            self.input.read_exact_at(piece, offset)?;
            // The first pass checked these digits. A mismatch means the input changed since.
            if !piece.iter().all(u8::is_ascii_hexdigit) {
                return fail("the input file changed while it was read");
            }
            piece.make_ascii_lowercase();
            out.write_all(piece)?;
            offset += take as u64;
            digits -= take as u64;
        }
        Ok(())
    }
}

fn export_name(name: &str, module: &ModuleRef) -> String {
    if !RESERVED.contains(&name) {
        return name.to_owned();
    }
    let mut alias = String::from("Tevm$");
    for byte in name.bytes() {
        alias.push_str(&format!("{byte:02x}"));
    }
    while module
        .contracts
        .iter()
        .any(|contract| contract.name == alias)
    {
        alias.push('$');
    }
    alias
}
