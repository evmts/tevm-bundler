use crate::input::{Contract, Item, Ordered, Param};
use std::collections::HashSet;

/// Names that generated strict-mode modules cannot declare, as in
/// `packages/runtime/src/needsExportAlias.js`.
const UNDECLARABLE: &[&str] = &[
    "arguments", "await", "break", "case", "catch", "class", "const", "continue", "debugger",
    "default", "delete", "do", "else", "enum", "eval", "export", "extends", "false", "finally",
    "for", "function", "if", "implements", "import", "in", "instanceof", "interface", "let",
    "new", "null", "package", "private", "protected", "public", "return", "static", "super",
    "switch", "this", "throw", "true", "try", "typeof", "var", "void", "while", "with", "yield",
    "createContract", "Contract",
];

const DOCS: &str = " * @see [contract docs](https://tevm.sh/learn/contracts/) for more documentation";

fn push_param(out: &mut String, param: &Param) {
    match (&param.components, param.kind.strip_prefix("tuple")) {
        (Some(components), Some(suffix)) => {
            out.push('(');
            push_params(out, components);
            out.push(')');
            out.push_str(suffix);
        }
        _ => out.push_str(&param.kind),
    }
    if param.indexed {
        out.push_str(" indexed");
    }
    if !param.name.is_empty() {
        out.push(' ');
        out.push_str(&param.name);
    }
}

fn push_params(out: &mut String, params: &[Param]) {
    for (i, param) in params.iter().enumerate() {
        if i != 0 {
            out.push_str(", ");
        }
        push_param(out, param);
    }
}

fn signature(item: &Item) -> String {
    let mut out = String::with_capacity(96);
    let payable = if item.state_mutability == "payable" { " payable" } else { "" };
    match item.kind.as_ref() {
        kind @ ("function" | "event" | "error") => {
            out.push_str(kind);
            out.push(' ');
            out.push_str(&item.name);
            out.push('(');
            push_params(&mut out, &item.inputs);
            out.push(')');
            if kind == "function" {
                if !item.state_mutability.is_empty() && item.state_mutability != "nonpayable" {
                    out.push(' ');
                    out.push_str(&item.state_mutability);
                }
                if !item.outputs.is_empty() {
                    out.push_str(" returns (");
                    push_params(&mut out, &item.outputs);
                    out.push(')');
                }
            }
        }
        "constructor" => {
            out.push_str("constructor(");
            push_params(&mut out, &item.inputs);
            out.push(')');
            out.push_str(payable);
        }
        "fallback" => {
            out.push_str("fallback() external");
            out.push_str(payable);
        }
        _ => out.push_str("receive() external payable"),
    }
    out
}

fn quoted(text: &str) -> Result<String, String> {
    serde_json::to_string(text).map_err(|error| error.to_string())
}

fn newline(out: &mut String, depth: usize) {
    out.push('\n');
    for _ in 0..depth {
        out.push_str("  ");
    }
}

/// Rewrites JSON text as `JSON.stringify(value, null, 2)` would print it, without building a tree.
/// With `object_literal`, `__proto__` keys become computed keys, which define an own property.
fn push_pretty(out: &mut String, json: &str, base: usize, object_literal: bool) -> Result<(), String> {
    let bytes = json.as_bytes();
    let mut depth = base;
    let mut i = 0;
    while let Some(&byte) = bytes.get(i) {
        match byte {
            b' ' | b'\n' | b'\r' | b'\t' => i += 1,
            b'"' => {
                let start = i;
                let mut escaped = false;
                i += 1;
                while bytes.get(i).is_some_and(|&b| b != b'"') {
                    if bytes[i] == b'\\' {
                        escaped = true;
                        i += 1;
                    }
                    i += 1;
                }
                i += 1;
                let raw = json.get(start..i).ok_or("unterminated string")?;
                let rest = json.get(i..).unwrap_or_default().trim_start();
                if object_literal && raw == "\"__proto__\"" && rest.starts_with(':') {
                    out.push_str("['__proto__']");
                } else if escaped {
                    let text: String = serde_json::from_str(raw).map_err(|error| error.to_string())?;
                    out.push_str(&quoted(&text)?);
                } else {
                    out.push_str(raw);
                }
            }
            b'{' | b'[' => {
                let close = if byte == b'{' { b'}' } else { b']' };
                out.push(byte as char);
                i += 1;
                while bytes.get(i).is_some_and(u8::is_ascii_whitespace) {
                    i += 1;
                }
                if bytes.get(i) == Some(&close) {
                    out.push(close as char);
                    i += 1;
                } else {
                    depth += 1;
                    newline(out, depth);
                }
            }
            b'}' | b']' => {
                depth = depth.saturating_sub(1);
                newline(out, depth);
                out.push(byte as char);
                i += 1;
            }
            b',' => {
                out.push(',');
                newline(out, depth);
                i += 1;
            }
            b':' => {
                out.push_str(": ");
                i += 1;
            }
            _ => {
                out.push(byte as char);
                i += 1;
            }
        }
    }
    Ok(())
}

fn comment(text: &str) -> String {
    text.replace("*/", "*\\/").replace("\r\n", "\n").replace('\n', "\n * ")
}

struct Names {
    taken: HashSet<String>,
    exports_artifacts: bool,
}

impl Names {
    fn new(contracts: &[(std::borrow::Cow<str>, Contract)]) -> Self {
        let exports_artifacts = !contracts.iter().any(|(name, _)| name == "artifacts");
        let mut taken: HashSet<String> = ["createContract", "Contract"].map(String::from).into();
        if exports_artifacts {
            taken.insert("artifacts".into());
        }
        for (name, _) in contracts {
            if !UNDECLARABLE.contains(&name.as_ref()) {
                taken.insert(name.to_string());
            }
        }
        Self { taken, exports_artifacts }
    }

    fn claim(&mut self, mut candidate: String) -> String {
        while !self.taken.insert(candidate.clone()) {
            candidate.insert(0, '_');
        }
        candidate
    }
}

fn natspec(out: &mut Vec<String>, contract: &Contract) {
    for (method, doc) in &contract.userdoc.methods.0 {
        let notice = doc.notice.as_deref().unwrap_or_default();
        out.push(format!(" * @property {} {}", comment(method), comment(notice)));
    }
}

pub fn module(json: &str, kind: &str, include_bytecode: bool, package: &str) -> Result<String, String> {
    if !matches!(package, "tevm/contract" | "@tevm/contract") {
        return Err(format!("Invalid contract package: {package}"));
    }
    if !matches!(kind, "ts" | "mjs" | "cjs" | "dts") {
        return Err(format!("Invalid module type: {kind}"));
    }
    let Ordered(contracts): Ordered<Contract> =
        serde_json::from_str(json).map_err(|error| error.to_string())?;
    if contracts.is_empty() {
        return Err("No artifacts provided to generateRuntime".into());
    }
    let mut names = Names::new(&contracts);
    let bindings: Vec<_> = contracts
        .iter()
        .map(|(name, _)| {
            UNDECLARABLE.contains(&name.as_ref()).then(|| names.claim(format!("_tevm_{name}")))
        })
        .collect();
    if kind == "dts" {
        return declarations(json, &contracts, &bindings, names, include_bytecode, package);
    }

    let cjs = kind == "cjs";
    let mut out = String::with_capacity(json.len() * 2 + json.len() / 2);
    out.push_str(&if cjs {
        format!("const {{ createContract }} = require('{package}')")
    } else {
        format!("import {{ createContract }} from '{package}'")
    });
    for (i, ((name, contract), alias)) in contracts.iter().zip(&bindings).enumerate() {
        let local = names.claim(format!("_{name}"));
        let abi: Vec<Item> = serde_json::from_str(contract.abi.get()).map_err(|error| error.to_string())?;
        out.push_str(&format!("\nconst {local} = {{\n  \"name\": {},\n  ", quoted(name)?));
        if abi.iter().any(|item| item.kind == "event" && item.anonymous) {
            out.push_str("\"abi\": ");
            push_pretty(&mut out, contract.abi.get(), 1, true)?;
        } else if abi.is_empty() {
            out.push_str("\"humanReadableAbi\": []");
        } else {
            out.push_str("\"humanReadableAbi\": [");
            for (j, item) in abi.iter().enumerate() {
                out.push_str(if j == 0 { "\n    " } else { ",\n    " });
                out.push_str(&quoted(&signature(item))?);
            }
            out.push_str("\n  ]");
        }
        if include_bytecode {
            for (key, code) in [
                ("bytecode", &contract.evm.bytecode.object),
                ("deployedBytecode", &contract.evm.deployed_bytecode.object),
            ] {
                if !code.is_empty() {
                    out.push_str(&format!(",\n  \"{key}\": "));
                    out.push_str(&quoted(&format!("0x{code}"))?);
                }
            }
        }
        out.push_str(if kind == "ts" { "\n} as const\n/**" } else { "\n};\n/**" });
        let mut lines = Vec::new();
        if let Some(notice) = contract.userdoc.notice.as_deref().filter(|notice| !notice.is_empty()) {
            lines.push(format!(" * {}", comment(notice)));
        }
        natspec(&mut lines, contract);
        for line in lines {
            out.push('\n');
            out.push_str(&line);
        }
        out.push('\n');
        out.push_str(DOCS);
        out.push_str("\n */\n");
        out.push_str(&match (cjs, alias) {
            (true, _) if name == "__proto__" => format!("Object.defineProperty(module.exports, '__proto__', {{ value: createContract({local}), enumerable: true, writable: true, configurable: true }});"),
            (true, _) => format!("module.exports.{name} = createContract({local});"),
            (false, Some(binding)) => format!("const {binding} = createContract({local});\nexport {{ {binding} as {name} }};"),
            (false, None) => format!("export const {name} = createContract({local});"),
        });
        out.push('\n');
        if i == 0 && names.exports_artifacts {
            out.push_str(if cjs { "module.exports.artifacts = " } else { "export const artifacts = " });
            push_pretty(&mut out, json, 0, true)?;
            out.push(';');
        }
    }
    Ok(out)
}

fn declarations(
    json: &str,
    contracts: &[(std::borrow::Cow<str>, Contract)],
    bindings: &[Option<String>],
    mut names: Names,
    include_bytecode: bool,
    package: &str,
) -> Result<String, String> {
    let mut lines = Vec::new();
    for ((name, contract), alias) in contracts.iter().zip(bindings) {
        let name_type = names.claim(format!("_name{name}"));
        let abi_type = names.claim(format!("_abi{name}"));
        let abi: Vec<Item> = serde_json::from_str(contract.abi.get()).map_err(|error| error.to_string())?;
        let abi_json = if abi.iter().any(|item| item.kind == "event" && item.anonymous) {
            contract.abi.get().to_string()
        } else {
            let signatures: Vec<_> = abi.iter().map(signature).collect();
            serde_json::to_string(&signatures).map_err(|error| error.to_string())?
        };
        let mut docs = Vec::new();
        if let Some(notice) = contract.userdoc.notice.as_deref().filter(|notice| !notice.is_empty()) {
            docs.push(format!(" * @notice {}", comment(notice)));
        }
        natspec(&mut docs, contract);
        let declaration = match alias {
            Some(binding) => format!("declare const {binding}"),
            None => format!("export const {name}"),
        };
        let key = quoted(name)?;
        if include_bytecode {
            let type_of = |code: &str| if code.is_empty() { "undefined" } else { "`0x${string}`" };
            let bytecode = type_of(&contract.evm.bytecode.object);
            let deployed = type_of(&contract.evm.deployed_bytecode.object);
            let label = if bytecode == "undefined" && deployed == "undefined" { "no bytecode" } else { "with bytecode" };
            let mut pretty = String::with_capacity(abi_json.len() + abi_json.len() / 4);
            push_pretty(&mut pretty, &abi_json, 0, false)?;
            lines.push(format!("declare const {name_type}: {key};\ndeclare const {abi_type}: readonly {pretty};\n/**\n * {name} Contract ({label})"));
            lines.append(&mut docs);
            lines.push(format!("{DOCS}\n */\n{declaration}: Contract<\n  typeof {name_type},\n  typeof {abi_type},\n  undefined,\n  {bytecode},\n  {deployed},\n  undefined\n>;"));
        } else {
            lines.push(format!("declare const {abi_type}: readonly {abi_json};\ndeclare const {name_type}: {key};\n/**\n * {name} Contract (no bytecode)\n * change file name or add file that ends in '.s.sol' extension if you wish to compile the bytecode\n{DOCS}"));
            lines.append(&mut docs);
            lines.push(format!(" */\n{declaration}: Contract<typeof {name_type}, typeof {abi_type}, undefined, undefined, undefined, undefined>;"));
        }
        if let Some(binding) = alias {
            lines.push(format!("export {{ {binding} as {name} }};"));
        }
    }
    let mut out = String::with_capacity(json.len() * 2);
    out.push_str(&format!("import type {{ Contract }} from '{package}'\n\n\t\t\t"));
    out.push_str(&lines.join("\n"));
    out.push('\n');
    if names.exports_artifacts {
        out.push_str("// solc artifacts of compilation\nexport declare const artifacts: ");
        push_pretty(&mut out, json, 0, false)?;
        out.push_str(";\n");
    }
    Ok(out)
}
