//! Recursive descent parser. It accepts a superset of Solidity 0.8 and never guesses: any
//! construct it does not know is an error, which sends the module to the real compiler.
use crate::ast::*;
use crate::lexer::{Doc, Lexer, Tok, K};
use std::collections::HashMap;
use std::rc::Rc;

pub type Res<T> = Result<T, String>;

/// Bounds recursion on hostile input.
const MAX_DEPTH: u32 = 200;
/// Bounds the depth of trees built by a loop, such as `a + b + c`.
const MAX_CHAIN: u32 = 400;

#[derive(Default)]
pub struct Interner {
    ids: HashMap<Rc<str>, Sym>,
    names: Vec<Rc<str>>,
}

impl Interner {
    pub fn new() -> Self {
        let mut i = Interner::default();
        i.get("");
        i
    }
    pub fn get(&mut self, s: &str) -> Sym {
        if let Some(&id) = self.ids.get(s) {
            return id;
        }
        let rc: Rc<str> = s.into();
        self.names.push(rc.clone());
        self.ids.insert(rc, self.names.len() as u32 - 1);
        self.names.len() as u32 - 1
    }
    pub fn find(&self, s: &str) -> Option<Sym> {
        self.ids.get(s).copied()
    }
    pub fn str(&self, id: Sym) -> &str {
        &self.names[id as usize]
    }
}

#[derive(Clone, Copy)]
struct Mark {
    p: usize,
    cur: Tok,
    doc: Option<Doc>,
}

pub struct Parser<'a> {
    src: &'a [u8],
    lx: Lexer<'a>,
    cur: Tok,
    doc: Option<Doc>,
    names: &'a mut Interner,
    depth: u32,
}

const RESERVED: &[&str] = &[
    "abstract", "after", "alias", "anonymous", "apply", "as", "assembly", "auto", "break", "byte", "calldata",
    "case", "catch", "constant", "constructor", "continue", "contract", "copyof", "default", "define", "do",
    "else", "emit", "enum", "event", "external", "fallback", "final", "for", "function", "if", "immutable",
    "implements", "import", "in", "indexed", "inline", "interface", "internal", "is", "let", "library",
    "macro", "mapping", "match", "memory", "modifier", "mutable", "null", "of", "override", "partial",
    "pragma", "private", "promise", "public", "pure", "receive", "reference", "relocatable", "return",
    "returns", "sealed", "sizeof", "static", "storage", "struct", "supports", "switch", "try", "typedef",
    "typeof", "unchecked", "using", "var", "view", "virtual", "while",
];
/// Reserved, but also usable as names in some positions.
const SOFT: &[&str] = &["receive", "fallback"];

fn op_name(s: &[u8]) -> Option<&'static str> {
    const ALL: [&str; 32] = [
        "+", "-", "*", "/", "%", "**", "<<", ">>", ">>>", "|", "&", "^", "~", "!", "==", "!=", "<", ">", "<=",
        ">=", "&&", "||", "++", "--", "=", "+=", "-=", "*=", "/=", "%=", "|=", "&=",
    ];
    ALL.iter().find(|o| o.as_bytes() == s).copied()
}

fn elem(s: &str) -> Option<Elem> {
    let bits = |t: &str, d: u16| -> Option<u16> {
        if t.is_empty() {
            return Some(d);
        }
        if t.starts_with('0') {
            return None;
        }
        t.parse::<u16>().ok().filter(|n| *n >= 8 && *n <= 256 && n % 8 == 0)
    };
    Some(match s {
        "bool" => Elem::Bool,
        "address" => Elem::Address,
        "string" => Elem::Str,
        "bytes" => Elem::Bytes,
        _ => {
            if let Some(t) = s.strip_prefix("uint") {
                Elem::Uint(bits(t, 256)?)
            } else if let Some(t) = s.strip_prefix("int") {
                Elem::Int(bits(t, 256)?)
            } else {
                let t = s.strip_prefix("bytes")?;
                if t.starts_with('0') {
                    return None;
                }
                Elem::FixedBytes(t.parse::<u8>().ok().filter(|n| (1..=32).contains(n))?)
            }
        }
    })
}

/// Binary operator precedence, higher binds tighter.
fn prec(op: &str) -> u8 {
    match op {
        "||" => 1,
        "&&" => 2,
        "==" | "!=" => 3,
        "<" | ">" | "<=" | ">=" => 4,
        "|" => 5,
        "^" => 6,
        "&" => 7,
        "<<" | ">>" | ">>>" => 8,
        "+" | "-" => 9,
        "*" | "/" | "%" => 10,
        "**" => 11,
        _ => 0,
    }
}

impl<'a> Parser<'a> {
    pub fn new(src: &'a [u8], at: usize, names: &'a mut Interner) -> Self {
        let mut lx = Lexer::new(src, at);
        let cur = lx.next();
        let doc = lx.doc;
        Parser { src, lx, cur, doc, names, depth: 0 }
    }

    fn mark(&self) -> Mark {
        Mark { p: self.lx.p, cur: self.cur, doc: self.doc }
    }
    fn reset(&mut self, m: Mark) {
        self.lx.p = m.p;
        self.cur = m.cur;
        self.doc = m.doc;
    }
    fn bump(&mut self) -> Tok {
        let t = self.cur;
        self.cur = self.lx.next();
        self.doc = self.lx.doc;
        t
    }
    fn text(&self) -> &'a [u8] {
        &self.src[self.cur.s as usize..self.cur.e as usize]
    }
    fn word(&self) -> &'a str {
        std::str::from_utf8(self.text()).unwrap_or("")
    }
    fn is(&self, s: &str) -> bool {
        matches!(self.cur.k, K::Id | K::Op) && self.text() == s.as_bytes()
    }
    fn eat(&mut self, s: &str) -> bool {
        let hit = self.is(s);
        if hit {
            self.bump();
        }
        hit
    }
    fn fail<T>(&self, what: &str) -> Res<T> {
        let line = 1 + self.src[..self.cur.s as usize].iter().filter(|c| **c == b'\n').count();
        let got: String = String::from_utf8_lossy(self.text()).chars().take(24).collect();
        Err(format!("line {line}: expected {what}, found `{got}`"))
    }
    fn need(&mut self, s: &str) -> Res<()> {
        if self.eat(s) { Ok(()) } else { self.fail(&format!("`{s}`")) }
    }
    fn is_name(&self) -> bool {
        self.cur.k == K::Id && {
            let w = self.word();
            (!RESERVED.contains(&w) || SOFT.contains(&w)) && elem(w).is_none()
        }
    }
    fn name(&mut self) -> Res<Sym> {
        if !self.is_name() {
            return self.fail("a name");
        }
        let w = self.word();
        self.bump();
        Ok(self.names.get(w))
    }
    fn opt_name(&mut self) -> Sym {
        if self.is_name() { self.name().unwrap_or(0) } else { 0 }
    }
    fn path(&mut self) -> Res<Path> {
        let mut p = vec![self.name()?];
        while self.is(".") {
            self.bump();
            p.push(self.member()?);
        }
        Ok(p)
    }
    /// A name after a dot. `address` is allowed there, as in `this.f.address`.
    fn member(&mut self) -> Res<Sym> {
        if self.cur.k == K::Id && (self.is_name() || self.is("address")) {
            let w = self.word();
            self.bump();
            return Ok(self.names.get(w));
        }
        self.fail("a member name")
    }
    fn deeper(&mut self) -> Res<()> {
        self.depth += 1;
        if self.depth > MAX_DEPTH { Err("nesting is too deep".into()) } else { Ok(()) }
    }

    // ---- files ----

    pub fn file(&mut self) -> Res<File> {
        let mut f = File::default();
        while self.cur.k != K::Eof {
            let doc = self.doc;
            if self.is("pragma") {
                self.bump();
                let version = self.is("solidity");
                let start = self.cur.e;
                while !self.is(";") {
                    if self.cur.k == K::Eof {
                        return self.fail("`;`");
                    }
                    self.bump();
                }
                if version {
                    f.pragmas.push((start, self.cur.s));
                }
                self.bump();
            } else if self.is("import") {
                let i = self.import()?;
                f.imports.push(i);
            } else if self.is("abstract") || self.is("contract") || self.is("interface") || self.is("library") {
                self.contract(&mut f, doc)?;
            } else if self.eat("function") {
                let func = self.function(None, FnKind::Free, doc)?;
                f.funcs.push(func);
            } else {
                self.common(&mut f, None, doc)?;
            }
        }
        Ok(f)
    }

    fn string_value(&mut self) -> Res<String> {
        if self.cur.k != K::Str || !matches!(self.src[self.cur.s as usize], b'"' | b'\'') {
            return self.fail("a path");
        }
        let raw = &self.text()[1..self.text().len() - 1];
        if raw.contains(&b'\\') {
            return Err("escape sequence in an import path".into());
        }
        let v = std::str::from_utf8(raw).map_err(|_| "import path is not UTF-8")?.to_owned();
        self.bump();
        Ok(v)
    }

    fn import(&mut self) -> Res<Import> {
        self.need("import")?;
        let mut unit = None;
        let mut names = None;
        let path;
        if self.cur.k == K::Str {
            path = self.string_value()?;
            if self.eat("as") {
                unit = Some(self.name()?);
            }
        } else {
            if self.eat("*") {
                self.need("as")?;
                unit = Some(self.name()?);
            } else {
                self.need("{")?;
                let mut list = vec![];
                while !self.is("}") {
                    let a = self.name()?;
                    let b = if self.eat("as") { self.name()? } else { a };
                    list.push((a, b));
                    if !self.eat(",") {
                        break;
                    }
                }
                self.need("}")?;
                names = Some(list);
            }
            self.need("from")?;
            path = self.string_value()?;
        }
        self.need(";")?;
        Ok(Import { path, unit, names })
    }

    /// Declarations allowed both at file level and inside a contract.
    fn common(&mut self, f: &mut File, contract: Option<u32>, doc: Option<Doc>) -> Res<()> {
        if self.eat("struct") {
            let name = self.name()?;
            self.need("{")?;
            let mut fields = vec![];
            while !self.eat("}") {
                let ty = self.type_name()?;
                let name = self.name()?;
                self.need(";")?;
                fields.push(Param { name, ty, storage: false, indexed: false });
            }
            f.structs.push(Struct { contract, name, fields });
        } else if self.eat("enum") {
            let name = self.name()?;
            self.need("{")?;
            let mut values = vec![];
            while !self.is("}") {
                values.push(self.name()?);
                if !self.eat(",") {
                    break;
                }
            }
            self.need("}")?;
            f.enums.push(Enum { contract, name, values });
        } else if self.eat("using") {
            let u = self.using(contract)?;
            f.usings.push(u);
        } else if self.eat("event") {
            let name = self.name()?;
            let params = self.params()?;
            let anonymous = self.eat("anonymous");
            self.need(";")?;
            f.events.push(Signal { contract, name, params, anonymous, doc });
        } else if self.is("error") && self.signal_ahead() {
            self.bump();
            let name = self.name()?;
            let params = self.params()?;
            self.need(";")?;
            f.errors.push(Signal { contract, name, params, anonymous: false, doc });
        } else if self.is("type") && self.udvt_ahead() {
            self.bump();
            let name = self.name()?;
            self.need("is")?;
            let TypeName::Elem(under) = self.type_name()? else {
                return self.fail("an elementary type");
            };
            self.need(";")?;
            f.udvts.push(Udvt { contract, name, under });
        } else {
            let v = self.variable(contract, doc)?;
            f.vars.push(v);
        }
        Ok(())
    }

    /// `error Name(` rather than a variable whose type is named `error`.
    fn signal_ahead(&mut self) -> bool {
        let m = self.mark();
        self.bump();
        let hit = self.is_name() && {
            self.bump();
            self.is("(")
        };
        self.reset(m);
        hit
    }
    fn udvt_ahead(&mut self) -> bool {
        let m = self.mark();
        self.bump();
        let hit = self.is_name() && {
            self.bump();
            self.is("is")
        };
        self.reset(m);
        hit
    }

    fn using(&mut self, contract: Option<u32>) -> Res<Using> {
        let mut list = vec![];
        let braced = self.eat("{");
        if braced {
            loop {
                let p = self.path()?;
                let op = if self.eat("as") {
                    let op = op_name(self.text());
                    if op.is_none() {
                        return self.fail("an operator");
                    }
                    self.bump();
                    op
                } else {
                    None
                };
                list.push((p, op));
                if !self.eat(",") {
                    break;
                }
            }
            self.need("}")?;
        } else {
            list.push((self.path()?, None));
        }
        self.need("for")?;
        let target = if self.eat("*") { None } else { Some(self.type_name()?) };
        let global = self.eat("global");
        self.need(";")?;
        Ok(Using { contract, list, braced, target, global })
    }

    fn contract(&mut self, f: &mut File, doc: Option<Doc>) -> Res<()> {
        let is_abstract = self.eat("abstract");
        let kind = if self.eat("contract") {
            CKind::Contract
        } else if self.eat("interface") {
            CKind::Interface
        } else {
            self.need("library")?;
            CKind::Library
        };
        let name = self.name()?;
        let mut bases = vec![];
        loop {
            if self.eat("is") {
                loop {
                    let p = self.path()?;
                    let args = if self.is("(") { self.args()?.0 } else { vec![] };
                    bases.push((p, args));
                    if !self.eat(",") {
                        break;
                    }
                }
            } else if self.is("layout") {
                self.bump();
                self.need("at")?;
                self.expr()?;
            } else {
                break;
            }
        }
        self.need("{")?;
        let id = f.contracts.len() as u32;
        f.contracts.push(Contract { name, kind, is_abstract, bases, doc });
        while !self.eat("}") {
            let doc = self.doc;
            // `function (...)` without a name is the type of a variable.
            if self.is("function") && !self.call_ahead() {
                self.bump();
                let func = self.function(Some(id), FnKind::Ordinary, doc)?;
                f.funcs.push(func);
            } else if self.eat("constructor") {
                let func = self.function(Some(id), FnKind::Constructor, doc)?;
                f.funcs.push(func);
            } else if self.eat("modifier") {
                let func = self.function(Some(id), FnKind::Modifier, doc)?;
                f.funcs.push(func);
            } else if (self.is("fallback") || self.is("receive")) && self.call_ahead() {
                let kind = if self.is("receive") { FnKind::Receive } else { FnKind::Fallback };
                self.bump();
                let func = self.function(Some(id), kind, doc)?;
                f.funcs.push(func);
            } else {
                self.common(f, Some(id), doc)?;
            }
        }
        Ok(())
    }

    fn call_ahead(&mut self) -> bool {
        let m = self.mark();
        self.bump();
        let hit = self.is("(");
        self.reset(m);
        hit
    }

    fn mutability(&mut self) -> Option<Mutab> {
        for (w, m) in [("pure", Mutab::Pure), ("view", Mutab::View), ("payable", Mutab::Payable)] {
            if self.eat(w) {
                return Some(m);
            }
        }
        None
    }

    fn override_list(&mut self) -> Res<()> {
        if self.eat("(") {
            loop {
                self.path()?;
                if !self.eat(",") {
                    break;
                }
            }
            self.need(")")?;
        }
        Ok(())
    }

    fn function(&mut self, contract: Option<u32>, kind: FnKind, doc: Option<Doc>) -> Res<Func> {
        let name = if matches!(kind, FnKind::Ordinary | FnKind::Free | FnKind::Modifier) { self.name()? } else { 0 };
        let mut f = Func {
            contract,
            name,
            kind,
            vis: if kind == FnKind::Ordinary { Vis::Public } else { Vis::Internal },
            mutab: Mutab::NonPayable,
            is_virtual: false,
            params: vec![],
            returns: vec![],
            mods: vec![],
            body: None,
            doc,
        };
        if kind != FnKind::Modifier || self.is("(") {
            f.params = self.params()?;
        }
        loop {
            if let Some(m) = self.mutability() {
                f.mutab = m;
            } else if self.eat("public") {
                f.vis = Vis::Public;
            } else if self.eat("external") {
                f.vis = Vis::External;
            } else if self.eat("internal") {
                f.vis = Vis::Internal;
            } else if self.eat("private") {
                f.vis = Vis::Private;
            } else if self.eat("virtual") {
                f.is_virtual = true;
            } else if self.eat("override") {
                self.override_list()?;
            } else if self.eat("returns") {
                f.returns = self.params()?;
            } else if self.is("{") {
                f.body = Some(self.cur.s);
                if !self.lx.skip_braces() {
                    return self.fail("a closed body");
                }
                self.bump();
                return Ok(f);
            } else if self.eat(";") {
                return Ok(f);
            } else {
                let p = self.path()?;
                let args = if self.is("(") { self.args()?.0 } else { vec![] };
                f.mods.push((p, args));
            }
        }
    }

    fn variable(&mut self, contract: Option<u32>, doc: Option<Doc>) -> Res<Var> {
        let ty = self.type_name()?;
        let mut v = Var { contract, name: 0, ty, public: false, private: false, constant: false, init: None, doc };
        loop {
            if self.eat("public") {
                v.public = true;
            } else if self.eat("constant") {
                v.constant = true;
            } else if self.eat("private") {
                v.private = true;
            } else if self.eat("override") {
                self.override_list()?;
            } else if self.eat("internal") || self.eat("immutable") {
                // No effect on the interface.
            } else if self.is("transient") {
                // `transient` is also a legal variable name.
                let m = self.mark();
                self.bump();
                if self.is(";") || self.is("=") {
                    self.reset(m);
                    break;
                }
            } else {
                break;
            }
        }
        v.name = self.name()?;
        if self.eat("=") {
            v.init = Some(self.cur.s);
            self.expr()?;
        }
        self.need(";")?;
        Ok(v)
    }

    fn params(&mut self) -> Res<Vec<Param>> {
        self.need("(")?;
        let mut out = vec![];
        while !self.is(")") {
            out.push(self.param()?);
            if !self.eat(",") {
                break;
            }
        }
        self.need(")")?;
        Ok(out)
    }

    fn param(&mut self) -> Res<Param> {
        let ty = self.type_name()?;
        let mut p = Param { name: 0, ty, storage: false, indexed: false };
        loop {
            if self.eat("storage") {
                p.storage = true;
            } else if self.eat("indexed") {
                p.indexed = true;
            } else if !self.eat("memory") && !self.eat("calldata") {
                break;
            }
        }
        p.name = self.opt_name();
        Ok(p)
    }

    pub fn type_name(&mut self) -> Res<TypeName> {
        self.deeper()?;
        let mut t = if let Some(e) = (self.cur.k == K::Id).then(|| elem(self.word())).flatten() {
            self.bump();
            if e == Elem::Address && self.eat("payable") { TypeName::Elem(Elem::Payable) } else { TypeName::Elem(e) }
        } else if self.eat("mapping") {
            self.need("(")?;
            let k = self.type_name()?;
            let kn = self.opt_name();
            self.need("=>")?;
            let v = self.type_name()?;
            let vn = self.opt_name();
            self.need(")")?;
            TypeName::Map(Box::new((k, kn, v, vn)))
        } else if self.eat("function") {
            TypeName::Func(Box::new(self.func_type()?))
        } else {
            TypeName::Path(self.path()?)
        };
        while self.eat("[") {
            let len = if self.is("]") { None } else { Some(Box::new(self.expr()?)) };
            self.need("]")?;
            t = TypeName::Array(Box::new(t), len);
        }
        self.depth -= 1;
        Ok(t)
    }

    fn func_type(&mut self) -> Res<FuncType> {
        let params = self.params()?;
        let mut t = FuncType { params, returns: vec![], external: false, mutab: Mutab::NonPayable };
        loop {
            if let Some(m) = self.mutability() {
                t.mutab = m;
            } else if self.eat("external") {
                t.external = true;
            } else if self.eat("internal") {
                t.external = false;
            } else if self.eat("returns") {
                t.returns = self.params()?;
            } else {
                return Ok(t);
            }
        }
    }

    // ---- statements ----

    pub fn block(&mut self) -> Res<Stmt> {
        self.need("{")?;
        let mut out = vec![];
        while !self.eat("}") {
            if self.cur.k == K::Eof {
                return self.fail("`}`");
            }
            out.push(self.stmt()?);
        }
        Ok(Stmt::Block(out))
    }

    fn stmt(&mut self) -> Res<Stmt> {
        self.deeper()?;
        let s = self.stmt_inner()?;
        self.depth -= 1;
        Ok(s)
    }

    fn stmt_inner(&mut self) -> Res<Stmt> {
        if self.is("{") {
            return self.block();
        }
        if self.eat("unchecked") {
            return self.block();
        }
        if self.eat("if") {
            self.need("(")?;
            let c = self.expr()?;
            self.need(")")?;
            let a = Box::new(self.stmt()?);
            let b = if self.eat("else") { Some(Box::new(self.stmt()?)) } else { None };
            return Ok(Stmt::If(c, a, b));
        }
        if self.eat("while") {
            self.need("(")?;
            let c = self.expr()?;
            self.need(")")?;
            return Ok(Stmt::Loop(None, vec![c], Box::new(self.stmt()?)));
        }
        if self.eat("do") {
            let b = self.stmt()?;
            self.need("while")?;
            self.need("(")?;
            let c = self.expr()?;
            self.need(")")?;
            self.need(";")?;
            return Ok(Stmt::Loop(None, vec![c], Box::new(b)));
        }
        if self.eat("for") {
            self.need("(")?;
            let init = if self.eat(";") { None } else { Some(Box::new(self.simple()?)) };
            let mut es = vec![];
            if !self.is(";") {
                es.push(self.expr()?);
            }
            self.need(";")?;
            if !self.is(")") {
                es.push(self.expr()?);
            }
            self.need(")")?;
            return Ok(Stmt::Loop(init, es, Box::new(self.stmt()?)));
        }
        if self.eat("return") {
            let e = if self.is(";") { None } else { Some(self.expr()?) };
            self.need(";")?;
            return Ok(Stmt::Return(e));
        }
        if self.eat("continue") || self.eat("break") {
            self.need(";")?;
            return Ok(Stmt::Nop);
        }
        if self.eat("emit") {
            let e = self.expr()?;
            self.need(";")?;
            return Ok(Stmt::Emit(e));
        }
        if self.is("revert") {
            let m = self.mark();
            self.bump();
            if self.is_name() {
                let e = self.expr()?;
                self.need(";")?;
                return Ok(Stmt::Revert(e));
            }
            self.reset(m);
        }
        if self.eat("try") {
            let e = self.expr()?;
            let mut arms = vec![];
            let ps = if self.eat("returns") { self.params()? } else { vec![] };
            arms.push((ps, self.block()?));
            while self.eat("catch") {
                self.opt_name();
                let ps = if self.is("(") { self.params()? } else { vec![] };
                arms.push((ps, self.block()?));
            }
            return Ok(Stmt::Try(e, arms));
        }
        if self.eat("assembly") {
            if self.cur.k == K::Str {
                self.bump();
            }
            if self.is("(") {
                self.args()?;
            }
            if !self.is("{") {
                return self.fail("`{`");
            }
            if !self.lx.skip_braces() {
                return self.fail("a closed assembly block");
            }
            self.bump();
            return Ok(Stmt::Nop);
        }
        if self.is("_") {
            let m = self.mark();
            self.bump();
            if self.eat(";") {
                return Ok(Stmt::Nop);
            }
            self.reset(m);
        }
        self.simple()
    }

    /// A variable declaration or an expression, with its semicolon.
    fn simple(&mut self) -> Res<Stmt> {
        let m = self.mark();
        let depth = self.depth;
        if self.is("(") {
            if let Ok(s) = self.tuple_decl() {
                return Ok(s);
            }
            self.reset(m);
            self.depth = depth;
        } else if self.cur.k == K::Id && !self.is("new") && !self.is("delete") {
            if let Ok(p) = self.param() {
                if p.name != 0 && (self.is("=") || self.is(";")) {
                    let init = if self.eat("=") { Some(self.expr()?) } else { None };
                    self.need(";")?;
                    return Ok(Stmt::Let(vec![Some(p)], init));
                }
            }
            self.reset(m);
            self.depth = depth;
        }
        let e = self.expr()?;
        self.need(";")?;
        Ok(Stmt::Expr(e))
    }

    fn tuple_decl(&mut self) -> Res<Stmt> {
        self.need("(")?;
        let mut vars = vec![];
        let mut any = false;
        loop {
            if self.is(",") || self.is(")") {
                vars.push(None);
            } else {
                let p = self.param()?;
                if p.name == 0 {
                    return self.fail("a variable name");
                }
                vars.push(Some(p));
                any = true;
            }
            if !self.eat(",") {
                break;
            }
        }
        self.need(")")?;
        self.need("=")?;
        if !any {
            return self.fail("a declaration");
        }
        let e = self.expr()?;
        self.need(";")?;
        Ok(Stmt::Let(vars, Some(e)))
    }

    // ---- expressions ----

    pub fn expr(&mut self) -> Res<Expr> {
        self.deeper()?;
        let l = self.binary(1)?;
        let e = if self.eat("?") {
            let a = self.expr()?;
            self.need(":")?;
            Expr::Cond(Box::new(l), Box::new(a), Box::new(self.expr()?))
        } else if self.cur.k == K::Op
            && matches!(
                self.text(),
                b"=" | b"+=" | b"-=" | b"*=" | b"/=" | b"%=" | b"|=" | b"&=" | b"^=" | b"<<=" | b">>=" | b">>>="
            )
        {
            self.bump();
            Expr::Assign(Box::new(l), Box::new(self.expr()?))
        } else {
            l
        };
        self.depth -= 1;
        Ok(e)
    }

    fn binary(&mut self, min: u8) -> Res<Expr> {
        let mut l = self.unary()?;
        let mut n = 0;
        while self.cur.k == K::Op {
            let Some(op) = op_name(self.text()) else { break };
            let p = prec(op);
            if p == 0 || p < min {
                break;
            }
            n += 1;
            if n > MAX_CHAIN {
                return Err("expression is too long".into());
            }
            self.bump();
            // `**` groups to the right.
            let r = if op == "**" { self.binary(p)? } else { self.binary(p + 1)? };
            l = Expr::Bin(op, Box::new(l), Box::new(r));
        }
        Ok(l)
    }

    fn unary(&mut self) -> Res<Expr> {
        self.deeper()?;
        let mut hit = None;
        if self.cur.k == K::Op {
            hit = ["!", "~", "-", "++", "--"].into_iter().find(|o| self.is(o));
        } else if self.is("delete") {
            hit = Some("delete");
        }
        let e = if let Some(op) = hit {
            self.bump();
            Expr::Un(op, Box::new(self.unary()?))
        } else {
            self.postfix()?
        };
        self.depth -= 1;
        Ok(e)
    }

    fn args(&mut self) -> Res<(Vec<Expr>, Option<Vec<Sym>>)> {
        self.need("(")?;
        let mut out = vec![];
        let mut names = None;
        if self.is("{") {
            let (e, n) = self.named()?;
            out = e;
            names = Some(n);
        } else {
            while !self.is(")") {
                out.push(self.expr()?);
                if !self.eat(",") {
                    break;
                }
            }
        }
        self.need(")")?;
        Ok((out, names))
    }

    fn named(&mut self) -> Res<(Vec<Expr>, Vec<Sym>)> {
        self.need("{")?;
        let (mut es, mut ns) = (vec![], vec![]);
        while !self.is("}") {
            ns.push(self.name()?);
            self.need(":")?;
            es.push(self.expr()?);
            if !self.eat(",") {
                break;
            }
        }
        self.need("}")?;
        Ok((es, ns))
    }

    /// `{name:` or `{}` after a callee, as opposed to the block of a `try` statement.
    fn options_ahead(&mut self) -> bool {
        let m = self.mark();
        self.bump();
        let hit = self.is_name() && {
            self.bump();
            self.is(":")
        };
        self.reset(m);
        hit
    }

    fn postfix(&mut self) -> Res<Expr> {
        let mut e = self.primary()?;
        for _ in 0..MAX_CHAIN {
            if self.eat(".") {
                e = Expr::Member(Box::new(e), self.member()?);
            } else if self.is("(") {
                let (a, n) = self.args()?;
                e = Expr::Call(Box::new(e), a, n);
            } else if self.is("{") && self.options_ahead() {
                let (es, _) = self.named()?;
                e = Expr::Opts(Box::new(e), es);
            } else if self.eat("[") {
                if self.eat("]") {
                    e = Expr::Index(Box::new(e), None);
                    continue;
                }
                let a = if self.is(":") { None } else { Some(self.expr()?) };
                if self.eat(":") {
                    let b = if self.is("]") { None } else { Some(self.expr()?) };
                    e = Expr::Slice(Box::new(e), a.into_iter().chain(b).collect());
                } else {
                    e = Expr::Index(Box::new(e), a.map(Box::new));
                }
                self.need("]")?;
            } else if self.is("++") || self.is("--") {
                self.bump();
                e = Expr::Un("++", Box::new(e));
            } else {
                return Ok(e);
            }
        }
        Err("expression is too long".into())
    }

    fn number(&mut self) -> Res<Expr> {
        let t: String = self.word().chars().filter(|c| *c != '_').collect();
        self.bump();
        let mut n = Num { value: None, hex: None };
        if let Some(h) = t.strip_prefix("0x").or_else(|| t.strip_prefix("0X")) {
            n.hex = Some(h.len() as u32);
            n.value = i128::from_str_radix(h, 16).ok();
        } else {
            let (m, x) = t.split_once(['e', 'E']).unwrap_or((&t, "0"));
            let (i, frac) = m.split_once('.').unwrap_or((m, ""));
            let scale = x.parse::<i64>().unwrap_or(i64::MAX).checked_sub(frac.len() as i64);
            n.value = format!("{i}{frac}").parse::<i128>().ok().and_then(|v| match scale {
                Some(s) if (0..39).contains(&s) => v.checked_mul(10i128.pow(s as u32)),
                Some(s) if (-38..0).contains(&s) => {
                    let d = 10i128.pow((-s) as u32);
                    (v % d == 0).then_some(v / d)
                }
                _ => None,
            });
        }
        for (u, k) in [
            ("wei", 1i128),
            ("gwei", 1_000_000_000),
            ("ether", 1_000_000_000_000_000_000),
            ("seconds", 1),
            ("minutes", 60),
            ("hours", 3600),
            ("days", 86400),
            ("weeks", 604800),
        ] {
            if self.eat(u) {
                n.value = n.value.and_then(|v| v.checked_mul(k));
                n.hex = None;
                break;
            }
        }
        Ok(Expr::Num(n))
    }

    fn primary(&mut self) -> Res<Expr> {
        let kind = self.cur.k;
        match kind {
            K::Num => self.number(),
            K::Str | K::Hex => {
                let mut n = 0;
                while self.cur.k == kind {
                    n += self.string_len();
                    self.bump();
                }
                Ok(Expr::Str(n))
            }
            K::Op if self.eat("(") => {
                let mut v = vec![];
                loop {
                    if self.is(",") || self.is(")") {
                        v.push(None);
                    } else {
                        v.push(Some(self.expr()?));
                    }
                    if !self.eat(",") {
                        break;
                    }
                }
                self.need(")")?;
                if v.len() == 1 && v[0].is_none() {
                    v.clear();
                }
                Ok(Expr::Tuple(v))
            }
            K::Op if self.eat("[") => {
                let mut v = vec![];
                loop {
                    v.push(self.expr()?);
                    if !self.eat(",") {
                        break;
                    }
                }
                self.need("]")?;
                Ok(Expr::List(v))
            }
            K::Id => {
                if self.eat("new") {
                    return Ok(Expr::New(self.type_name()?));
                }
                if self.eat("true") || self.eat("false") {
                    return Ok(Expr::Bool);
                }
                if self.eat("payable") {
                    return Ok(Expr::Type(TypeName::Elem(Elem::Payable)));
                }
                if self.is("mapping") || self.is("function") {
                    return Ok(Expr::Type(self.type_name()?));
                }
                if let Some(e) = elem(self.word()) {
                    self.bump();
                    let e = if e == Elem::Address && self.eat("payable") { Elem::Payable } else { e };
                    return Ok(Expr::Type(TypeName::Elem(e)));
                }
                Ok(Expr::Id(self.name()?))
            }
            _ => self.fail("an expression"),
        }
    }

    /// Byte length of the current literal after escapes.
    fn string_len(&self) -> u32 {
        let t = self.text();
        let start = t.iter().position(|c| matches!(c, b'"' | b'\'')).unwrap_or(0) + 1;
        let t = &t[start..t.len() - 1];
        if self.cur.k == K::Hex {
            return t.iter().filter(|c| **c != b'_').count() as u32 / 2;
        }
        let (mut i, mut n) = (0, 0);
        while i < t.len() {
            if t[i] != b'\\' {
                (i, n) = (i + 1, n + 1);
                continue;
            }
            match t.get(i + 1) {
                Some(b'x') => (i, n) = (i + 4, n + 1),
                Some(b'u') => {
                    let v = t.get(i + 2..i + 6).and_then(|h| std::str::from_utf8(h).ok());
                    let v = v.and_then(|h| u32::from_str_radix(h, 16).ok()).unwrap_or(0);
                    (i, n) = (i + 6, n + if v < 0x80 { 1 } else if v < 0x800 { 2 } else { 3 });
                }
                Some(b'\n') => i += 2,
                Some(b'\r') => i += if t.get(i + 2) == Some(&b'\n') { 3 } else { 2 },
                _ => (i, n) = (i + 2, n + 1),
            }
        }
        n
    }
}
