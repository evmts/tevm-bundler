//! JavaScript, TypeScript and declaration text for the contracts of one file. The text is
//! byte-identical to what `@tevm/runtime` generates from compiler output without bytecode.
use crate::json::{obj, quote, s, J};
use std::collections::HashSet;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Format {
    Mjs,
    Cjs,
    Ts,
    Dts,
    /// ABI and user documentation as JSON.
    Json,
}

impl Format {
    pub fn parse(s: &str) -> Option<Format> {
        Some(match s {
            "mjs" => Format::Mjs,
            "cjs" => Format::Cjs,
            "ts" => Format::Ts,
            "dts" => Format::Dts,
            "json" => Format::Json,
            _ => return None,
        })
    }
}

pub struct Artifact {
    pub name: String,
    pub abi: J,
    pub userdoc: J,
}

fn params(v: &J) -> String {
    let one = |p: &J| {
        let ty = p.get("type").map_or("", J::str);
        let mut o = match (ty.strip_prefix("tuple"), p.get("components")) {
            (Some(suffix), Some(c)) => format!("({}){suffix}", params(c)),
            _ => ty.to_owned(),
        };
        if p.get("indexed") == Some(&J::Bool(true)) {
            o += " indexed";
        }
        let name = p.get("name").map_or("", J::str);
        if !name.is_empty() {
            o = format!("{o} {name}");
        }
        o
    };
    v.items().iter().map(one).collect::<Vec<_>>().join(", ")
}

/// Human-readable signatures, as `abitype` prints them.
fn readable(abi: &J) -> J {
    let one = |x: &J| {
        let get = |k: &str| x.get(k).map_or("", J::str);
        let empty = J::Arr(vec![]);
        let inputs = params(x.get("inputs").unwrap_or(&empty));
        let (name, state) = (get("name"), get("stateMutability"));
        let payable = if state == "payable" { " payable" } else { "" };
        s(match get("type") {
            "function" => {
                let state = if state == "nonpayable" { String::new() } else { format!(" {state}") };
                let out = x.get("outputs").unwrap_or(&empty);
                let returns = if out.items().is_empty() { String::new() } else { format!(" returns ({})", params(out)) };
                format!("function {name}({inputs}){state}{returns}")
            }
            "event" => format!("event {name}({inputs})"),
            "error" => format!("error {name}({inputs})"),
            "constructor" => format!("constructor({inputs}){payable}"),
            "fallback" => format!("fallback() external{payable}"),
            _ => "receive() external payable".to_owned(),
        })
    };
    J::Arr(abi.items().iter().map(one).collect())
}

const UNDECLARABLE: &[&str] = &[
    "arguments", "await", "break", "case", "catch", "class", "const", "continue", "debugger", "default", "delete",
    "do", "else", "enum", "eval", "export", "extends", "false", "finally", "for", "function", "if", "implements",
    "import", "in", "instanceof", "interface", "let", "new", "null", "package", "private", "protected", "public",
    "return", "static", "super", "switch", "this", "throw", "true", "try", "typeof", "var", "void", "while", "with",
    "yield", "createContract", "Contract",
];

struct Names {
    binding: String,
    aliased: bool,
    locals: Vec<String>,
}

/// Collision-free names for the generated module's internal variables.
fn plan(names: &[&str], prefixes: &[&str]) -> (bool, Vec<Names>) {
    let exports = !names.contains(&"artifacts");
    let mut taken: HashSet<String> = ["createContract", "Contract"].map(String::from).into();
    if exports {
        taken.insert("artifacts".into());
    }
    taken.extend(names.iter().filter(|n| !UNDECLARABLE.contains(n)).map(|n| n.to_string()));
    let mut claim = |base: String| {
        let mut c = base;
        while !taken.insert(c.clone()) {
            c.insert(0, '_');
        }
        c
    };
    let bound: Vec<(bool, String)> = names
        .iter()
        .map(|n| {
            let aliased = UNDECLARABLE.contains(n);
            (aliased, if aliased { claim(format!("_tevm_{n}")) } else { n.to_string() })
        })
        .collect();
    let out = names.iter().zip(bound).map(|(n, (aliased, binding))| Names {
        binding,
        aliased,
        locals: prefixes.iter().map(|p| claim(format!("{p}{n}"))).collect(),
    });
    (exports, out.collect())
}

/// Pretty JSON as a JavaScript expression. A `__proto__` key must stay an ordinary property.
fn literal(v: &J) -> String {
    let t = v.pretty();
    if !t.contains("\"__proto__\":") {
        return t;
    }
    let line = |l: &str| {
        let body = l.trim_start();
        match body.strip_prefix("\"__proto__\":") {
            Some(rest) => format!("{}['__proto__']:{rest}", &l[..l.len() - body.len()]),
            None => l.to_owned(),
        }
    };
    t.split('\n').map(line).collect::<Vec<_>>().join("\n")
}

fn comment(v: &str) -> String {
    v.replace("*/", "*\\/").replace("\r\n", "\n").replace('\n', "\n * ")
}

fn properties(userdoc: &J) -> Vec<String> {
    let Some(J::Obj(m)) = userdoc.get("methods") else { return vec![] };
    let one = |(k, v): &(String, J)| {
        format!(" * @property {} {}", comment(k), comment(v.get("notice").map_or("", J::str)))
    };
    m.iter().map(one).collect()
}

fn anonymous(abi: &J) -> bool {
    abi.items().iter().any(|x| x.get("anonymous") == Some(&J::Bool(true)))
}

fn artifacts(v: &[Artifact]) -> J {
    let one = |a: &Artifact| {
        let body = obj([("contractName", s(&a.name)), ("abi", a.abi.clone()), ("userdoc", a.userdoc.clone())]);
        (a.name.clone(), body)
    };
    J::Obj(v.iter().map(one).collect())
}

const DOCS: &str = " * @see [contract docs](https://tevm.sh/learn/contracts/) for more documentation";

pub fn module(v: &[Artifact], format: Format, package: &str) -> String {
    let names: Vec<&str> = v.iter().map(|a| a.name.as_str()).collect();
    match format {
        Format::Json => {
            let one = |a: &Artifact| (a.name.clone(), obj([("abi", a.abi.clone()), ("userdoc", a.userdoc.clone())]));
            return J::Obj(v.iter().map(one).collect()).compact();
        }
        Format::Dts => return declarations(v, &names, package),
        _ => {}
    }
    let (exports, plan) = plan(&names, &["_"]);
    let mut o = vec![match format {
        Format::Cjs => format!("const {{ createContract }} = require('{package}')"),
        _ => format!("import {{ createContract }} from '{package}'"),
    }];
    for (i, (a, n)) in v.iter().zip(&plan).enumerate() {
        let config = &n.locals[0];
        let abi = if anonymous(&a.abi) { ("abi", a.abi.clone()) } else { ("humanReadableAbi", readable(&a.abi)) };
        let value = literal(&obj([("name", s(&a.name)), abi]));
        let end = if format == Format::Ts { " as const" } else { ";" };
        o.push(format!("const {config} = {value}{end}"));
        o.push("/**".into());
        if let Some(n) = a.userdoc.get("notice") {
            o.push(format!(" * {}", comment(n.str())));
        }
        o.extend(properties(&a.userdoc));
        o.push(DOCS.into());
        o.push(" */".into());
        let name = &a.name;
        if format == Format::Cjs {
            o.push(if name == "__proto__" {
                format!("Object.defineProperty(module.exports, '__proto__', {{ value: createContract({config}), enumerable: true, writable: true, configurable: true }});")
            } else {
                format!("module.exports.{name} = createContract({config});")
            });
        } else if n.aliased {
            o.push(format!("const {} = createContract({config});", n.binding));
            o.push(format!("export {{ {} as {name} }};", n.binding));
        } else {
            o.push(format!("export const {name} = createContract({config});"));
        }
        o.push(if i > 0 || !exports {
            String::new()
        } else if format == Format::Cjs {
            format!("module.exports.artifacts = {};", literal(&artifacts(v)))
        } else {
            format!("export const artifacts = {};", literal(&artifacts(v)))
        });
    }
    o.join("\n")
}

fn declarations(v: &[Artifact], names: &[&str], package: &str) -> String {
    let (exports, plan) = plan(names, &["_name", "_abi"]);
    let mut o: Vec<String> = vec![];
    for (a, n) in v.iter().zip(&plan) {
        let (name_type, abi_type) = (&n.locals[0], &n.locals[1]);
        let abi = if anonymous(&a.abi) { a.abi.compact() } else { readable(&a.abi).compact() };
        let mut quoted = String::new();
        quote(&a.name, &mut quoted);
        o.push(format!("declare const {abi_type}: readonly {abi};"));
        o.push(format!("declare const {name_type}: {quoted};"));
        o.push("/**".into());
        o.push(format!(" * {} Contract (no bytecode)", a.name));
        o.push(" * change file name or add file that ends in '.s.sol' extension if you wish to compile the bytecode".into());
        o.push(DOCS.into());
        if let Some(n) = a.userdoc.get("notice") {
            o.push(format!(" * @notice {}", comment(n.str())));
        }
        o.extend(properties(&a.userdoc));
        o.push(" */".into());
        let declare = if n.aliased { format!("declare const {}", n.binding) } else { format!("export const {}", a.name) };
        o.push(format!(
            "{declare}: Contract<typeof {name_type}, typeof {abi_type}, undefined, undefined, undefined, undefined>;"
        ));
        if n.aliased {
            o.push(format!("export {{ {} as {} }};", n.binding, a.name));
        }
    }
    let tail = if exports {
        format!("// solc artifacts of compilation\nexport declare const artifacts: {};\n", artifacts(v).pretty())
    } else {
        String::new()
    };
    format!("import type {{ Contract }} from '{package}'\n\n\t\t\t{}\n{tail}", o.join("\n"))
}
