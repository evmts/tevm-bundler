//! Writes the virtual TypeScript module that stands in for a `.sol` file.
//!
//! Every ABI member is an explicit property with real parameter names and NatSpec, so
//! TypeScript never parses signature strings at the type level. Members inherited from
//! another file are picked from that file's module, which keeps "go to definition" pointing
//! at the declaration that actually runs.

use crate::abi::{AbiParam, Class, Entry, Interface, Resolver};
use crate::json::quoted;
use crate::lex::Span;
use crate::syntax::{ContractKind, Mutability};
use crate::world::{ContractId, FileId, Scope, World};
use std::collections::BTreeMap;
use std::fmt::Write;
use std::path::Path;

/// Hover, definitions, references, highlights, call hierarchy, symbols and code lens.
/// Rename and edits stay off: TypeScript cannot rename the uses inside Solidity.
const FEATURES: usize = 1 | 8 | 16 | 32 | 64 | 128 | 512 | 262_144 | 524_288;

const PRELUDE: &str = "
type $Hex = `0x${string}`
type $Address<A> = A extends undefined ? {} : { address: A; to: A }
type $Code<C> = C extends undefined ? {} : { code: C }
type $Tuple<T, N extends number, R extends readonly T[] = readonly []> = R['length'] extends N ? R : $Tuple<T, N, readonly [...R, T]>
type $Info<N extends string, H extends string, F> = { functionName: N; humanReadableAbi: [H]; abi: readonly [F] }
type $Action<N extends string, H extends string, F, E> = { functionName: N; humanReadableAbi: [H]; abi: readonly [F, ...(F | E)[]] }
";

pub struct Module {
    pub text: String,
    /// `[virtualStart, virtualLength, originalStart, originalLength, kind, features]`
    pub mappings: Vec<[usize; 6]>,
    /// Diagnostics in the original file.
    pub problems: Vec<(Span, String)>,
}

#[derive(Default)]
struct Out {
    text: String,
    mappings: Vec<[usize; 6]>,
}

impl Out {
    fn push(&mut self, text: &str) {
        self.text.push_str(text);
    }

    fn mapped(&mut self, name: &str, original: Span) {
        if original.end - original.start == name.len() {
            self.mappings.push([self.text.len(), name.len(), original.start, name.len(), 0, FEATURES]);
        }
        self.push(name);
    }
}

macro_rules! put {
    ($out:expr, $($arg:tt)*) => {{ let _ = write!($out.text, $($arg)*); }};
}

/// Names that a module cannot bind with `export const`.
fn needs_alias(name: &str) -> bool {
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
    ];
    RESERVED.contains(&name)
}

/// Name of a helper type exported next to contract `name`. Solidity allows `$` in names, so a
/// contract may already own the obvious choice. Other files compute the same answer.
fn helper(world: &World, id: ContractId, suffix: &str) -> String {
    let contracts = &world.unit(id.0).contracts;
    let mut helper = format!("{}${suffix}", world.contract(id).name.name);
    while contracts.iter().any(|c| c.name.name == helper) {
        helper.push('$');
    }
    helper
}

fn primitive(ty: &str) -> &'static str {
    let bits = |prefix: &str| ty.strip_prefix(prefix).and_then(|n| n.parse::<u32>().ok());
    match ty {
        "bool" => "boolean",
        "string" => "string",
        _ => match bits("uint").or_else(|| bits("int")) {
            Some(bits) if bits <= 48 => "number",
            Some(_) => "bigint",
            None => "$Hex",
        },
    }
}

/// TypeScript type of an ABI value, following abitype's default configuration.
fn value_type(param: &AbiParam) -> String {
    let (base, mut suffix) = param.ty.split_at(param.ty.find('[').unwrap_or(param.ty.len()));
    let mut out = if base == "tuple" {
        let named = param.components.iter().all(|c| !c.name.is_empty());
        let fields: Vec<_> = param
            .components
            .iter()
            .map(|c| if named { format!("{}: {}", c.name, value_type(c)) } else { value_type(c) })
            .collect();
        if named {
            format!("{{ {} }}", fields.join("; "))
        } else {
            format!("readonly [{}]", fields.join(", "))
        }
    } else if param.internal.starts_with("enum ") {
        "number".to_owned()
    } else {
        primitive(base).to_owned()
    };
    while let Some((size, rest)) = suffix.strip_prefix('[').and_then(|s| s.split_once(']')) {
        out = match size.parse::<u32>() {
            Ok(size @ 1..=99) => format!("$Tuple<{out}, {size}>"),
            _ => format!("readonly ({out})[]"),
        };
        suffix = rest;
    }
    out
}

fn is_binding(name: &str) -> bool {
    !name.is_empty() && !needs_alias(name)
}

/// `to: $Hex, value: bigint`
fn arguments(inputs: &[AbiParam]) -> String {
    let distinct = |name: &str| inputs.iter().filter(|p| p.name == name).count() == 1;
    let list: Vec<_> = inputs
        .iter()
        .enumerate()
        .map(|(index, p)| {
            if is_binding(&p.name) && distinct(&p.name) {
                format!("{}: {}", p.name, value_type(p))
            } else {
                format!("arg{index}: {}", value_type(p))
            }
        })
        .collect();
    list.join(", ")
}

/// The value `parseAbi` returns for a parameter, as a type literal.
fn param_literal(param: &AbiParam, out: &mut String) {
    let _ = write!(out, "{{ readonly type: '{}'", param.ty);
    if !param.name.is_empty() {
        let _ = write!(out, "; readonly name: '{}'", param.name);
    }
    if param.indexed {
        out.push_str("; readonly indexed: true");
    }
    if param.ty.starts_with("tuple") {
        out.push_str("; readonly components: ");
        params_literal(&param.components, out);
    }
    out.push_str(" }");
}

fn params_literal(params: &[AbiParam], out: &mut String) {
    out.push_str("readonly [");
    for (index, param) in params.iter().enumerate() {
        if index > 0 {
            out.push_str(", ");
        }
        param_literal(param, out);
    }
    out.push(']');
}

fn entry_literal(entry: &Entry) -> String {
    let mut out = format!("{{ readonly type: '{}'", entry.class.as_str());
    if !entry.name.is_empty() {
        let _ = write!(out, "; readonly name: '{}'", entry.name);
    }
    if entry.anonymous {
        out.push_str("; readonly anonymous: true");
    }
    if !matches!(entry.class, Class::Error | Class::Event) {
        let _ = write!(out, "; readonly stateMutability: '{}'", entry.mutability.as_str());
    }
    if !matches!(entry.class, Class::Fallback | Class::Receive) {
        out.push_str("; readonly inputs: ");
        params_literal(&entry.inputs, &mut out);
    }
    if entry.class == Class::Function {
        out.push_str("; readonly outputs: ");
        params_literal(&entry.outputs, &mut out);
    }
    out.push_str(" }");
    out
}

fn human_params(params: &[AbiParam]) -> String {
    let list: Vec<_> = params
        .iter()
        .map(|p| {
            let mut text = match p.ty.strip_prefix("tuple") {
                Some(suffix) => format!("({}){suffix}", human_params(&p.components)),
                None => p.ty.clone(),
            };
            if p.indexed {
                text.push_str(" indexed");
            }
            if !p.name.is_empty() {
                text.push(' ');
                text.push_str(&p.name);
            }
            text
        })
        .collect();
    list.join(", ")
}

/// The signature `@tevm/runtime` writes for an entry (abitype's `formatAbiItem`).
pub fn human(entry: &Entry) -> String {
    let inputs = human_params(&entry.inputs);
    let payable = if entry.mutability == Mutability::Payable { " payable" } else { "" };
    match entry.class {
        Class::Constructor => format!("constructor({inputs}){payable}"),
        Class::Fallback => format!("fallback() external{payable}"),
        Class::Receive => "receive() external payable".to_owned(),
        Class::Error => format!("error {}({inputs})", entry.name),
        Class::Event => format!("event {}({inputs})", entry.name),
        Class::Function => {
            let mut out = format!("function {}({inputs})", entry.name);
            if entry.mutability != Mutability::Nonpayable {
                out.push(' ');
                out.push_str(entry.mutability.as_str());
            }
            if !entry.outputs.is_empty() {
                let _ = write!(out, " returns ({})", human_params(&entry.outputs));
            }
            out
        }
    }
}

fn solc_params(params: &[AbiParam], event: bool, out: &mut String) {
    out.push('[');
    for (index, p) in params.iter().enumerate() {
        if index > 0 {
            out.push(',');
        }
        out.push('{');
        if p.ty.starts_with("tuple") {
            out.push_str("\"components\":");
            solc_params(&p.components, false, out);
            out.push(',');
        }
        if event {
            let _ = write!(out, "\"indexed\":{},", p.indexed);
        }
        let _ = write!(
            out,
            "\"internalType\":{},\"name\":{},\"type\":{}",
            quoted(&p.internal),
            quoted(&p.name),
            quoted(&p.ty)
        );
        out.push('}');
    }
    out.push(']');
}

/// The JSON ABI as solc prints it.
pub fn solc_abi(interface: &Interface) -> String {
    let mut out = String::from("[");
    for (index, entry) in interface.entries.iter().enumerate() {
        if index > 0 {
            out.push(',');
        }
        out.push('{');
        if entry.class == Class::Event {
            let _ = write!(out, "\"anonymous\":{},", entry.anonymous);
        }
        if !matches!(entry.class, Class::Fallback | Class::Receive) {
            out.push_str("\"inputs\":");
            solc_params(&entry.inputs, entry.class == Class::Event, &mut out);
            out.push(',');
        }
        if !entry.name.is_empty() {
            let _ = write!(out, "\"name\":{},", quoted(&entry.name));
        }
        if entry.class == Class::Function {
            out.push_str("\"outputs\":");
            solc_params(&entry.outputs, false, &mut out);
            out.push(',');
        }
        if !matches!(entry.class, Class::Error | Class::Event) {
            let _ = write!(out, "\"stateMutability\":\"{}\",", entry.mutability.as_str());
        }
        let _ = write!(out, "\"type\":\"{}\"}}", entry.class.as_str());
    }
    out.push(']');
    out
}

/// Splits NatSpec into (tag, text) sections. Untagged text is a notice.
fn natspec(doc: &str) -> Vec<(&str, String)> {
    let mut sections: Vec<(&str, String)> = Vec::new();
    for line in doc.lines().map(str::trim) {
        if let Some(rest) = line.strip_prefix('@') {
            let (tag, text) = rest.split_once(char::is_whitespace).unwrap_or((rest, ""));
            sections.push((tag, text.trim().to_owned()));
        } else if let Some((_, text)) = sections.last_mut() {
            text.push('\n');
            text.push_str(line);
        } else if !line.is_empty() {
            sections.push(("notice", line.to_owned()));
        }
    }
    sections
}

/// Documentation of an entry. As in solc, an undocumented function and `@inheritdoc` take the
/// text of the function they override.
fn inherited_doc(resolver: &Resolver, entry: &Entry) -> Option<String> {
    let base = match &entry.doc {
        Some(doc) => match natspec(doc).into_iter().find(|(tag, _)| *tag == "inheritdoc") {
            Some((_, name)) => Some(name),
            None => return Some(doc.clone()),
        },
        None => None,
    };
    let world = resolver.world;
    let types = |inputs: &[AbiParam]| inputs.iter().map(crate::abi::canonical).collect::<Vec<_>>();
    let wanted = types(&entry.inputs);
    for id in world.linearize(entry.origin.contract_id()?).iter().skip(1) {
        let contract = world.contract(*id);
        if base.as_ref().is_some_and(|name| name.rsplit('.').next() != Some(contract.name.name.as_str())) {
            continue;
        }
        for f in contract.items.functions.iter().filter(|f| f.name.name == entry.name && f.doc.is_some()) {
            let inputs: Result<Vec<_>, _> =
                f.params.iter().map(|p| resolver.param(Scope::from(*id), &p.ty, &p.name, 0)).collect();
            if inputs.is_ok_and(|inputs| types(&inputs) == wanted) {
                let inherited = Entry { doc: f.doc.clone(), origin: Scope::from(*id), ..entry.clone() };
                return inherited_doc(resolver, &inherited);
            }
        }
    }
    None
}

fn write_doc(out: &mut Out, indent: &str, signature: Option<&str>, doc: Option<&str>) {
    let mut lines: Vec<String> = Vec::new();
    if let Some(signature) = signature {
        lines.extend(["```solidity".to_owned(), signature.to_owned(), "```".to_owned()]);
    }
    let sections = doc.map(natspec).unwrap_or_default();
    for wanted in ["title", "notice", "dev", "param", "return"] {
        for (tag, text) in sections.iter().filter(|(tag, _)| *tag == wanted) {
            let text = match *tag {
                "dev" => format!("@remarks {text}"),
                "param" => {
                    let (name, text) = text.split_once(char::is_whitespace).unwrap_or((text, ""));
                    format!("@param {name} - {}", text.trim())
                }
                "return" => format!("@returns {text}"),
                _ => {
                    if !lines.is_empty() {
                        lines.push(String::new());
                    }
                    text.clone()
                }
            };
            lines.extend(text.lines().map(str::to_owned));
        }
    }
    if lines.is_empty() {
        return;
    }
    put!(out, "{indent}/**\n");
    for line in lines {
        put!(out, "{indent} * {}\n", line.replace("*/", "*\u{200b}/"));
    }
    put!(out, "{indent} */\n");
}

/// `./`-relative import specifier between two absolute paths.
fn specifier(from: &Path, to: &Path) -> String {
    let base: Vec<_> = from.parent().map(|p| p.components().collect()).unwrap_or_default();
    let target: Vec<_> = to.components().collect();
    let shared = base.iter().zip(&target).take_while(|(a, b)| a == b).count();
    let mut out = String::from("./");
    out.push_str(&"../".repeat(base.len() - shared));
    let rest: Vec<_> = target[shared..].iter().map(|c| c.as_os_str().to_string_lossy()).collect();
    out.push_str(&rest.join("/"));
    out
}

pub struct Options<'a> {
    pub package: &'a str,
    pub bytecode: bool,
    /// Leaves out `@ts-nocheck`, so that tests can type-check the module itself.
    pub check: bool,
}

pub fn module(world: &World, file: FileId, options: &Options) -> Module {
    let resolver = Resolver { world };
    let unit = world.unit(file);
    let mut out = Out::default();
    let mut problems = unit.problems.clone();
    for (span, path) in world.unresolved(file) {
        problems.push((span, format!("Cannot resolve import '{path}'")));
    }
    if !options.check {
        out.push("// @ts-nocheck\n");
    }
    put!(out, "import type {{ EventActionCreator as $Events }} from '{}'\n", options.package);
    let contracts: Vec<_> = (0..unit.contracts.len())
        .map(|index| ContractId(file, index))
        // A repeated name is a half-finished edit. The first declaration wins.
        .filter(|id| {
            let name = &world.contract(*id).name.name;
            unit.contracts.iter().position(|c| c.name.name == *name) == Some(id.1)
        })
        .collect();
    let interfaces: Vec<_> = contracts.iter().map(|id| resolver.interface(*id)).collect();
    let mut imports: BTreeMap<FileId, usize> = BTreeMap::new();
    for entry in interfaces.iter().flat_map(|i| i.entries.iter()) {
        if entry.origin.file != file {
            let next = imports.len();
            imports.entry(entry.origin.file).or_insert(next);
        }
    }
    for (target, index) in &imports {
        put!(out, "import type * as $m{index} from {}\n", quoted(&specifier(world.path(file), world.path(*target))));
    }
    out.push(PRELUDE);
    for (id, interface) in contracts.iter().zip(&interfaces) {
        for (scope, span, message) in &interface.problems {
            if scope.file == file && !problems.iter().any(|p| p.0 == *span) {
                problems.push((*span, message.clone()));
            }
        }
        for (span, name, base) in world.bases(*id) {
            if base.is_none() {
                problems.push((span, format!("Cannot find base contract '{name}'")));
            }
        }
        contract(&resolver, *id, interface, &imports, options, &mut out);
    }
    if !contracts.iter().any(|id| world.contract(*id).name.name == "artifacts") {
        out.push("\n/** solc artifacts of the compilation */\nexport declare const artifacts: {\n");
        for (id, interface) in contracts.iter().zip(&interfaces) {
            let name = quoted(&world.contract(*id).name.name);
            put!(
                out,
                "\t{name}: {{ contractName: {name}; abi: {}; userdoc: {{ kind?: string; version?: number; notice?: string; methods?: {{ [signature: string]: {{ notice?: string }} }} }}; evm: {{ bytecode: {{ object: string }}; deployedBytecode: {{ object: string }} }} }}\n",
                solc_abi(interface)
            );
        }
        out.push("}\n");
    }
    problems.sort_by_key(|(span, _)| span.start);
    Module { text: out.text, mappings: out.mappings, problems }
}

fn contract(
    resolver: &Resolver,
    id: ContractId,
    interface: &Interface,
    imports: &BTreeMap<FileId, usize>,
    options: &Options,
    out: &mut Out,
) {
    let world = resolver.world;
    let source = world.contract(id);
    let name = &source.name.name;
    let entries = &interface.entries;
    let abi = helper(world, id, "Abi");
    let signatures = helper(world, id, "Signatures");
    let errors = helper(world, id, "Errors");
    let ty = helper(world, id, "Contract");
    put!(out, "\ntype {abi} = readonly [\n");
    for entry in entries {
        put!(out, "\t{},\n", entry_literal(entry));
    }
    put!(out, "]\ntype {signatures} = readonly [\n");
    for entry in entries {
        put!(out, "\t{},\n", quoted(&human(entry)));
    }
    let indexes: Vec<_> = entries
        .iter()
        .enumerate()
        .filter(|(_, e)| e.class == Class::Error)
        .map(|(i, _)| format!("{abi}[{i}]"))
        .collect();
    put!(out, "]\ntype {errors} = {}\n", if indexes.is_empty() { "never".to_owned() } else { indexes.join(" | ") });

    let groups = ["Read", "Write", "Events"];
    let names = groups.map(|group| helper(world, id, group));
    for (group, helper_name) in groups.iter().zip(&names) {
        let belongs = |entry: &Entry| match entry.class {
            Class::Function => {
                let read = matches!(entry.mutability, Mutability::Pure | Mutability::View);
                *group == if read { "Read" } else { "Write" }
            }
            Class::Event => *group == "Events",
            _ => false,
        };
        // Overloads share one property, so group entries by name.
        let mut members: BTreeMap<&str, Vec<usize>> = BTreeMap::new();
        for (index, entry) in entries.iter().enumerate().filter(|(_, e)| belongs(e)) {
            members.entry(&entry.name).or_default().push(index);
        }
        let mut picks: BTreeMap<ContractId, Vec<&str>> = BTreeMap::new();
        members.retain(|member, indexes| {
            let origin = entries[indexes[0]].origin.contract_id();
            let inherited =
                origin.filter(|o| *o != id && indexes.iter().all(|i| entries[*i].origin.contract_id() == Some(*o)));
            // Pick only when the declaring contract exposes exactly these overloads.
            let same = inherited.filter(|o| {
                let theirs = resolver.interface(*o);
                theirs.entries.iter().filter(|e| belongs(e) && e.name == **member).count() == indexes.len()
            });
            if let Some(origin) = same {
                picks.entry(origin).or_default().push(member);
            }
            same.is_none()
        });
        let extends: Vec<_> = picks
            .iter()
            .map(|(origin, members)| {
                let module = imports.get(&origin.0).map_or(String::new(), |index| format!("$m{index}."));
                let keys: Vec<_> = members.iter().map(|m| format!("'{m}'")).collect();
                format!("Pick<{module}{}<A, C, E>, {}>", helper(world, *origin, group), keys.join(" | "))
            })
            .collect();
        let extends = if extends.is_empty() { String::new() } else { format!(" extends {}", extends.join(", ")) };
        put!(out, "export interface {helper_name}<A, C, E>{extends} {{\n");
        for (member, indexes) in &members {
            let first = &entries[indexes[0]];
            let text: Vec<_> = indexes.iter().map(|i| human(&entries[*i])).collect();
            write_doc(out, "\t", Some(&text.join("\n")), inherited_doc(resolver, first).as_deref());
            out.push("\t");
            // Only this file's text can be mapped. An event or error from elsewhere has no span here.
            if first.origin.contract_id() == Some(id) {
                out.mapped(member, first.span);
            } else {
                out.push(member);
            }
            let union = |of: &str| indexes.iter().map(|i| format!("{of}[{i}]")).collect::<Vec<_>>().join(" | ");
            if *group == "Events" {
                let items: Vec<_> = indexes.iter().map(|i| format!("{abi}[{i}]")).collect();
                put!(
                    out,
                    ": $Events<readonly [{}], undefined, undefined, Extract<A, $Hex | undefined>>['{member}']\n",
                    items.join(", ")
                );
                continue;
            }
            let (human, item) = (union(&signatures), union(&abi));
            let calls: Vec<_> = indexes
                .iter()
                .map(|i| {
                    let arguments = arguments(&entries[*i].inputs);
                    let args =
                        if arguments.is_empty() { String::new() } else { format!(" & {{ args: [{arguments}] }}") };
                    format!("(({arguments}) => $Action<'{member}', {human}, {item}, E>{args} & $Code<C> & $Address<A>)")
                })
                .collect();
            put!(out, ": {} & $Info<'{member}', {human}, {item}> & $Code<C> & $Address<A>\n", calls.join(" & "));
        }
        out.push("}\n");
    }

    let inputs = entries.iter().find(|e| e.class == Class::Constructor).map_or(&[][..], |e| &e.inputs);
    let parameters = arguments(inputs);
    let args = if inputs.is_empty() { String::new() } else { format!("; args: readonly [{parameters}]") };
    let deployable = matches!(source.kind, ContractKind::Contract | ContractKind::Library);
    let bytecode = if options.bytecode && deployable { "$Hex" } else { "undefined" };
    let [read, write, events] = names;
    put!(
        out,
        "export interface {ty}<A extends $Hex | undefined = undefined, C extends $Hex | undefined = undefined> {{
\taddress: A
\tname?: {quoted}
\tabi: {abi}
\thumanReadableAbi: {signatures}
\tcode: C
\tbytecode: {bytecode}
\tdeployedBytecode: {bytecode}
\tread: {read}<A, C, {errors}>
\twrite: {write}<A, C, {errors}>
\tevents: {events}<A, C, {errors}>
\t/** Builds the parameters that deploy the contract. */
\tdeploy: ({parameters}) => {{ abi: {abi}; bytecode: $Hex{args} }}
\t/** Returns the contract bound to an address. */
\twithAddress: <T extends $Hex>(address: T) => {ty}<T, C>
\t/** Returns the contract with different code. */
\twithCode: (encodedBytecode: $Hex) => {ty}<A, $Hex>
}}\n",
        quoted = quoted(name),
    );
    write_doc(out, "", None, source.doc.as_deref());
    if needs_alias(name) {
        put!(out, "declare const $_{name}: {ty}\nexport {{ $_{name} as ");
        out.mapped(name, source.name.span);
        out.push(" }\n");
    } else {
        out.push("export declare const ");
        out.mapped(name, source.name.span);
        put!(out, ": {ty}\n");
    }
}
