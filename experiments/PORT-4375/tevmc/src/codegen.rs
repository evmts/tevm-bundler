//! Emits the module text that `@tevm/runtime` emits, byte for byte.

use serde_json::{json, Map, Value};
use std::collections::HashSet;

#[derive(Clone, Copy, PartialEq)]
pub enum Format {
    Ts,
    Mjs,
    Cjs,
    Dts,
}

impl Format {
    pub fn parse(name: &str) -> Result<Self, String> {
        match name {
            "ts" => Ok(Self::Ts),
            "mjs" => Ok(Self::Mjs),
            "cjs" => Ok(Self::Cjs),
            "dts" => Ok(Self::Dts),
            other => Err(format!("format {other} is not ts, mjs, cjs or dts")),
        }
    }

    /// Appended to `Name.sol`.
    pub fn extension(self) -> &'static str {
        match self {
            Self::Ts => "ts",
            Self::Mjs => "mjs",
            Self::Cjs => "cjs",
            Self::Dts => "d.ts",
        }
    }
}

const DOCS_LINE: &str = " * @see [contract docs](https://tevm.sh/learn/contracts/) for more documentation";

/// Names a module cannot declare with `export const`, so they are exported under an alias.
const RESERVED: &str = " arguments await break case catch class const continue debugger default delete do else enum \
eval export extends false finally for function if implements import in instanceof interface let new null package \
private protected public return static super switch this throw true try typeof var void while with yield \
createContract Contract ";

struct Binding {
    /// Name of the exported constant inside the module.
    name: String,
    aliased: bool,
    /// One private name per requested prefix.
    locals: Vec<String>,
}

/// Picks names that cannot collide with each other, the contracts, or the module's own bindings.
fn bind(contracts: &Map<String, Value>, prefixes: &[&str]) -> (bool, Vec<Binding>) {
    let reserved = |name: &str| RESERVED.contains(&format!(" {name} "));
    let exports_artifacts = !contracts.contains_key("artifacts");
    let mut taken: HashSet<String> = ["createContract", "Contract"].map(String::from).into();
    if exports_artifacts {
        taken.insert("artifacts".into());
    }
    taken.extend(contracts.keys().filter(|n| !reserved(n)).cloned());
    let mut claim = |mut name: String| {
        while !taken.insert(name.clone()) {
            name.insert(0, '_');
        }
        name
    };
    let mut bindings: Vec<Binding> = Vec::new();
    for name in contracts.keys() {
        let aliased = reserved(name);
        let binding = if aliased { claim(format!("_tevm_{name}")) } else { name.clone() };
        bindings.push(Binding { name: binding, aliased, locals: Vec::new() });
    }
    for (binding, name) in bindings.iter_mut().zip(contracts.keys()) {
        binding.locals = prefixes.iter().map(|prefix| claim(format!("{prefix}{name}"))).collect();
    }
    (exports_artifacts, bindings)
}

fn pretty(value: &Value) -> String {
    serde_json::to_string_pretty(value).unwrap_or_default()
}

/// Pretty JSON that is also a safe object literal: a plain `__proto__` key would set the prototype.
fn literal(value: &Value) -> String {
    let text = pretty(value);
    if !text.contains("\"__proto__\":") {
        return text;
    }
    let fix = |line: &str| {
        let body = line.trim_start();
        match body.strip_prefix("\"__proto__\":") {
            Some(rest) => format!("{}['__proto__']:{rest}", &line[..line.len() - body.len()]),
            None => line.to_owned(),
        }
    };
    text.split('\n').map(fix).collect::<Vec<_>>().join("\n")
}

fn escape_doc(value: &str) -> String {
    value.replace("*/", "*\\/").replace("\r\n", "\n").replace('\n', "\n * ")
}

fn doc_lines(userdoc: &Value, notice_prefix: &str) -> Vec<String> {
    let mut lines = Vec::new();
    if let Some(notice) = userdoc["notice"].as_str().filter(|n| !n.is_empty()) {
        lines.push(format!(" * {notice_prefix}{}", escape_doc(notice)));
    }
    for (method, doc) in userdoc["methods"].as_object().into_iter().flatten() {
        let notice = doc["notice"].as_str().unwrap_or_default();
        lines.push(format!(" * @property {} {}", escape_doc(method), escape_doc(notice)));
    }
    lines
}

fn parameter(p: &Value) -> String {
    let declared = p["type"].as_str().unwrap_or_default();
    let mut text = match (declared.strip_prefix("tuple"), p["components"].as_array()) {
        (Some(array), Some(components)) => format!("({}){array}", parameters(components)),
        _ => declared.to_owned(),
    };
    if p["indexed"] == true {
        text.push_str(" indexed");
    }
    match p["name"].as_str() {
        Some(name) if !name.is_empty() => format!("{text} {name}"),
        _ => text,
    }
}

fn parameters(list: &[Value]) -> String {
    list.iter().map(parameter).collect::<Vec<_>>().join(", ")
}

fn signature(item: &Value) -> String {
    let list = |field: &str| item[field].as_array().map_or(String::new(), |l| parameters(l));
    let name = item["name"].as_str().unwrap_or_default();
    let mutability = item["stateMutability"].as_str().unwrap_or_default();
    let payable = if mutability == "payable" { " payable" } else { "" };
    match item["type"].as_str().unwrap_or_default() {
        "function" => {
            let modifier = if matches!(mutability, "" | "nonpayable") { String::new() } else { format!(" {mutability}") };
            let returns = match item["outputs"].as_array() {
                Some(outputs) if !outputs.is_empty() => format!(" returns ({})", parameters(outputs)),
                _ => String::new(),
            };
            format!("function {name}({}){modifier}{returns}", list("inputs"))
        }
        kind @ ("event" | "error") => format!("{kind} {name}({})", list("inputs")),
        "constructor" => format!("constructor({}){payable}", list("inputs")),
        "fallback" => format!("fallback() external{payable}"),
        _ => "receive() external payable".to_owned(),
    }
}

/// The ABI under the key `createContract` accepts it by. Signatures cannot say `anonymous`,
/// so a contract with an anonymous event keeps its JSON ABI.
fn abi_entry(contract: &Value) -> (&'static str, Value) {
    let abi = &contract["abi"];
    let items = abi.as_array().map_or(&[][..], Vec::as_slice);
    if items.iter().any(|i| i["type"] == "event" && i["anonymous"] == true) {
        return ("abi", abi.clone());
    }
    ("humanReadableAbi", items.iter().map(signature).collect())
}

fn object_code<'a>(contract: &'a Value, field: &str) -> Option<&'a str> {
    contract["evm"][field]["object"].as_str().filter(|code| !code.is_empty())
}

pub fn generate(contracts: &Map<String, Value>, format: Format, bytecode: bool, package: &str) -> String {
    if contracts.is_empty() {
        let note = "// This file declares no contracts, interfaces or libraries.\n";
        return if format == Format::Cjs { note.to_owned() } else { format!("{note}export {{}}\n") };
    }
    // The shape of @tevm/compiler's artifacts, which the module exports whole.
    let mut artifacts = Map::new();
    for (name, contract) in contracts {
        let mut artifact = Map::new();
        artifact.insert("contractName".into(), json!(name));
        for field in ["abi", "userdoc", "evm"] {
            if let Some(value) = contract.get(field) {
                artifact.insert(field.into(), value.clone());
            }
        }
        artifacts.insert(name.clone(), Value::Object(artifact));
    }
    let artifacts = Value::Object(artifacts);
    let header = match format {
        Format::Cjs => format!("const {{ createContract }} = require('{package}')"),
        Format::Dts => format!("import type {{ Contract }} from '{package}'"),
        _ => format!("import {{ createContract }} from '{package}'"),
    };
    let body = match format {
        Format::Dts => declarations(contracts, &artifacts, bytecode),
        _ => module(contracts, &artifacts, format, bytecode),
    };
    format!("{header}\n{body}")
}

fn module(contracts: &Map<String, Value>, artifacts: &Value, format: Format, bytecode: bool) -> String {
    let (exports_artifacts, bindings) = bind(contracts, &["_"]);
    let mut lines: Vec<String> = Vec::new();
    for (i, ((name, contract), binding)) in contracts.iter().zip(&bindings).enumerate() {
        let config = &binding.locals[0];
        let mut fields = Map::new();
        fields.insert("name".into(), json!(name));
        let (key, abi) = abi_entry(contract);
        fields.insert(key.into(), abi);
        if bytecode {
            for field in ["bytecode", "deployedBytecode"] {
                if let Some(code) = object_code(contract, field) {
                    fields.insert(field.into(), json!(format!("0x{code}")));
                }
            }
        }
        let end = if format == Format::Ts { " as const" } else { ";" };
        lines.push(format!("const {config} = {}{end}", literal(&Value::Object(fields))));
        lines.push("/**".into());
        lines.extend(doc_lines(&contract["userdoc"], ""));
        lines.push(DOCS_LINE.into());
        lines.push(" */".into());
        if format == Format::Cjs {
            lines.push(if name == "__proto__" {
                format!("Object.defineProperty(module.exports, '__proto__', {{ value: createContract({config}), enumerable: true, writable: true, configurable: true }});")
            } else {
                format!("module.exports.{name} = createContract({config});")
            });
        } else if binding.aliased {
            lines.push(format!("const {} = createContract({config});", binding.name));
            lines.push(format!("export {{ {} as {name} }};", binding.name));
        } else {
            lines.push(format!("export const {name} = createContract({config});"));
        }
        let export = if format == Format::Cjs { "module.exports." } else { "export const " };
        lines.push(if i == 0 && exports_artifacts {
            format!("{export}artifacts = {};", literal(artifacts))
        } else {
            String::new()
        });
    }
    lines.join("\n")
}

fn declarations(contracts: &Map<String, Value>, artifacts: &Value, bytecode: bool) -> String {
    let (exports_artifacts, bindings) = bind(contracts, &["_name", "_abi"]);
    let mut lines: Vec<String> = Vec::new();
    for ((name, contract), binding) in contracts.iter().zip(&bindings) {
        let (name_type, abi_type) = (&binding.locals[0], &binding.locals[1]);
        let abi = abi_entry(contract).1;
        let docs = doc_lines(&contract["userdoc"], "@notice ");
        let declaration = if binding.aliased {
            format!("declare const {}", binding.name)
        } else {
            format!("export const {name}")
        };
        if bytecode {
            let hex = |field| if object_code(contract, field).is_some() { "`0x${string}`" } else { "undefined" };
            let (code, deployed) = (hex("bytecode"), hex("deployedBytecode"));
            let label = if code == "undefined" && deployed == "undefined" { "no bytecode" } else { "with bytecode" };
            lines.push(format!("declare const {name_type}: {};", json!(name)));
            lines.push(format!("declare const {abi_type}: readonly {};", pretty(&abi)));
            lines.push("/**".into());
            lines.push(format!(" * {name} Contract ({label})"));
            lines.extend(docs);
            lines.push(DOCS_LINE.into());
            lines.push(" */".into());
            lines.push(format!("{declaration}: Contract<\n  typeof {name_type},\n  typeof {abi_type},\n  undefined,\n  {code},\n  {deployed},\n  undefined\n>;"));
        } else {
            lines.push(format!("declare const {abi_type}: readonly {abi};"));
            lines.push(format!("declare const {name_type}: {};", json!(name)));
            lines.push("/**".into());
            lines.push(format!(" * {name} Contract (no bytecode)"));
            lines.push(" * change file name or add file that ends in '.s.sol' extension if you wish to compile the bytecode".into());
            lines.push(DOCS_LINE.into());
            lines.extend(docs);
            lines.push(" */".into());
            lines.push(format!("{declaration}: Contract<typeof {name_type}, typeof {abi_type}, undefined, undefined, undefined, undefined>;"));
        }
        if binding.aliased {
            lines.push(format!("export {{ {} as {name} }};", binding.name));
        }
    }
    let artifacts = if exports_artifacts {
        format!("// solc artifacts of compilation\nexport declare const artifacts: {};\n", pretty(artifacts))
    } else {
        String::new()
    };
    format!("\n\t\t\t{}\n{artifacts}", lines.join("\n"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_signatures() {
        let slot = json!([{ "type": "uint64", "name": "from" }, { "type": "address[2]", "name": "pilots" }]);
        let item = json!({
            "type": "function", "name": "book", "stateMutability": "payable",
            "inputs": [{ "type": "tuple[][3]", "name": "plan", "components": slot }],
            "outputs": [{ "type": "bool", "name": "" }],
        });
        assert_eq!(signature(&item), "function book((uint64 from, address[2] pilots)[][3] plan) payable returns (bool)");
        let event = json!({ "type": "event", "name": "E", "inputs": [{ "type": "address", "name": "a", "indexed": true }] });
        assert_eq!(signature(&event), "event E(address indexed a)");
        assert_eq!(signature(&json!({ "type": "receive", "stateMutability": "payable" })), "receive() external payable");
    }

    #[test]
    fn aliases_reserved_names_without_collisions() {
        let contracts = json!({ "class": {}, "_class": {}, "_tevm_class": {}, "artifacts": {} });
        let (exports_artifacts, bindings) = bind(contracts.as_object().unwrap(), &["_"]);
        assert!(!exports_artifacts);
        let names: HashSet<_> = bindings.iter().flat_map(|b| b.locals.iter().chain([&b.name])).collect();
        assert_eq!(names.len(), 8);
        assert_eq!(bindings[0].name, "__tevm_class");
    }

    #[test]
    fn neutralises_proto_keys() {
        assert_eq!(literal(&json!({ "__proto__": 1 })), "{\n  ['__proto__']: 1\n}");
    }
}
