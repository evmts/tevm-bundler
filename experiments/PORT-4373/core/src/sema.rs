//! Names, inheritance and types across files.
use crate::ast::*;
use crate::parser::{Interner, Parser};
use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug, PartialOrd, Ord)]
pub enum RK {
    Contract,
    Func,
    Var,
    Struct,
    Enum,
    Udvt,
    Event,
    Error,
    Module,
}

/// A declaration: file index and index within that file. Files are sorted by path, so this
/// order is also the order in which the compiler numbers declarations.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug, PartialOrd, Ord)]
pub struct Ref {
    pub k: RK,
    pub f: u32,
    pub i: u32,
}

#[derive(Clone, PartialEq, Debug)]
pub struct FTy {
    pub params: Vec<Ty>,
    pub returns: Vec<Ty>,
    pub external: bool,
    pub mutab: Mutab,
}

#[derive(Clone, PartialEq, Debug)]
pub enum Ty {
    Unknown,
    Elem(Elem),
    Contract(Ref),
    Struct(Ref),
    Enum(Ref),
    Udvt(Ref),
    Array(Rc<Ty>, Option<i128>),
    Map(Rc<(Ty, Ty)>),
    Func(Rc<FTy>),
    Tuple(Vec<Ty>),
}

pub const UINT: Ty = Ty::Elem(Elem::Uint(256));

pub struct Unit {
    pub path: Rc<str>,
    pub src: Rc<str>,
    pub ast: Rc<File>,
    /// File index of each import.
    pub imports: Vec<u32>,
}

#[derive(Clone, Copy)]
pub struct Scope {
    pub file: u32,
    pub contract: Option<Ref>,
}

pub struct Sig {
    pub params: Vec<Ty>,
    pub returns: Vec<Ty>,
}

type Memo<K, V> = RefCell<HashMap<K, V>>;

pub struct Sema<'a> {
    pub units: &'a [Unit],
    pub names: RefCell<&'a mut Interner>,
    /// Declarations by contract (or file, when None) and name.
    own: HashMap<(u32, Option<u32>, Sym), Vec<Ref>>,
    lins: Memo<Ref, Option<Rc<Vec<Ref>>>>,
    sigs: Memo<Ref, Rc<Sig>>,
    file_names: Memo<(u32, Sym), Rc<Vec<Ref>>>,
    /// `using ... global` directives in every file.
    pub globals: Vec<(u32, u32)>,
}

impl<'a> Sema<'a> {
    pub fn new(units: &'a [Unit], names: &'a mut Interner) -> Self {
        let mut own: HashMap<(u32, Option<u32>, Sym), Vec<Ref>> = HashMap::new();
        let mut globals = vec![];
        for (f, u) in units.iter().enumerate() {
            let f = f as u32;
            let mut add = |c: Option<u32>, name: Sym, k: RK, i: usize| {
                if name != 0 {
                    own.entry((f, c, name)).or_default().push(Ref { k, f, i: i as u32 });
                }
            };
            let a = &u.ast;
            a.contracts.iter().enumerate().for_each(|(i, d)| add(None, d.name, RK::Contract, i));
            a.funcs.iter().enumerate().for_each(|(i, d)| add(d.contract, d.name, RK::Func, i));
            a.vars.iter().enumerate().for_each(|(i, d)| add(d.contract, d.name, RK::Var, i));
            a.structs.iter().enumerate().for_each(|(i, d)| add(d.contract, d.name, RK::Struct, i));
            a.enums.iter().enumerate().for_each(|(i, d)| add(d.contract, d.name, RK::Enum, i));
            a.udvts.iter().enumerate().for_each(|(i, d)| add(d.contract, d.name, RK::Udvt, i));
            a.events.iter().enumerate().for_each(|(i, d)| add(d.contract, d.name, RK::Event, i));
            a.errors.iter().enumerate().for_each(|(i, d)| add(d.contract, d.name, RK::Error, i));
            for (i, u) in a.usings.iter().enumerate() {
                if u.global {
                    globals.push((f, i as u32));
                }
            }
        }
        Sema {
            units,
            names: RefCell::new(names),
            own,
            lins: Default::default(),
            sigs: Default::default(),
            file_names: Default::default(),
            globals,
        }
    }

    pub fn ast(&self, f: u32) -> &'a File {
        &self.units[f as usize].ast
    }
    pub fn src(&self, f: u32) -> &'a str {
        &self.units[f as usize].src
    }
    pub fn text(&self, s: Sym) -> String {
        self.names.borrow().str(s).to_owned()
    }
    pub fn contract(&self, r: Ref) -> &'a Contract {
        &self.ast(r.f).contracts[r.i as usize]
    }
    pub fn func(&self, r: Ref) -> &'a Func {
        &self.ast(r.f).funcs[r.i as usize]
    }
    pub fn var(&self, r: Ref) -> &'a Var {
        &self.ast(r.f).vars[r.i as usize]
    }
    pub fn signal(&self, r: Ref) -> &'a Signal {
        let a = self.ast(r.f);
        if r.k == RK::Event { &a.events[r.i as usize] } else { &a.errors[r.i as usize] }
    }
    /// Name and enclosing contract of a declaration.
    pub fn named(&self, r: Ref) -> (Sym, Option<Ref>) {
        let a = self.ast(r.f);
        let i = r.i as usize;
        let (n, c) = match r.k {
            RK::Contract => (a.contracts[i].name, None),
            RK::Func => (a.funcs[i].name, a.funcs[i].contract),
            RK::Var => (a.vars[i].name, a.vars[i].contract),
            RK::Struct => (a.structs[i].name, a.structs[i].contract),
            RK::Enum => (a.enums[i].name, a.enums[i].contract),
            RK::Udvt => (a.udvts[i].name, a.udvts[i].contract),
            RK::Event | RK::Error => (self.signal(r).name, self.signal(r).contract),
            RK::Module => (0, None),
        };
        (n, c.map(|i| Ref { k: RK::Contract, f: r.f, i }))
    }
    pub fn scope_of(&self, r: Ref) -> Scope {
        Scope { file: r.f, contract: if r.k == RK::Contract { Some(r) } else { self.named(r).1 } }
    }
    /// `Contract.Name`, or `Name` for a file-level declaration.
    pub fn qualified(&self, r: Ref) -> String {
        let (n, c) = self.named(r);
        match c {
            Some(c) => format!("{}.{}", self.text(self.contract(c).name), self.text(n)),
            None => self.text(n),
        }
    }

    // ---- names ----

    pub fn own(&self, f: u32, c: Option<u32>, name: Sym) -> &[Ref] {
        self.own.get(&(f, c, name)).map_or(&[], |v| v.as_slice())
    }

    fn collect_file(&self, f: u32, name: Sym, seen: &mut Vec<(u32, Sym)>, out: &mut Vec<Ref>) {
        if seen.contains(&(f, name)) {
            return;
        }
        seen.push((f, name));
        for r in self.own(f, None, name) {
            if !out.contains(r) {
                out.push(*r);
            }
        }
        let u = &self.units[f as usize];
        for (imp, &target) in u.ast.imports.iter().zip(&u.imports) {
            match (&imp.unit, &imp.names) {
                (Some(m), _) if *m == name => out.push(Ref { k: RK::Module, f: target, i: 0 }),
                (Some(_), _) => {}
                (None, Some(list)) => {
                    for (from, to) in list {
                        if *to == name {
                            self.collect_file(target, *from, seen, out);
                        }
                    }
                }
                (None, None) => self.collect_file(target, name, seen, out),
            }
        }
    }

    /// Everything `name` means at the top level of a file, including imported names.
    pub fn file_lookup(&self, f: u32, name: Sym) -> Rc<Vec<Ref>> {
        if let Some(v) = self.file_names.borrow().get(&(f, name)) {
            return v.clone();
        }
        let mut out = vec![];
        self.collect_file(f, name, &mut vec![], &mut out);
        let v = Rc::new(out);
        self.file_names.borrow_mut().insert((f, name), v.clone());
        v
    }

    /// Members of a contract and its bases, most derived first. An overridden function hides
    /// the functions it overrides.
    pub fn members(&self, c: Ref, name: Sym) -> Vec<Ref> {
        let mut out: Vec<Ref> = vec![];
        for &b in self.lin(c).iter().flat_map(|l| l.iter()) {
            for &r in self.own(b.f, Some(b.i), name) {
                let private = match r.k {
                    RK::Func => self.func(r).vis == Vis::Private,
                    RK::Var => self.var(r).private,
                    _ => false,
                };
                if private && b != c {
                    continue;
                }
                let hidden = r.k == RK::Func
                    && out.iter().any(|o| {
                        o.k == RK::Func
                            && (self.func(*o).kind == FnKind::Modifier || self.sig(*o).params == self.sig(r).params)
                    });
                if !hidden {
                    out.push(r);
                }
            }
        }
        out
    }

    pub fn lookup(&self, name: Sym, s: Scope) -> Vec<Ref> {
        if let Some(c) = s.contract {
            let v = self.members(c, name);
            if !v.is_empty() {
                return v;
            }
        }
        self.file_lookup(s.file, name).to_vec()
    }

    pub fn lookup_path(&self, p: &[Sym], s: Scope) -> Vec<Ref> {
        let mut v = self.lookup(p[0], s);
        for name in &p[1..] {
            v = match v.first() {
                Some(r) if r.k == RK::Contract => self.members(*r, *name),
                Some(r) if r.k == RK::Module => self.file_lookup(r.f, *name).to_vec(),
                _ => vec![],
            };
        }
        v
    }

    pub fn bases(&self, c: Ref) -> Option<Vec<Ref>> {
        let s = Scope { file: c.f, contract: None };
        self.contract(c)
            .bases
            .iter()
            .map(|(p, _)| self.lookup_path(p, s).into_iter().find(|r| r.k == RK::Contract))
            .collect()
    }

    /// C3 linearization, most derived first. None when a base is missing or the order is
    /// impossible, which the compiler reports as an error.
    pub fn lin(&self, c: Ref) -> Option<Rc<Vec<Ref>>> {
        if let Some(v) = self.lins.borrow().get(&c) {
            return v.clone();
        }
        self.lins.borrow_mut().insert(c, None);
        let v = self.linearize(c).map(Rc::new);
        self.lins.borrow_mut().insert(c, v.clone());
        v
    }

    fn linearize(&self, c: Ref) -> Option<Vec<Ref>> {
        let bases = self.bases(c)?;
        let mut lists: Vec<Vec<Ref>> = vec![];
        for b in bases.iter().rev() {
            lists.push(self.lin(*b)?.to_vec());
        }
        lists.push(std::iter::once(c).chain(bases.iter().rev().copied()).collect());
        let mut out = vec![];
        loop {
            lists.retain(|l| !l.is_empty());
            if lists.is_empty() {
                return Some(out);
            }
            let next = lists.iter().map(|l| l[0]).find(|h| !lists.iter().any(|l| l[1..].contains(h)))?;
            out.push(next);
            for l in &mut lists {
                l.retain(|r| *r != next);
            }
        }
    }

    pub fn derives(&self, c: Ref, base: Ref) -> bool {
        self.lin(c).is_some_and(|l| l.contains(&base))
    }

    // ---- types ----

    pub fn as_type(&self, r: Ref) -> Ty {
        match r.k {
            RK::Contract => Ty::Contract(r),
            RK::Struct => Ty::Struct(r),
            RK::Enum => Ty::Enum(r),
            RK::Udvt => Ty::Udvt(r),
            _ => Ty::Unknown,
        }
    }

    pub fn ty(&self, t: &TypeName, s: Scope) -> Ty {
        match t {
            TypeName::Elem(e) => Ty::Elem(*e),
            TypeName::Path(p) => self.lookup_path(p, s).first().map_or(Ty::Unknown, |r| self.as_type(*r)),
            TypeName::Array(b, None) => Ty::Array(Rc::new(self.ty(b, s)), None),
            TypeName::Array(b, Some(n)) => match self.constant(n, s, 0) {
                Some(n) => Ty::Array(Rc::new(self.ty(b, s)), Some(n)),
                None => Ty::Unknown,
            },
            TypeName::Map(m) => Ty::Map(Rc::new((self.ty(&m.0, s), self.ty(&m.2, s)))),
            TypeName::Func(f) => Ty::Func(Rc::new(FTy {
                params: f.params.iter().map(|p| self.ty(&p.ty, s)).collect(),
                returns: f.returns.iter().map(|p| self.ty(&p.ty, s)).collect(),
                external: f.external,
                mutab: f.mutab,
            })),
        }
    }

    /// Parameter and return types of a function, or parameter types of an event or error.
    pub fn sig(&self, r: Ref) -> Rc<Sig> {
        if let Some(v) = self.sigs.borrow().get(&r) {
            return v.clone();
        }
        let s = self.scope_of(r);
        let tys = |v: &[Param]| v.iter().map(|p| self.ty(&p.ty, s)).collect();
        let v = Rc::new(match r.k {
            RK::Func => Sig { params: tys(&self.func(r).params), returns: tys(&self.func(r).returns) },
            _ => Sig { params: tys(&self.signal(r).params), returns: vec![] },
        });
        self.sigs.borrow_mut().insert(r, v.clone());
        v
    }

    pub fn fields(&self, r: Ref) -> Vec<(Sym, Ty)> {
        let s = self.scope_of(r);
        self.ast(r.f).structs[r.i as usize].fields.iter().map(|p| (p.name, self.ty(&p.ty, s))).collect()
    }

    pub fn parse_expr(&self, f: u32, at: u32) -> Result<Expr, String> {
        Parser::new(self.src(f).as_bytes(), at as usize, &mut self.names.borrow_mut()).expr()
    }
    pub fn parse_body(&self, f: u32, at: u32) -> Result<Stmt, String> {
        Parser::new(self.src(f).as_bytes(), at as usize, &mut self.names.borrow_mut()).block()
    }

    /// Value of an array length. None when it is not a plain integer computation.
    pub fn constant(&self, e: &Expr, s: Scope, depth: u32) -> Option<i128> {
        if depth > 32 {
            return None;
        }
        let ev = |e: &Expr| self.constant(e, s, depth + 1);
        let of = |refs: Vec<Ref>| {
            let r = *refs.first().filter(|r| r.k == RK::Var)?;
            let v = self.var(r);
            let e = self.parse_expr(r.f, v.init.filter(|_| v.constant)?).ok()?;
            self.constant(&e, self.scope_of(r), depth + 1)
        };
        match e {
            Expr::Num(n) => n.value,
            Expr::Tuple(v) if v.len() == 1 => ev(v[0].as_ref()?),
            Expr::Id(n) => of(self.lookup(*n, s)),
            Expr::Member(..) => of(self.lookup_path(&dotted(e)?, s)),
            Expr::Un("-", a) => ev(a)?.checked_neg(),
            Expr::Bin(op, a, b) => {
                let (a, b) = (ev(a)?, ev(b)?);
                match *op {
                    "+" => a.checked_add(b),
                    "-" => a.checked_sub(b),
                    "*" => a.checked_mul(b),
                    "/" if b != 0 && a % b == 0 => Some(a / b),
                    "%" if b > 0 && a >= 0 => Some(a % b),
                    "**" => a.checked_pow(u32::try_from(b).ok()?),
                    "<<" if (0..120).contains(&b) => a.checked_mul(1i128 << b),
                    ">>" if a >= 0 && (0..120).contains(&b) => Some(a >> b),
                    _ => None,
                }
            }
            _ => None,
        }
    }
}

/// `A.B.C` as a path.
pub fn dotted(e: &Expr) -> Option<Path> {
    match e {
        Expr::Id(n) => Some(vec![*n]),
        Expr::Member(b, n) => {
            let mut p = dotted(b)?;
            p.push(*n);
            Some(p)
        }
        _ => None,
    }
}
