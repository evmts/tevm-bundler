//! The best version of today's design I could build: the same parser, one call per file-system question and nothing kept
//! between runs, but every question asked once, one id per file, and one session for all entries.
//!
//! A canonical path answers "does it exist", "what is it really called" and "where does the link go" in one open, so each
//! file costs two opens. No design that keeps no state can go below one, because it has to read the source.

use solgraph::{
    paths::{file_name, fold, is_within, join, normalize, parent},
    scan::Literal,
    OsFs, Vfs,
};
use std::{
    collections::{BTreeMap, HashMap},
    ops::Range,
};

pub struct File {
    pub source: String,
    pub literals: Vec<Literal>,
    /// The id behind each literal.
    pub targets: Vec<String>,
}

pub struct Improved {
    pub fs: OsFs,
    pub root: String,
    pub remappings: Vec<(String, String)>,
    pub libs: Vec<String>,
    pub files: BTreeMap<String, File>,
    pub warnings: Vec<String>,
    reals: HashMap<String, Option<String>>,
}

impl Improved {
    pub fn new(
        root: &str,
        remappings: Vec<(String, String)>,
        libs: Vec<String>,
    ) -> std::io::Result<Self> {
        let fs = OsFs::default();
        let root = fs.real(root)?;
        Ok(Improved {
            fs,
            root,
            remappings,
            libs,
            files: BTreeMap::new(),
            warnings: vec![],
            reals: HashMap::new(),
        })
    }

    fn real(&mut self, path: &str) -> Option<String> {
        if let Some(known) = self.reals.get(path) {
            return known.clone();
        }
        let real = self.fs.real(path).ok();
        self.reals.insert(path.to_owned(), real.clone());
        real
    }

    /// Adds everything reachable from `entry` and returns its id.
    pub fn add(&mut self, entry: &str) -> Result<String, String> {
        let path = normalize(self.fs.flavor(), Some(&self.root), entry).ok_or("bad entry path")?;
        let entry = self.real(&path).ok_or("entry not found")?;
        let mut stack = vec![entry.clone()];
        while let Some(id) = stack.pop() {
            if self.files.contains_key(&id) {
                continue;
            }
            let data = self.fs.read(&id).map_err(|err| format!("{id}: {err}"))?;
            let source = String::from_utf8(data.bytes).map_err(|_| format!("{id}: not UTF-8"))?;
            let (mut literals, mut targets) = (vec![], vec![]);
            for (span, spec) in parse(&id, &source)? {
                let target = self
                    .resolve(&id, &spec)
                    .ok_or_else(|| format!("{id}: cannot resolve {spec}"))?;
                if file_name(&spec) != file_name(&target)
                    && fold(file_name(&spec)) == fold(file_name(&target))
                {
                    self.warnings.push(format!("{id}: {spec} is {target}"));
                }
                stack.push(target.clone());
                targets.push(target);
                literals.push(Literal {
                    start: span.start as u32,
                    end: span.end as u32,
                    path: spec,
                });
            }
            self.files.insert(
                id,
                File {
                    source,
                    literals,
                    targets,
                },
            );
        }
        Ok(entry)
    }

    fn resolve(&mut self, importer: &str, spec: &str) -> Option<String> {
        let dir = parent(importer)?.to_owned();
        let spec = spec.replace('\\', "/");
        if matches!(spec.split('/').next(), Some("." | "..")) {
            return self.real(&join(&dir, &spec));
        }
        let remapping = self
            .remappings
            .iter()
            .filter_map(|(prefix, target)| Some((spec.strip_prefix(prefix)?, target)));
        if let Some((rest, target)) = remapping.min_by_key(|(rest, _)| rest.len()) {
            let target = normalize(self.fs.flavor(), Some(&self.root), target)?;
            let path = join(&target, rest);
            let base = self.real(&target)?;
            return self.real(&path).filter(|real| is_within(&base, real));
        }
        let from_node_modules = |this: &mut Self, from: &str| {
            let mut at = Some(from);
            while let Some(dir) = at {
                if let Some(modules) = this.real(&join(dir, "node_modules")) {
                    if let Some(found) = this.real(&join(&modules, &spec)) {
                        return Some(found);
                    }
                }
                at = parent(dir);
            }
            None
        };
        if let Some(found) = from_node_modules(self, &dir) {
            return Some(found);
        }
        for lib in self.libs.clone() {
            let lib = normalize(self.fs.flavor(), Some(&self.root), &lib)?;
            if let Some(found) = self
                .real(&join(&lib, &spec))
                .or_else(|| from_node_modules(self, &lib))
            {
                return Some(found);
            }
        }
        None
    }
}

/// Finds imports with the parser today's crate uses, on the whole file.
pub fn parse(id: &str, source: &str) -> Result<Vec<(Range<usize>, String)>, String> {
    use solar::{
        ast,
        interface::{source_map::FileName, Session},
        parse::{unescape::parse_string_literal, Parser},
    };
    let session = Session::builder().with_silent_emitter(None).build();
    let arena = ast::Arena::new();
    session.enter_sequential(|| {
        let name = FileName::Custom(id.to_owned());
        let mut parser = Parser::from_source_code(&session, &arena, name, source)
            .map_err(|_| "cannot load source")?;
        let unit = parser.parse_file().map_err(|err| {
            err.emit();
            format!("{id}: syntax error")
        })?;
        let imports = unit.items.iter().filter_map(|item| match &item.kind {
            ast::ItemKind::Import(import) => Some(&import.path),
            _ => None,
        });
        let found = imports.map(|path| {
            let (bytes, _) =
                parse_string_literal(path.value.as_str(), ast::StrKind::Str, path.span, &session);
            let text = String::from_utf8(bytes.into_owned())
                .map_err(|_| format!("{id}: import path is not UTF-8"))?;
            Ok((path.span.lo().to_usize()..path.span.hi().to_usize(), text))
        });
        let found: Result<Vec<_>, String> = found.collect();
        session
            .dcx
            .has_errors()
            .map_err(|_| format!("{id}: syntax error"))?;
        found
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;

    /// What may stand between two tokens.
    fn gap() -> impl Strategy<Value = &'static str> {
        prop::sample::select(vec![
            " ",
            "\n",
            "\r\n",
            "\t",
            " /* \" */ ",
            " // it's; import \"no\";\n",
            "/**/",
            " /* é * / */ ",
        ])
    }

    fn path() -> impl Strategy<Value = &'static str> {
        prop::sample::select(vec![
            "\"./A.sol\"",
            "'./A.sol'",
            "\"@a/b c.sol\"",
            "\"// no comment.sol\"",
            "'it is \"quoted\".sol'",
            "\"/* not a comment */\"",
            "\"./\\x41\\u00e9\\'\\\\.sol\"",
        ])
    }

    fn item() -> impl Strategy<Value = String> {
        let import =
            (path(), 0..5usize, prop::collection::vec(gap(), 12)).prop_map(|(path, form, gap)| {
                let words: Vec<&str> = match form {
                    0 => vec!["import", path, ";"],
                    1 => vec!["import", path, "as", "X", ";"],
                    2 => vec!["import", "*", "as", "X", "from", path, ";"],
                    3 => vec!["import", "{", "A", "}", "from", path, ";"],
                    _ => vec![
                        "import", "{", "A", ",", "B", "as", "from", "}", "from", path, ";",
                    ],
                };
                words
                    .iter()
                    .zip(gap)
                    .map(|(word, gap)| format!("{word}{gap}"))
                    .collect()
            });
        let other = prop::sample::select(vec![
            "pragma solidity ^0.8.20;",
            "contract C { string s = \"import './no.sol';\"; }",
            "contract D { function f() public { string memory s = unicode\"import ☃\"; { } } }",
            "bytes constant B = hex\"00ff\";",
            "string constant S = '\\'; import \"./no.sol\";';",
            "function free() pure returns (uint) { return 1 / 2; }",
            "/// import \"./no.sol\";\n",
            "struct important { uint x; }",
            "using {free} for uint;",
        ]);
        prop_oneof![import, other.prop_map(str::to_owned)]
    }

    proptest! {
        #![proptest_config(ProptestConfig { cases: 4000, failure_persistence: None, ..ProptestConfig::default() })]

        /// The scanner reads only as much as it needs. It must still find what the parser finds.
        #[test]
        fn fuzz_scanner_agrees_with_the_parser(items in prop::collection::vec(item(), 0..8), gap in gap()) {
            let source = items.join(gap);
            let scanned: Vec<_> = solgraph::scan::scan_imports(&source)
                .iter()
                .map(|l| (l.start as usize..l.end as usize, l.path.clone()))
                .collect();
            prop_assert_eq!(parse("a.sol", &source), Ok(scanned));
        }
    }
}
