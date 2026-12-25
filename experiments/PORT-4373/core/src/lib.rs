//! Solidity source to typed JavaScript modules without running a compiler.
//!
//! A [`Session`] is told about files on demand, so the same code runs natively and as
//! WebAssembly and never touches the file system itself.
#![deny(unsafe_code)]

pub mod abi;
pub mod ast;
pub mod emit;
pub mod json;
pub mod lexer;
pub mod parser;
pub mod sema;
pub mod version;
pub mod walk;
pub mod wasm;

use emit::{Artifact, Format};
use parser::{Interner, Parser};
use sema::{Ref, Sema, Unit, RK};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::rc::Rc;
use version::{admits, Version};

pub struct Options {
    /// Import prefix and replacement, as in `remappings.txt`.
    pub remappings: Vec<(String, String)>,
    /// Directories searched after `node_modules`.
    pub libs: Vec<String>,
    pub format: Format,
    pub package: String,
    /// The compiler whose output is reproduced.
    pub solc: Version,
    /// Accept files whose version pragma excludes `solc`. The compiler rejects them.
    pub any_pragma: bool,
}

impl Default for Options {
    fn default() -> Self {
        Options {
            remappings: vec![],
            libs: vec![],
            format: Format::Mjs,
            package: "@tevm/contract".into(),
            solc: [0, 8, 39],
            any_pragma: false,
        }
    }
}

struct Parsed {
    src: Rc<str>,
    ast: Result<Rc<ast::File>, String>,
}

/// Result for one requested file.
pub struct Output {
    /// Module text, or why the file needs the compiler.
    pub code: Result<String, String>,
    /// The file and everything it imports, in path order.
    pub inputs: Vec<String>,
    /// Importing file, import text and resolved path of every import that is not relative.
    pub links: Vec<[String; 3]>,
}

#[derive(Default)]
pub struct Session {
    pub options: Options,
    names: Option<Interner>,
    /// Content by path. None when the path does not exist.
    files: HashMap<String, Option<Rc<Parsed>>>,
}

/// Joins and normalizes an absolute path. `..` at the root is ignored.
fn normalize(p: &str) -> String {
    let p = p.replace('\\', "/");
    let mut out: Vec<&str> = vec![];
    for part in p.split('/') {
        match part {
            "" | "." => {}
            ".." => drop(out.pop()),
            x => out.push(x),
        }
    }
    format!("/{}", out.join("/"))
}

fn parent(p: &str) -> &str {
    p.rfind('/').map_or("", |i| &p[..i])
}

enum Found {
    At(String),
    /// Must learn whether this path exists first.
    Ask(String),
    Fail(String),
}

impl Session {
    pub fn new(options: Options) -> Self {
        Session { options, ..Default::default() }
    }

    /// Supplies a file, replacing earlier content. `None` says that it does not exist.
    pub fn provide(&mut self, path: &str, src: Option<&str>) {
        if let (Some(src), Some(Some(old))) = (src, self.files.get(path)) {
            if &*old.src == src {
                return;
            }
        }
        let names = self.names.get_or_insert_with(Interner::new);
        let parsed = src.map(|src| {
            let src: Rc<str> = src.strip_prefix('\u{feff}').unwrap_or(src).into();
            let ast = Parser::new(src.as_bytes(), 0, names).file().map(Rc::new);
            Rc::new(Parsed { src, ast })
        });
        self.files.insert(path.to_owned(), parsed);
    }

    /// Follows the import rules of `@tevm/resolutions`: the longest remapping prefix wins, a
    /// remapped path stays inside its target, then relative paths, then `node_modules`
    /// upwards, then library directories.
    fn resolve(&self, from: &str, import: &str) -> Found {
        let mut maps: Vec<_> = self.options.remappings.iter().filter(|(k, _)| import.starts_with(k.as_str())).collect();
        maps.sort_by_key(|(k, _)| std::cmp::Reverse(k.len()));
        if let Some((key, value)) = maps.first() {
            let rest = &import[key.len()..];
            let target = normalize(&format!("{value}{rest}"));
            let root = normalize(value);
            let inside = target == root || target.starts_with(&format!("{}/", root.trim_end_matches('/')));
            let directory = value.ends_with(['/', '\\']) || rest.starts_with(['/', '\\']);
            return if inside || (!directory && target.starts_with(&root)) {
                Found::At(target)
            } else {
                Found::Fail(format!("import `{import}` escapes remapping target `{value}`"))
            };
        }
        if import.starts_with('.') {
            return Found::At(normalize(&format!("{}/{import}", parent(from))));
        }
        if import.starts_with('/') {
            return Found::At(normalize(import));
        }
        let mut dirs = vec![];
        let mut dir = parent(from);
        loop {
            dirs.push(format!("{dir}/node_modules"));
            if dir.is_empty() {
                break;
            }
            dir = parent(dir);
        }
        for d in dirs.iter().chain(&self.options.libs) {
            let path = normalize(&format!("{d}/{import}"));
            match self.files.get(&path) {
                Some(Some(_)) => return Found::At(path),
                Some(None) => {}
                None => return Found::Ask(path),
            }
        }
        Found::Fail(format!("cannot find import `{import}`"))
    }

    /// Paths whose content is needed next. Call [`Session::provide`] for each, and repeat
    /// until this is empty.
    pub fn wanted(&self, entries: &[String]) -> Vec<String> {
        let mut seen: HashSet<String> = HashSet::new();
        let mut want = vec![];
        let mut stack: Vec<String> = entries.to_vec();
        while let Some(p) = stack.pop() {
            if !seen.insert(p.clone()) {
                continue;
            }
            match self.files.get(&p) {
                None => want.push(p),
                Some(Some(f)) => {
                    for i in f.ast.iter().flat_map(|a| &a.imports) {
                        match self.resolve(&p, &i.path) {
                            Found::At(q) => stack.push(q),
                            Found::Ask(q) => want.push(q),
                            Found::Fail(_) => {}
                        }
                    }
                }
                Some(None) => {}
            }
        }
        want.sort();
        want.dedup();
        want
    }

    /// Why the configured compiler would refuse this file because of its version pragma.
    fn excluded(&self, path: &str, a: &ast::File) -> Option<String> {
        let v = self.options.solc;
        if v[..2] != [0, 8] {
            return Some("only solc 0.8 is reproduced".into());
        }
        if self.options.any_pragma {
            return None;
        }
        let src = &self.files.get(path)?.as_ref()?.src;
        if a.pragmas.is_empty() {
            return Some("no version pragma".into());
        }
        a.pragmas.iter().find_map(|(s, e)| {
            let text = src.get(*s as usize..*e as usize)?.trim();
            (admits(text, v) != Some(true)).then(|| format!("`{text}` does not admit solc {}.{}.{}", v[0], v[1], v[2]))
        })
    }

    /// Files reachable from an entry, or why the graph is incomplete.
    fn graph(&self, entry: &str) -> (Vec<String>, Option<String>) {
        let mut seen: HashSet<String> = HashSet::new();
        let mut problem = None;
        let mut stack = vec![entry.to_owned()];
        while let Some(p) = stack.pop() {
            if !seen.insert(p.clone()) {
                continue;
            }
            match self.files.get(&p).and_then(|f| f.as_ref()).map(|f| &f.ast) {
                None => drop(problem.get_or_insert(format!("cannot read {p}"))),
                Some(Err(e)) => drop(problem.get_or_insert(format!("{p}: {e}"))),
                Some(Ok(a)) => {
                    if let Some(e) = self.excluded(&p, a) {
                        problem.get_or_insert(format!("{p}: {e}"));
                    }
                    for i in &a.imports {
                        match self.resolve(&p, &i.path) {
                            Found::At(q) => stack.push(q),
                            Found::Ask(q) => drop(problem.get_or_insert(format!("not loaded: {q}"))),
                            Found::Fail(e) => drop(problem.get_or_insert(format!("{p}: {e}"))),
                        }
                    }
                }
            }
        }
        let mut v: Vec<String> = seen.into_iter().collect();
        v.sort();
        (v, problem)
    }

    /// Generates a module for each entry. All files must have been provided.
    pub fn run(&mut self, entries: &[String]) -> BTreeMap<String, Output> {
        let graphs: Vec<_> = entries.iter().map(|e| self.graph(e)).collect();
        let mut paths: Vec<&String> = graphs.iter().filter(|g| g.1.is_none()).flat_map(|g| &g.0).collect();
        paths.sort();
        paths.dedup();
        let index: HashMap<&str, u32> = paths.iter().enumerate().map(|(i, p)| (p.as_str(), i as u32)).collect();
        let mut units = vec![];
        for p in &paths {
            let Some(Some(f)) = self.files.get(p.as_str()) else { continue };
            let Ok(ast) = &f.ast else { continue };
            let imports = ast.imports.iter().map(|i| match self.resolve(p, &i.path) {
                Found::At(q) => index[q.as_str()],
                _ => 0,
            });
            units.push(Unit { path: p.as_str().into(), src: f.src.clone(), imports: imports.collect(), ast: ast.clone() });
        }
        let mut names = self.names.take().unwrap_or_else(Interner::new);
        let mut out = BTreeMap::new();
        {
            let sema = Sema::new(&units, &mut names);
            let abi = abi::Abi::new(&sema, self.options.solc >= [0, 8, 20]);
            for (entry, (inputs, problem)) in entries.iter().zip(graphs.iter().cloned()) {
                let code = match problem {
                    Some(p) => Err(p),
                    None => self.entry(&sema, &abi, index[entry.as_str()]),
                };
                let links = self.links(&inputs);
                out.insert(entry.clone(), Output { code, inputs, links });
            }
        }
        self.names = Some(names);
        out
    }

    fn links(&self, inputs: &[String]) -> Vec<[String; 3]> {
        let mut out = vec![];
        for p in inputs {
            let Some(Some(f)) = self.files.get(p) else { continue };
            for i in f.ast.iter().flat_map(|a| &a.imports) {
                let plain = i.path.starts_with('.') && !self.options.remappings.iter().any(|r| i.path.starts_with(&r.0));
                if let (false, Found::At(q)) = (plain, self.resolve(p, &i.path)) {
                    out.push([p.clone(), i.path.clone(), q]);
                }
            }
        }
        out
    }

    fn entry(&self, sema: &Sema, abi: &abi::Abi, f: u32) -> Result<String, String> {
        let mut v = vec![];
        for (i, c) in sema.ast(f).contracts.iter().enumerate() {
            let name = sema.text(c.name);
            let (abi, userdoc) =
                abi.contract(Ref { k: RK::Contract, f, i: i as u32 }).map_err(|e| format!("{name}: {e}"))?;
            v.push(Artifact { name, abi, userdoc });
        }
        if v.is_empty() {
            return Err("the file declares no contract".into());
        }
        v.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(emit::module(&v, self.options.format, &self.options.package))
    }
}

/// Reads options from `name=value` lines. The result also lists the entry files.
pub fn parse_request(text: &str) -> Result<(Options, Vec<String>), String> {
    let mut o = Options::default();
    let mut entries = vec![];
    for line in text.lines().filter(|l| !l.is_empty()) {
        let (k, v) = line.split_once('=').ok_or_else(|| format!("bad request line `{line}`"))?;
        match k {
            "entry" => entries.push(normalize(v)),
            "remap" => {
                let (a, b) = v.split_once('=').ok_or_else(|| format!("bad remapping `{v}`"))?;
                o.remappings.push((a.to_owned(), b.to_owned()));
            }
            "lib" => o.libs.push(v.to_owned()),
            "package" => o.package = v.to_owned(),
            "format" => o.format = Format::parse(v).ok_or_else(|| format!("unknown format `{v}`"))?,
            "solc" => o.solc = version::parse(v).ok_or_else(|| format!("bad version `{v}`"))?,
            "pragma" => o.any_pragma = v == "any",
            _ => return Err(format!("unknown request field `{k}`")),
        }
    }
    Ok((o, entries))
}

/// Results as JSON: `{"path": {"code": "...", "inputs": [...], "links": [...]}}`, or `reason` in
/// place of `code`.
pub fn report(out: &BTreeMap<String, Output>) -> String {
    use json::{obj, s, J};
    let one = |(p, o): (&String, &Output)| {
        let inputs = J::Arr(o.inputs.iter().map(s).collect());
        let main = match &o.code {
            Ok(c) => ("code", s(c)),
            Err(e) => ("reason", s(e)),
        };
        let links = J::Arr(o.links.iter().map(|l| J::Arr(l.iter().map(s).collect())).collect());
        (p.clone(), obj([main, ("inputs", inputs), ("links", links)]))
    };
    J::Obj(out.iter().map(one).collect()).compact()
}
