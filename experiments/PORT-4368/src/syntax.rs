//! Error-tolerant declaration parser.
//!
//! Only what decides a contract's external interface becomes a tree. Function bodies are
//! reduced to the names they reference, which is enough to find the errors and events they
//! can raise. An unfinished edit costs at most the declaration it touches.

use crate::lex::{lex, Kind, Span, Token};
use std::rc::Rc;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Ident {
    pub name: String,
    pub span: Span,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Ty {
    Elementary(String),
    Path(Vec<String>, Span),
    Array(Box<Ty>, Option<Expr>),
    Mapping { key: Box<Ty>, key_name: String, value: Box<Ty>, value_name: String },
    Function(String),
}

/// Constant expressions that may size an array.
#[derive(Clone, Debug, PartialEq)]
pub enum Expr {
    Number(u128),
    Path(Vec<String>),
    Binary(u8, Box<Expr>, Box<Expr>),
    Unknown,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Param {
    pub ty: Ty,
    pub name: String,
    pub indexed: bool,
    pub storage: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FunctionKind {
    Function,
    Constructor,
    Fallback,
    Receive,
    Modifier,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Visibility {
    External,
    Public,
    Internal,
    Private,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mutability {
    Pure,
    View,
    Nonpayable,
    Payable,
}

impl Mutability {
    pub fn as_str(self) -> &'static str {
        match self {
            Mutability::Pure => "pure",
            Mutability::View => "view",
            Mutability::Nonpayable => "nonpayable",
            Mutability::Payable => "payable",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum RefKind {
    Emit,
    Call(usize),
    Name,
}

/// A name used inside a body. `member` marks a path that follows a `.` on an expression.
#[derive(Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Ref {
    pub kind: RefKind,
    pub member: bool,
    pub path: Vec<String>,
}

#[derive(Clone, Debug)]
pub struct Function {
    pub kind: FunctionKind,
    pub name: Ident,
    pub params: Vec<Param>,
    pub returns: Vec<Param>,
    pub visibility: Visibility,
    pub mutability: Mutability,
    pub doc: Option<String>,
    pub refs: Rc<Vec<Ref>>,
}

/// An event, error or struct: a name and typed fields.
#[derive(Clone, Debug)]
pub struct Record {
    pub name: Ident,
    pub params: Vec<Param>,
    pub anonymous: bool,
    pub doc: Option<String>,
}

#[derive(Clone, Debug)]
pub struct Variable {
    pub name: Ident,
    pub ty: Ty,
    pub public: bool,
    pub constant: bool,
    pub value: Expr,
    pub doc: Option<String>,
    pub refs: Rc<Vec<Ref>>,
}

#[derive(Clone, Debug, Default)]
pub struct Items {
    pub structs: Vec<Record>,
    pub enums: Vec<Ident>,
    pub aliases: Vec<(Ident, Ty)>,
    pub errors: Vec<Record>,
    pub events: Vec<Record>,
    pub functions: Vec<Function>,
    pub variables: Vec<Variable>,
    pub usings: Vec<Using>,
}

#[derive(Clone, Debug)]
pub struct Using {
    /// Libraries, or single functions from the `using {f, g} for T` form.
    pub paths: Vec<Vec<String>>,
    pub global: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ContractKind {
    Contract,
    Abstract,
    Interface,
    Library,
}

#[derive(Clone, Debug)]
pub struct Contract {
    pub name: Ident,
    pub kind: ContractKind,
    pub bases: Vec<(Vec<String>, Span)>,
    pub base_refs: Rc<Vec<Ref>>,
    pub items: Items,
    pub doc: Option<String>,
}

#[derive(Clone, Debug)]
pub enum Import {
    /// `import "x"`: every global symbol of the file.
    All,
    /// `import * as M from "x"` or `import "x" as M`.
    Module(String),
    /// `import {A as B} from "x"`: (exported name, local name).
    Names(Vec<(String, String)>),
}

#[derive(Clone, Debug)]
pub struct ImportDecl {
    pub path: String,
    pub span: Span,
    pub what: Import,
}

#[derive(Clone, Debug, Default)]
pub struct Unit {
    pub imports: Vec<ImportDecl>,
    pub contracts: Vec<Contract>,
    pub items: Items,
    pub problems: Vec<(Span, String)>,
    /// Members whose declaration did not parse but whose name is known: (contract index, name).
    broken: Vec<(usize, Ident)>,
}

/// Canonical spelling of an elementary type name.
pub fn elementary(name: &str) -> Option<String> {
    let sized = |prefix: &str, valid: fn(u32) -> bool| {
        name.strip_prefix(prefix)
            .filter(|digits| !digits.starts_with('0'))
            .and_then(|digits| digits.parse::<u32>().ok())
            .is_some_and(valid)
    };
    let integer = |bits: u32| (8..=256).contains(&bits) && bits.is_multiple_of(8);
    match name {
        "address" | "bool" | "string" | "bytes" => Some(name.to_owned()),
        "uint" => Some("uint256".to_owned()),
        "int" => Some("int256".to_owned()),
        "byte" => Some("bytes1".to_owned()),
        _ if sized("uint", integer) || sized("int", integer) => Some(name.to_owned()),
        _ if sized("bytes", |bytes| (1..=32).contains(&bytes)) => Some(name.to_owned()),
        _ => None,
    }
}

struct Broken;
type Parse<T> = Result<T, Broken>;

struct Parser<'a> {
    source: &'a str,
    tokens: Vec<Token>,
    docs: Vec<String>,
    at: usize,
    nesting: usize,
    unit: Unit,
}

/// Types and constant expressions nested deeper than this are refused, not followed: input
/// must never exhaust the stack.
const MAX_NESTING: usize = 64;

pub fn parse(source: &str) -> Unit {
    let lexed = lex(source);
    let mut parser = Parser {
        source,
        tokens: lexed.tokens,
        docs: lexed.docs,
        at: 0,
        nesting: 0,
        unit: Unit { problems: lexed.problems, ..Unit::default() },
    };
    parser.file();
    parser.unit.problems.sort_by_key(|(span, _)| span.start);
    parser.unit
}

impl Unit {
    /// Restores declarations that are mid-edit from the last version that parsed. The type a
    /// caller sees stays put until the new header is complete.
    pub fn carry_over(&mut self, previous: &Unit) {
        for (index, ident) in std::mem::take(&mut self.broken) {
            let Some(contract) = self.contracts.get_mut(index) else { continue };
            let Some(old) = previous.contracts.iter().find(|c| c.name.name == contract.name.name) else { continue };
            let here = |span: &mut Span| *span = ident.span;
            let items = &mut contract.items;
            for f in old.items.functions.iter().filter(|f| f.name.name == ident.name) {
                items.functions.push(f.clone());
                items.functions.last_mut().into_iter().for_each(|f| here(&mut f.name.span));
            }
            for v in old.items.variables.iter().filter(|v| v.name.name == ident.name) {
                items.variables.push(v.clone());
                items.variables.last_mut().into_iter().for_each(|v| here(&mut v.name.span));
            }
            for (from, to) in [(&old.items.events, &mut items.events), (&old.items.errors, &mut items.errors)] {
                for r in from.iter().filter(|r| r.name.name == ident.name) {
                    to.push(r.clone());
                    to.last_mut().into_iter().for_each(|r| here(&mut r.name.span));
                }
            }
        }
    }
}

impl<'a> Parser<'a> {
    fn token(&self, index: usize) -> Token {
        // The token list always ends with `End`, which also stands in for anything beyond it.
        self.tokens.get(index).or(self.tokens.last()).copied().unwrap_or(Token {
            kind: Kind::End,
            span: Span::default(),
            doc: None,
        })
    }

    fn text_at(&self, index: usize) -> &'a str {
        let span = self.token(index).span;
        self.source.get(span.start..span.end).unwrap_or_default()
    }

    fn is_punct(&self, index: usize, byte: u8) -> bool {
        self.token(index).kind == Kind::Punct(byte)
    }

    fn is_ident(&self, index: usize) -> bool {
        self.token(index).kind == Kind::Ident
    }

    fn word(&self, index: usize) -> &'a str {
        if self.is_ident(index) {
            self.text_at(index)
        } else {
            ""
        }
    }

    fn at_end(&self) -> bool {
        self.token(self.at).kind == Kind::End
    }

    fn eat_punct(&mut self, byte: u8) -> bool {
        let found = self.is_punct(self.at, byte);
        self.at += usize::from(found);
        found
    }

    fn eat_word(&mut self, word: &str) -> bool {
        let found = self.word(self.at) == word;
        self.at += usize::from(found);
        found
    }

    fn expect(&mut self, byte: u8) -> Parse<()> {
        if self.eat_punct(byte) {
            return Ok(());
        }
        self.fail(&format!("Expected '{}'", byte as char))
    }

    fn fail<T>(&mut self, message: &str) -> Parse<T> {
        let mut span = self.token(self.at).span;
        if self.at_end() && self.at > 0 {
            span = self.token(self.at - 1).span;
        }
        self.problem(span, message);
        Err(Broken)
    }

    fn problem(&mut self, span: Span, message: &str) {
        self.unit.problems.push((span, message.to_owned()));
    }

    fn ident(&mut self) -> Parse<Ident> {
        if !self.is_ident(self.at) {
            return self.fail("Expected a name");
        }
        let ident = Ident { name: self.text_at(self.at).to_owned(), span: self.token(self.at).span };
        self.at += 1;
        Ok(ident)
    }

    fn path(&mut self) -> Parse<(Vec<String>, Span)> {
        let first = self.ident()?;
        let mut span = first.span;
        let mut path = vec![first.name];
        while self.is_punct(self.at, b'.') && self.is_ident(self.at + 1) {
            self.at += 1;
            let next = self.ident()?;
            span.end = next.span.end;
            path.push(next.name);
        }
        Ok((path, span))
    }

    fn doc(&self, index: usize) -> Option<String> {
        self.token(index).doc.and_then(|d| self.docs.get(d)).cloned()
    }

    /// Index just past the bracket group that opens at `open`, or `None` if it never closes.
    fn past_group(&self, open: usize) -> Option<usize> {
        let mut depth = 0usize;
        for index in open..self.tokens.len() {
            match self.token(index).kind {
                Kind::Punct(b'(' | b'[' | b'{') => depth += 1,
                Kind::Punct(b')' | b']' | b'}') => {
                    depth = depth.saturating_sub(1);
                    if depth == 0 {
                        return Some(index + 1);
                    }
                }
                _ => {}
            }
        }
        None
    }

    fn starts_contract(&self, index: usize) -> bool {
        match self.word(index) {
            "contract" | "interface" | "library" => {
                self.is_ident(index + 1)
                    && (self.is_punct(index + 2, b'{') || matches!(self.word(index + 2), "is" | "layout"))
            }
            "abstract" => self.word(index + 1) == "contract",
            _ => false,
        }
    }

    /// Token sequences that open a declaration and can never occur inside a function body.
    /// Seeing one there means that a closing brace is missing.
    fn starts_declaration(&self, index: usize) -> bool {
        let named = |close: u8| self.is_ident(index + 1) && self.is_punct(index + 2, close);
        match self.word(index) {
            "function" | "event" | "error" => named(b'('),
            "modifier" => self.is_ident(index + 1),
            "struct" | "enum" => named(b'{'),
            "constructor" => self.is_punct(index + 1, b'('),
            "using" => self.is_ident(index + 1) || self.is_punct(index + 1, b'{'),
            "receive" | "fallback" => {
                self.is_punct(index + 1, b'(')
                    && self.past_group(index + 1).is_some_and(|end| self.word(end) == "external")
            }
            _ => self.starts_contract(index),
        }
    }

    /// Skips to the end of the current declaration after a parse failure.
    fn synchronize(&mut self) {
        loop {
            if self.at_end() || self.is_punct(self.at, b'}') || self.starts_declaration(self.at) {
                return;
            }
            if self.is_punct(self.at, b'{') {
                self.body();
                return;
            }
            self.at += 1;
            if self.is_punct(self.at - 1, b';') {
                return;
            }
        }
    }

    fn file(&mut self) {
        while !self.at_end() {
            let start = self.at;
            if self.starts_contract(self.at) {
                if self.contract().is_err() {
                    self.synchronize();
                }
            } else {
                let result = match self.word(self.at) {
                    "pragma" => {
                        self.synchronize();
                        Ok(())
                    }
                    "import" => self.import(),
                    _ => self.member(None),
                };
                if result.is_err() {
                    self.synchronize();
                }
            }
            if self.at == start {
                let span = self.token(self.at).span;
                self.problem(span, "Unexpected token");
                self.at += 1;
            }
        }
    }

    fn string(&mut self) -> Parse<(String, Span)> {
        let token = self.token(self.at);
        if token.kind != Kind::Str {
            return self.fail("Expected an import path");
        }
        self.at += 1;
        let text = self.source.get(token.span.start + 1..token.span.end.saturating_sub(1)).unwrap_or_default();
        Ok((text.to_owned(), Span { start: token.span.start + 1, end: token.span.start + 1 + text.len() }))
    }

    fn import(&mut self) -> Parse<()> {
        self.at += 1;
        let mut what = Import::All;
        if self.eat_punct(b'{') {
            let mut names = Vec::new();
            while !self.eat_punct(b'}') {
                let name = self.ident()?.name;
                let local = if self.eat_word("as") { self.ident()?.name } else { name.clone() };
                names.push((name, local));
                if !self.eat_punct(b',') {
                    self.expect(b'}')?;
                    break;
                }
            }
            what = Import::Names(names);
        } else if self.eat_punct(b'*') {
            if !self.eat_word("as") {
                return self.fail("Expected 'as'");
            }
            what = Import::Module(self.ident()?.name);
        }
        if !matches!(what, Import::All) && !self.eat_word("from") {
            return self.fail("Expected 'from'");
        }
        let (path, span) = self.string()?;
        if matches!(what, Import::All) && self.eat_word("as") {
            what = Import::Module(self.ident()?.name);
        }
        self.unit.imports.push(ImportDecl { path, span, what });
        self.expect(b';')
    }

    /// Reads `is A(1), B layout at x` up to the opening brace.
    fn header(&mut self, bases: &mut Vec<(Vec<String>, Span)>) -> Parse<()> {
        while !self.is_punct(self.at, b'{') {
            if self.eat_word("is") {
                loop {
                    bases.push(self.path()?);
                    if self.is_punct(self.at, b'(') {
                        match self.past_group(self.at) {
                            Some(end) => self.at = end,
                            None => return self.fail("Expected ')'"),
                        }
                    }
                    if !self.eat_punct(b',') {
                        break;
                    }
                }
            } else if self.eat_word("layout") {
                while !self.at_end() && !self.is_punct(self.at, b'{') && self.word(self.at) != "is" {
                    self.at += 1;
                }
            } else {
                return self.fail("Expected '{'");
            }
        }
        Ok(())
    }

    fn contract(&mut self) -> Parse<()> {
        let doc = self.doc(self.at);
        let kind = match self.word(self.at) {
            "abstract" => {
                self.at += 1;
                ContractKind::Abstract
            }
            "interface" => ContractKind::Interface,
            "library" => ContractKind::Library,
            _ => ContractKind::Contract,
        };
        self.at += 1;
        let name = self.ident()?;
        let mut bases = Vec::new();
        let header = self.at;
        if self.header(&mut bases).is_err() {
            // An unfinished base list must not cost the contract: go on at its body.
            while !self.is_punct(self.at, b'{') {
                if self.at_end() || self.is_punct(self.at, b';') || self.starts_declaration(self.at) {
                    return Err(Broken);
                }
                self.at += 1;
            }
        }
        let base_refs = Rc::new(self.refs(header, self.at));
        self.at += 1;
        let index = self.unit.contracts.len();
        self.unit.contracts.push(Contract { name, kind, bases, base_refs, items: Items::default(), doc });
        loop {
            if self.at_end() || self.starts_contract(self.at) {
                let span = self.unit.contracts[index].name.span;
                self.problem(span, "Contract is missing its closing '}'");
                return Ok(());
            }
            if self.is_punct(self.at, b'}') {
                let stray = self.stray_close_follows(self.at + 1);
                let span = self.token(self.at).span;
                self.at += 1;
                if stray {
                    self.problem(span, "Unexpected '}'");
                    continue;
                }
                return Ok(());
            }
            let start = self.at;
            if self.member(Some(index)).is_err() {
                self.synchronize();
            }
            if self.at == start {
                self.at += 1;
            }
        }
    }

    /// True if a `}` before the next contract has no partner, so that the brace just before
    /// `from` was an extra one inside the contract.
    fn stray_close_follows(&self, from: usize) -> bool {
        let mut depth = 0usize;
        for index in from..self.tokens.len() {
            match self.token(index).kind {
                Kind::Punct(b'{') => depth += 1,
                Kind::Punct(b'}') if depth == 0 => return true,
                Kind::Punct(b'}') => depth -= 1,
                Kind::Ident if depth == 0 && self.starts_contract(index) => return false,
                _ => {}
            }
        }
        false
    }

    fn items(&mut self, contract: Option<usize>) -> &mut Items {
        match contract {
            Some(index) => &mut self.unit.contracts[index].items,
            None => &mut self.unit.items,
        }
    }

    /// Runs `parse` for a declaration whose name is known, so a failure can be carried over.
    fn named<T>(
        &mut self,
        contract: Option<usize>,
        name: &Ident,
        parse: impl FnOnce(&mut Self) -> Parse<T>,
    ) -> Parse<T> {
        let result = parse(self);
        if let (Err(_), Some(index)) = (&result, contract) {
            self.unit.broken.push((index, name.clone()));
        }
        result
    }

    fn member(&mut self, contract: Option<usize>) -> Parse<()> {
        let doc = self.doc(self.at);
        let next_is_name = self.is_ident(self.at + 1);
        match self.word(self.at) {
            "using" => self.using(contract),
            "struct" if next_is_name => {
                self.at += 1;
                let name = self.ident()?;
                self.expect(b'{')?;
                let mut params = Vec::new();
                while !self.eat_punct(b'}') {
                    let ty = self.ty()?;
                    let name = self.ident()?.name;
                    self.expect(b';')?;
                    params.push(Param { ty, name, indexed: false, storage: false });
                }
                self.items(contract).structs.push(Record { name, params, anonymous: false, doc });
                Ok(())
            }
            "enum" if next_is_name => {
                self.at += 1;
                let name = self.ident()?;
                self.items(contract).enums.push(name);
                match self.past_group(self.at) {
                    Some(end) if self.is_punct(self.at, b'{') => self.at = end,
                    _ => return self.fail("Expected '{'"),
                }
                Ok(())
            }
            "type" if next_is_name && self.word(self.at + 2) == "is" => {
                self.at += 1;
                let name = self.ident()?;
                self.at += 1;
                let ty = self.ty()?;
                self.items(contract).aliases.push((name, ty));
                self.expect(b';')
            }
            kind @ ("event" | "error") if next_is_name && self.is_punct(self.at + 2, b'(') => {
                self.at += 1;
                let name = self.ident()?;
                let record = self.named(contract, &name, |p| {
                    let params = p.params()?;
                    let anonymous = p.eat_word("anonymous");
                    Ok(Record { name: name.clone(), params, anonymous, doc })
                })?;
                let items = self.items(contract);
                if kind == "event" { &mut items.events } else { &mut items.errors }.push(record);
                self.expect(b';')
            }
            "function" if next_is_name && self.is_punct(self.at + 2, b'(') => {
                self.at += 1;
                let name = self.ident()?;
                self.named(contract, &name, |p| p.function(contract, FunctionKind::Function, name.clone(), doc))
            }
            "modifier" if next_is_name => {
                self.at += 1;
                let name = self.ident()?;
                self.named(contract, &name, |p| p.function(contract, FunctionKind::Modifier, name.clone(), doc))
            }
            word @ ("constructor" | "fallback" | "receive") if self.is_punct(self.at + 1, b'(') => {
                let kind = match word {
                    "constructor" => FunctionKind::Constructor,
                    "fallback" => FunctionKind::Fallback,
                    _ => FunctionKind::Receive,
                };
                let name = self.ident()?;
                self.named(contract, &name, |p| p.function(contract, kind, name.clone(), doc))
            }
            _ => self.variable(contract, doc),
        }
    }

    fn using(&mut self, contract: Option<usize>) -> Parse<()> {
        self.at += 1;
        let mut paths = Vec::new();
        if self.eat_punct(b'{') {
            while !self.eat_punct(b'}') {
                paths.push(self.path()?.0);
                if self.eat_word("as") {
                    // An operator binding such as `add as +`.
                    while !self.at_end() && !self.is_punct(self.at, b',') && !self.is_punct(self.at, b'}') {
                        self.at += 1;
                    }
                }
                if !self.eat_punct(b',') {
                    self.expect(b'}')?;
                    break;
                }
            }
        } else {
            paths.push(self.path()?.0);
        }
        if !self.eat_word("for") {
            return self.fail("Expected 'for'");
        }
        if !self.eat_punct(b'*') {
            self.ty()?;
        }
        let global = self.eat_word("global");
        self.items(contract).usings.push(Using { paths, global });
        self.expect(b';')
    }

    fn params(&mut self) -> Parse<Vec<Param>> {
        self.expect(b'(')?;
        let mut params = Vec::new();
        while !self.eat_punct(b')') {
            let ty = self.ty()?;
            let mut indexed = false;
            let mut storage = false;
            let mut name = String::new();
            while self.is_ident(self.at) {
                match self.word(self.at) {
                    "indexed" => indexed = true,
                    "storage" => storage = true,
                    "memory" | "calldata" => {}
                    word if name.is_empty() => name = word.to_owned(),
                    _ => return self.fail("Expected ',' or ')'"),
                }
                self.at += 1;
            }
            params.push(Param { ty, name, indexed, storage });
            if !self.eat_punct(b',') {
                self.expect(b')')?;
                break;
            }
        }
        Ok(params)
    }

    fn function(&mut self, contract: Option<usize>, kind: FunctionKind, name: Ident, doc: Option<String>) -> Parse<()> {
        let params =
            if kind == FunctionKind::Modifier && !self.is_punct(self.at, b'(') { Vec::new() } else { self.params()? };
        let mut function = Function {
            kind,
            name,
            params,
            returns: Vec::new(),
            visibility: match contract.map(|index| self.unit.contracts[index].kind) {
                Some(_) if kind == FunctionKind::Modifier => Visibility::Internal,
                Some(_) => Visibility::Public,
                None => Visibility::Internal,
            },
            mutability: Mutability::Nonpayable,
            doc,
            refs: Rc::default(),
        };
        let mut refs = Vec::new();
        loop {
            if self.eat_punct(b';') {
                break;
            }
            if self.is_punct(self.at, b'{') {
                let start = self.at;
                self.body();
                refs.append(&mut self.refs(start, self.at));
                break;
            }
            if self.at_end() || self.is_punct(self.at, b'}') || self.starts_declaration(self.at) {
                let span = function.name.span;
                self.problem(span, "Declaration has neither a body nor a ';'");
                break;
            }
            let start = self.at;
            match self.word(self.at) {
                "external" => function.visibility = Visibility::External,
                "public" => function.visibility = Visibility::Public,
                "internal" => function.visibility = Visibility::Internal,
                "private" => function.visibility = Visibility::Private,
                "pure" => function.mutability = Mutability::Pure,
                "view" | "constant" => function.mutability = Mutability::View,
                "payable" => function.mutability = Mutability::Payable,
                "virtual" => {}
                "override" => {
                    if self.is_punct(self.at + 1, b'(') {
                        self.at = self.past_group(self.at + 1).unwrap_or(self.at + 1) - 1;
                    }
                }
                "returns" => {
                    self.at += 1;
                    function.returns = self.params()?;
                    continue;
                }
                "" => return self.fail("Unexpected token in a function header"),
                _ => {
                    self.path()?;
                    if self.is_punct(self.at, b'(') {
                        self.at = self.past_group(self.at).unwrap_or(self.at + 1);
                    }
                    refs.append(&mut self.refs(start, self.at));
                    continue;
                }
            }
            self.at += 1;
        }
        refs.sort_unstable();
        refs.dedup();
        function.refs = Rc::new(refs);
        self.items(contract).functions.push(function);
        Ok(())
    }

    /// Moves past the `{ ... }` block at the cursor. Stops early at a declaration keyword,
    /// because then the block is missing a brace.
    fn body(&mut self) {
        let open = self.token(self.at).span;
        let mut depth = 0usize;
        let mut statement = self.at;
        loop {
            match self.token(self.at).kind {
                Kind::End => {
                    self.problem(open, "Block is missing its closing '}'");
                    return;
                }
                Kind::Punct(b'{') => {
                    depth += 1;
                    statement = self.at + 1;
                }
                Kind::Punct(b'}') => {
                    depth -= 1;
                    statement = self.at + 1;
                    if depth == 0 {
                        self.at += 1;
                        return;
                    }
                }
                Kind::Punct(b';') => statement = self.at + 1,
                Kind::Ident => {
                    if self.word(self.at) == "assembly" {
                        if let Some(end) = self.past_assembly(self.at) {
                            self.at = end;
                            statement = end;
                            continue;
                        }
                    }
                    if self.starts_declaration(self.at) {
                        self.problem(open, "Block is missing its closing '}'");
                        return;
                    }
                    if matches!(self.word(self.at), "public" | "private" | "immutable" | "constant") {
                        // A state variable: resume at the start of its declaration.
                        self.problem(open, "Block is missing its closing '}'");
                        self.at = statement;
                        return;
                    }
                }
                _ => {}
            }
            self.at += 1;
        }
    }

    fn past_assembly(&self, index: usize) -> Option<usize> {
        let mut open = index + 1;
        if self.token(open).kind == Kind::Str {
            open += 1;
        }
        if self.is_punct(open, b'(') {
            open = self.past_group(open)?;
        }
        if self.is_punct(open, b'{') {
            self.past_group(open)
        } else {
            None
        }
    }

    fn variable(&mut self, contract: Option<usize>, doc: Option<String>) -> Parse<()> {
        let start = self.at;
        if !self.is_ident(start) {
            return self.fail("Expected a declaration");
        }
        let ty = self.ty()?;
        let mut public = false;
        let mut constant = false;
        let mut name = None;
        while self.is_ident(self.at) {
            match self.word(self.at) {
                "public" => public = true,
                "constant" => constant = true,
                "private" | "internal" | "immutable" | "transient" => {}
                "override" => {
                    if self.is_punct(self.at + 1, b'(') {
                        self.at = self.past_group(self.at + 1).unwrap_or(self.at + 1) - 1;
                    }
                }
                _ if name.is_none() && !self.starts_declaration(self.at) => {
                    name = Some(self.ident()?);
                    continue;
                }
                _ => break,
            }
            self.at += 1;
        }
        let Some(name) = name else { return self.fail("Expected a variable name") };
        let mut value = Expr::Unknown;
        let mut refs = Vec::new();
        if self.eat_punct(b'=') {
            let from = self.at;
            if constant {
                value = self.expression(0);
                self.at = from;
            }
            while !self.at_end() && !self.is_punct(self.at, b';') && !self.starts_declaration(self.at) {
                if self.is_punct(self.at, b'}') {
                    break;
                }
                self.at = match self.token(self.at).kind {
                    Kind::Punct(b'(' | b'[' | b'{') => self.past_group(self.at).unwrap_or(self.at + 1),
                    _ => self.at + 1,
                };
            }
            refs = self.refs(from, self.at);
            refs.sort_unstable();
            refs.dedup();
        }
        let span = name.span;
        self.items(contract).variables.push(Variable { name, ty, public, constant, value, doc, refs: Rc::new(refs) });
        if !self.eat_punct(b';') {
            // The declaration itself is complete, so keep it and carry on after it.
            self.problem(span, "Expected ';'");
        }
        Ok(())
    }

    fn ty(&mut self) -> Parse<Ty> {
        if self.nesting == MAX_NESTING {
            return self.fail("Nested too deeply");
        }
        self.nesting += 1;
        let ty = self.nested_ty();
        self.nesting -= 1;
        ty
    }

    fn nested_ty(&mut self) -> Parse<Ty> {
        let start = self.token(self.at).span.start;
        let mut ty = match self.word(self.at) {
            "" => return self.fail("Expected a type"),
            "mapping" => {
                self.at += 1;
                self.expect(b'(')?;
                let key = self.ty()?;
                let key_name = if self.is_ident(self.at) { self.ident()?.name } else { String::new() };
                if self.token(self.at).kind != Kind::Arrow {
                    return self.fail("Expected '=>'");
                }
                self.at += 1;
                let value = self.ty()?;
                let value_name = if self.is_ident(self.at) { self.ident()?.name } else { String::new() };
                self.expect(b')')?;
                Ty::Mapping { key: Box::new(key), key_name, value: Box::new(value), value_name }
            }
            "function" => {
                self.at += 1;
                self.params()?;
                loop {
                    match self.word(self.at) {
                        "external" | "internal" | "pure" | "view" | "payable" => self.at += 1,
                        "returns" => {
                            self.at += 1;
                            self.params()?;
                        }
                        _ => break,
                    }
                }
                let end = self.token(self.at.saturating_sub(1)).span.end;
                Ty::Function(self.source.get(start..end).unwrap_or_default().to_owned())
            }
            word => match elementary(word) {
                Some(name) => {
                    self.at += 1;
                    if name == "address" && self.eat_word("payable") {
                        Ty::Elementary("address payable".to_owned())
                    } else {
                        Ty::Elementary(name)
                    }
                }
                None => {
                    let (path, span) = self.path()?;
                    Ty::Path(path, span)
                }
            },
        };
        let mut dimensions = 0;
        while self.eat_punct(b'[') {
            dimensions += 1;
            if dimensions > MAX_NESTING {
                return self.fail("Nested too deeply");
            }
            let size = if self.is_punct(self.at, b']') { None } else { Some(self.expression(0)) };
            self.expect(b']')?;
            ty = Ty::Array(Box::new(ty), size);
        }
        Ok(ty)
    }

    /// Precedence-climbing parser for constant integer expressions.
    fn expression(&mut self, minimum: u8) -> Expr {
        if self.nesting == MAX_NESTING {
            return Expr::Unknown;
        }
        self.nesting += 1;
        let value = self.nested_expression(minimum);
        self.nesting -= 1;
        value
    }

    fn nested_expression(&mut self, minimum: u8) -> Expr {
        let mut left = match self.token(self.at).kind {
            Kind::Number => {
                let value = number(self.text_at(self.at));
                self.at += 1;
                value.map_or(Expr::Unknown, Expr::Number)
            }
            Kind::Ident => match self.path() {
                Ok((path, _)) if !self.is_punct(self.at, b'(') => Expr::Path(path),
                _ => return Expr::Unknown,
            },
            Kind::Punct(b'(') => {
                self.at += 1;
                let inner = self.expression(0);
                if !self.eat_punct(b')') {
                    return Expr::Unknown;
                }
                inner
            }
            _ => return Expr::Unknown,
        };
        for _ in 0..MAX_NESTING {
            let Kind::Punct(byte) = self.token(self.at).kind else { return left };
            let doubled = self.is_punct(self.at + 1, byte);
            let (operator, binding, width) = match byte {
                b'*' if doubled => (b'^', 7, 2),
                b'*' | b'/' | b'%' => (byte, 6, 1),
                b'+' | b'-' => (byte, 5, 1),
                b'<' | b'>' if doubled => (byte, 4, 2),
                _ => return left,
            };
            if binding < minimum {
                return left;
            }
            self.at += width;
            // `**` is right-associative; every other operator is left-associative.
            let right = self.expression(if operator == b'^' { binding } else { binding + 1 });
            left = Expr::Binary(operator, Box::new(left), Box::new(right));
        }
        Expr::Unknown
    }

    /// Top-level argument count of the call whose `(` is at `open`.
    fn argument_count(&self, open: usize) -> usize {
        let mut depth = 0usize;
        let mut count = 0;
        let named = self.is_punct(open + 1, b'{');
        let level = if named { 2 } else { 1 };
        for index in open..self.tokens.len() {
            match self.token(index).kind {
                Kind::Punct(b'(' | b'[' | b'{') => {
                    depth += 1;
                    let empty = matches!(self.token(index + 1).kind, Kind::Punct(b')' | b'}'));
                    if depth == level && !empty {
                        count = 1;
                    }
                }
                Kind::Punct(b')' | b']' | b'}') => {
                    depth -= 1;
                    if depth == 0 {
                        break;
                    }
                }
                Kind::Punct(b',') if depth == level => count += 1,
                _ => {}
            }
        }
        count
    }

    /// Names used by the tokens in `from..to`, outside inline assembly.
    fn refs(&self, from: usize, to: usize) -> Vec<Ref> {
        let mut refs = Vec::new();
        let mut index = from;
        while index < to {
            if !self.is_ident(index) {
                index += 1;
                continue;
            }
            if self.word(index) == "assembly" {
                if let Some(end) = self.past_assembly(index) {
                    index = end;
                    continue;
                }
            }
            let member = index > from && self.is_punct(index - 1, b'.');
            let emit = index > from && self.word(index - 1) == "emit";
            let mut path = vec![self.text_at(index).to_owned()];
            index += 1;
            while self.is_punct(index, b'.') && self.is_ident(index + 1) {
                path.push(self.text_at(index + 1).to_owned());
                index += 2;
            }
            let mut call = index;
            // Call options: `f{value: x}(...)`
            if self.is_punct(call, b'{') && self.is_ident(call + 1) && self.is_punct(call + 2, b':') {
                call = self.past_group(call).unwrap_or(call);
            }
            let kind = if emit {
                RefKind::Emit
            } else if self.is_punct(call, b'(') {
                RefKind::Call(self.argument_count(call))
            } else {
                RefKind::Name
            };
            refs.push(Ref { kind, member, path });
        }
        refs
    }
}

fn number(text: &str) -> Option<u128> {
    let text = text.replace('_', "");
    if let Some(hex) = text.strip_prefix("0x") {
        return u128::from_str_radix(hex, 16).ok();
    }
    match text.split_once(['e', 'E']) {
        Some((digits, exponent)) => {
            digits.parse::<u128>().ok()?.checked_mul(10u128.checked_pow(exponent.parse().ok()?)?)
        }
        None => text.parse().ok(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const GOOD: &str = "
contract A is B, C.D(1) {
    /// @notice First
    function f(uint a, S[] calldata) external view only(x) returns (bool ok) { g(); revert E(1, 2); }
    mapping(address owner => mapping(uint => bool)) public seen;
    uint constant N = 2 ** 3 + 1;
    event Ev(address indexed who, bytes32[N] data) anonymous;
    function h() public {}
}
interface I { function z() external; }";

    fn names(unit: &Unit, contract: usize) -> Vec<&str> {
        unit.contracts[contract].items.functions.iter().map(|f| f.name.name.as_str()).collect()
    }

    #[test]
    fn parses_declarations() {
        let unit = parse(GOOD);
        assert!(unit.problems.is_empty(), "{:?}", unit.problems);
        let a = &unit.contracts[0];
        assert_eq!(a.bases.iter().map(|b| b.0.join(".")).collect::<Vec<_>>(), ["B", "C.D"]);
        let f = &a.items.functions[0];
        assert_eq!((f.mutability, f.visibility), (Mutability::View, Visibility::External));
        assert_eq!(f.doc.as_deref(), Some("@notice First"));
        assert_eq!(f.returns[0].name, "ok");
        assert!(f.refs.contains(&Ref { kind: RefKind::Call(2), member: false, path: vec!["E".into()] }));
        assert!(f.refs.contains(&Ref { kind: RefKind::Call(1), member: false, path: vec!["only".into()] }));
        assert!(a.items.events[0].anonymous && a.items.events[0].params[0].indexed);
        assert_eq!(names(&unit, 1), ["z"]);
    }

    #[test]
    fn a_missing_brace_costs_no_declaration() {
        let unit = parse(&GOOD.replacen("revert E(1, 2); }", "revert E(1, 2);", 1));
        assert_eq!(names(&unit, 0), ["f", "h"]);
        assert_eq!(unit.contracts[0].items.variables.len(), 2);
        assert_eq!(names(&unit, 1), ["z"]);
        assert_eq!(unit.problems.len(), 1);
    }

    #[test]
    fn an_extra_brace_costs_no_declaration() {
        let unit = parse(&GOOD.replacen("revert E(1, 2); }", "revert E(1, 2); }}", 1));
        assert_eq!(names(&unit, 0), ["f", "h"]);
        assert_eq!(names(&unit, 1), ["z"]);
        assert_eq!(unit.problems.len(), 1);
    }

    #[test]
    fn an_unfinished_base_list_keeps_the_contract() {
        for header in
            ["contract A is", "contract A is B,", "contract A is B, C.", "contract A is B C", "contract A is B("]
        {
            let unit = parse(&format!("{header} {{ function f() external {{}} }} contract Z {{}}"));
            assert_eq!(names(&unit, 0), ["f"], "{header}");
            assert_eq!(unit.contracts.len(), 2, "{header}");
            assert!(!unit.problems.is_empty(), "{header}");
        }
    }

    #[test]
    fn a_half_typed_header_keeps_its_last_complete_signature() {
        let broken = GOOD.replacen("uint a, S[] calldata)", "uint a, S[", 1);
        let mut unit = parse(&broken);
        assert_eq!(names(&unit, 0), ["h"]);
        unit.carry_over(&parse(GOOD));
        assert_eq!(names(&unit, 0), ["h", "f"]);
        let f = &unit.contracts[0].items.functions[1];
        assert_eq!(&broken[f.name.span.start..f.name.span.end], "f");
        assert_eq!(f.params.len(), 2);
    }

    #[test]
    fn deep_nesting_is_refused_without_exhausting_the_stack() {
        let deep = 200_000;
        for (open, middle, close) in [
            ("mapping(uint => ", "uint", ")"),
            ("function(", "uint", ")"),
            ("uint[", "1", "]"),
            ("uint[(", "1", ")]"),
            ("uint[-", "1", "]"),
        ] {
            let ty = format!("{}{middle}{}", open.repeat(deep), close.repeat(deep));
            let unit = parse(&format!("contract A {{ {ty} x; function f() external {{}} }} contract Z {{}}"));
            assert!(!unit.problems.is_empty(), "{open}");
            assert_eq!(names(&unit, 0), ["f"], "{open}");
        }
        let long = format!("contract A {{ uint[{}1] x; uint{} y; }}", "1 + ".repeat(deep), "[1]".repeat(deep));
        assert_eq!(parse(&long).contracts.len(), 1);
    }

    #[test]
    fn never_panics_or_stalls_on_truncated_or_spliced_input() {
        for start in 0..GOOD.len() {
            for end in (start..GOOD.len()).step_by(7) {
                parse(&GOOD[start..end]);
                parse(&format!("{}{}", &GOOD[..start], &GOOD[end..]));
            }
        }
    }
}
