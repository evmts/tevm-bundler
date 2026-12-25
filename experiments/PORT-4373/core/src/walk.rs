//! Which errors and events a contract can reach.
//!
//! The compiler lists errors and events that reachable code uses in the ABI, even when a
//! library declares them. This module follows calls with a small type inference. When it
//! cannot decide which function a call means, it records every candidate. The result is used
//! only if all candidates lead to the same ABI, otherwise the module is left to the compiler.
use crate::ast::*;
use crate::sema::*;
use std::cell::RefCell;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::rc::Rc;

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug, PartialOrd, Ord)]
pub enum Edge {
    /// Exactly this function or modifier.
    To(Ref),
    /// The most derived override of this function.
    Virtual(Ref),
    /// The next implementation after this contract in the inheritance order.
    Super(Ref, Ref),
    Uses(Ref),
}

#[derive(Default)]
pub struct Summary {
    sure: Vec<Edge>,
    /// Each entry is a set of alternatives, of which one or none applies.
    maybe: Vec<Vec<Edge>>,
    /// Why this code cannot be followed.
    lost: Option<String>,
}

#[derive(Default)]
pub struct Used {
    pub errors: BTreeSet<Ref>,
    pub events: BTreeSet<Ref>,
}

/// A function that a call could mean. `edge` is None for calls that leave the contract.
#[derive(Clone)]
struct Cand {
    edge: Option<Edge>,
    params: Vec<Ty>,
    names: Vec<Sym>,
    returns: Vec<Ty>,
    /// Certain to apply to the receiver.
    fits: bool,
}

/// What an expression is, beyond a plain value.
#[derive(Clone)]
enum V {
    Val(Ty),
    /// Integer literal: value if known, and digit count if written in hexadecimal.
    Lit(Option<i128>, Option<u32>),
    Str(u32),
    Type(Ty),
    /// `type(T)`
    Meta(Ty),
    New(Ty),
    Module(u32),
    Super,
    Signal(Ref),
    Fns(Rc<Vec<Cand>>),
    Builtin(&'static str),
    Tuple(Vec<V>),
    Unknown,
}

#[derive(PartialEq, Clone, Copy)]
enum Fit {
    Yes,
    No,
    Maybe,
}

pub struct Walker<'s, 'a> {
    s: &'s Sema<'a>,
    memo: RefCell<HashMap<Ref, Rc<Summary>>>,
}

fn e(x: Elem) -> V {
    V::Val(Ty::Elem(x))
}
const B32: Elem = Elem::FixedBytes(32);

impl<'s, 'a> Walker<'s, 'a> {
    pub fn new(s: &'s Sema<'a>) -> Self {
        Walker { s, memo: Default::default() }
    }

    fn summary(&self, f: Ref) -> Rc<Summary> {
        if let Some(v) = self.memo.borrow().get(&f) {
            return v.clone();
        }
        let func = self.s.func(f);
        let mut b = Body::new(self.s, self.s.scope_of(f));
        for p in func.params.iter().chain(&func.returns) {
            b.declare(p);
        }
        for (path, args) in &func.mods {
            for a in args {
                b.value(a);
            }
            match self.s.lookup_path(path, b.scope).first() {
                Some(r) if r.k == RK::Func => {
                    let edge = if path.len() == 1 { Edge::Virtual(*r) } else { Edge::To(*r) };
                    b.out.sure.push(edge);
                }
                Some(r) if r.k == RK::Contract => {}
                _ => b.lose("an unknown modifier"),
            }
        }
        if let Some(at) = func.body {
            match self.s.parse_body(f.f, at) {
                Ok(s) => b.stmt(&s),
                Err(e) => b.lose(&e),
            }
        }
        let v = Rc::new(b.out);
        self.memo.borrow_mut().insert(f, v.clone());
        v
    }

    /// Resolves an edge for one most derived contract.
    fn target(&self, lin: &[Ref], e: Edge) -> Option<Ref> {
        let same = |a: Ref, b: Ref| {
            let (x, y) = (self.s.func(a), self.s.func(b));
            x.name == y.name && x.kind == y.kind && (x.kind == FnKind::Modifier || self.s.sig(a).params == self.s.sig(b).params)
        };
        let find = |from: usize, f: Ref, body: bool| {
            let name = self.s.func(f).name;
            lin[from..].iter().find_map(|c| {
                let own = self.s.own(c.f, Some(c.i), name).iter();
                own.copied().find(|r| r.k == RK::Func && same(*r, f) && (!body || self.s.func(*r).body.is_some()))
            })
        };
        match e {
            Edge::To(f) => Some(f),
            Edge::Virtual(f) => {
                let (_, c) = self.s.named(f);
                let open = self.s.func(f).is_virtual || c.is_some_and(|c| self.s.contract(c).kind == CKind::Interface);
                if open { find(0, f, false) } else { Some(f) }
            }
            Edge::Super(c, f) => find(lin.iter().position(|x| *x == c)? + 1, f, true),
            Edge::Uses(_) => None,
        }
    }

    /// Adds to `used` the errors and events reachable from the given functions and from
    /// everything that runs at construction of `c`.
    pub fn used(&self, c: Ref, entries: &[Ref], mut used: Used) -> Result<Used, String> {
        let lin = self.s.lin(c).ok_or("the inheritance order is unknown")?;
        let mut sure: Vec<Edge> = entries.iter().map(|f| Edge::To(*f)).collect();
        let mut maybe: Vec<Edge> = vec![];
        let add = |s: &Summary, sure: &mut Vec<Edge>, maybe: &mut Vec<Edge>| -> Result<(), String> {
            sure.extend(&s.sure);
            maybe.extend(s.maybe.iter().flatten());
            s.lost.clone().map_or(Ok(()), Err)
        };
        for b in lin.iter() {
            let a = self.s.ast(b.f);
            let own = |c: Option<u32>| c == Some(b.i);
            for (i, f) in a.funcs.iter().enumerate() {
                if own(f.contract) && f.kind == FnKind::Constructor {
                    sure.push(Edge::To(Ref { k: RK::Func, f: b.f, i: i as u32 }));
                }
            }
            let mut body = Body::new(self.s, Scope { file: b.f, contract: Some(*b) });
            for v in a.vars.iter().filter(|v| own(v.contract) && !v.constant) {
                if let Some(at) = v.init {
                    match self.s.parse_expr(b.f, at) {
                        Ok(x) => drop(body.value(&x)),
                        Err(x) => body.lose(&x),
                    }
                }
            }
            for (_, args) in &self.s.contract(*b).bases {
                args.iter().for_each(|x| drop(body.value(x)));
            }
            add(&body.out, &mut sure, &mut maybe)?;
        }
        let mut seen: HashSet<Ref> = HashSet::new();
        let mut certain = true;
        loop {
            let Some(edge) = (if certain { sure.pop() } else { maybe.pop().or_else(|| sure.pop()) }) else {
                if !certain || maybe.is_empty() {
                    return Ok(used);
                }
                certain = false;
                continue;
            };
            if let Edge::Uses(r) = edge {
                let new = if r.k == RK::Event { used.events.insert(r) } else { used.errors.insert(r) };
                if new && !certain {
                    return Err(format!("cannot tell whether `{}` is used", self.s.qualified(r)));
                }
                continue;
            }
            let Some(f) = self.target(&lin, edge) else {
                return Err("cannot find an overridden function".into());
            };
            if seen.insert(f) {
                add(&self.summary(f), &mut sure, &mut maybe)?;
            }
        }
    }
}

struct Body<'s, 'a> {
    s: &'s Sema<'a>,
    scope: Scope,
    locals: Vec<(Sym, Ty)>,
    out: Summary,
}

impl<'s, 'a> Body<'s, 'a> {
    fn new(s: &'s Sema<'a>, scope: Scope) -> Self {
        Body { s, scope, locals: vec![], out: Summary::default() }
    }
    fn lose(&mut self, why: &str) {
        self.out.lost.get_or_insert_with(|| why.to_owned());
    }
    fn declare(&mut self, p: &Param) {
        if p.name != 0 {
            let t = self.s.ty(&p.ty, self.scope);
            self.locals.push((p.name, t));
        }
    }

    // ---- statements ----

    fn stmt(&mut self, s: &Stmt) {
        let depth = self.locals.len();
        match s {
            Stmt::Block(v) => v.iter().for_each(|s| match s {
                Stmt::Let(vars, init) => self.bind(vars, init.as_ref()),
                s => self.stmt(s),
            }),
            Stmt::If(c, a, b) => {
                self.value(c);
                self.stmt(a);
                if let Some(b) = b {
                    self.stmt(b);
                }
            }
            Stmt::Loop(init, es, body) => {
                match init.as_deref() {
                    Some(Stmt::Let(vars, init)) => self.bind(vars, init.as_ref()),
                    Some(s) => self.stmt(s),
                    None => {}
                }
                es.iter().for_each(|e| drop(self.value(e)));
                self.stmt(body);
            }
            Stmt::Return(x) => {
                if let Some(x) = x {
                    self.value(x);
                }
            }
            Stmt::Emit(x) | Stmt::Revert(x) => match x {
                Expr::Call(f, args, _) => {
                    args.iter().for_each(|a| drop(self.value(a)));
                    let want = if matches!(s, Stmt::Emit(_)) { RK::Event } else { RK::Error };
                    let hits: Vec<Ref> = dotted(f).map_or(vec![], |p| self.s.lookup_path(&p, self.scope));
                    let hits: Vec<Edge> = hits.into_iter().filter(|r| r.k == want).map(Edge::Uses).collect();
                    match hits[..] {
                        [] => self.lose("an unknown event or error"),
                        [one] => self.out.sure.push(one),
                        // Overloaded events: decided by argument types.
                        _ => self.overloaded(hits, args),
                    }
                }
                _ => self.lose("an unusual emit or revert"),
            },
            Stmt::Try(x, arms) => {
                self.value(x);
                for (ps, b) in arms {
                    ps.iter().for_each(|p| self.declare(p));
                    self.stmt(b);
                    self.locals.truncate(depth);
                }
            }
            Stmt::Let(vars, init) => self.bind(vars, init.as_ref()),
            Stmt::Expr(x) => drop(self.value(x)),
            Stmt::Nop => {}
        }
        self.locals.truncate(depth);
    }

    fn bind(&mut self, vars: &[Option<Param>], init: Option<&Expr>) {
        if let Some(x) = init {
            self.value(x);
        }
        vars.iter().flatten().for_each(|p| self.declare(p));
    }

    fn overloaded(&mut self, hits: Vec<Edge>, args: &[Expr]) {
        let cands: Vec<Cand> = hits
            .into_iter()
            .map(|h| {
                let params = if let Edge::Uses(r) = h { self.s.sig(r).params.clone() } else { vec![] };
                Cand { edge: Some(h), params, names: vec![], returns: vec![], fits: true }
            })
            .collect();
        let mut quiet = Body { s: self.s, scope: self.scope, locals: self.locals.clone(), out: Summary::default() };
        let tys: Vec<V> = args.iter().map(|a| quiet.value(a)).collect();
        self.choose(&cands, &tys, None);
    }

    // ---- expressions ----

    /// Evaluates an expression whose value is used. A function named without a call counts as
    /// used, because its pointer can be called later.
    fn value(&mut self, x: &Expr) -> V {
        match self.infer(x) {
            V::Fns(c) => {
                self.record(&c.iter().collect::<Vec<_>>());
                match &c[..] {
                    [one] => V::Val(Ty::Func(Rc::new(FTy {
                        params: one.params.clone(),
                        returns: one.returns.clone(),
                        external: one.edge.is_none(),
                        mutab: Mutab::NonPayable,
                    }))),
                    _ => V::Unknown,
                }
            }
            v => v,
        }
    }

    fn record(&mut self, c: &[&Cand]) {
        let edges: Vec<Edge> = c.iter().filter_map(|c| c.edge).collect();
        if c.len() == 1 && c[0].fits {
            self.out.sure.extend(edges);
        } else if !edges.is_empty() {
            self.out.maybe.push(edges);
        }
    }

    /// Picks the overload that a call means and records it. Returns its result.
    fn choose(&mut self, cands: &[Cand], args: &[V], names: Option<&[Sym]>) -> V {
        let mut live: Vec<(&Cand, bool)> = vec![];
        for c in cands {
            if c.params.len() != args.len() {
                continue;
            }
            let mut fit = Fit::Yes;
            for (i, a) in args.iter().enumerate() {
                let p = match names {
                    None => &c.params[i],
                    Some(n) => match c.names.iter().position(|x| *x == n[i]) {
                        Some(j) => &c.params[j],
                        None => {
                            fit = Fit::No;
                            break;
                        }
                    },
                };
                match self.fits(a, p) {
                    Fit::No => {
                        fit = Fit::No;
                        break;
                    }
                    Fit::Maybe => fit = Fit::Maybe,
                    Fit::Yes => {}
                }
            }
            if fit != Fit::No {
                live.push((c, fit == Fit::Yes));
            }
        }
        if live.is_empty() {
            if cands.iter().all(|c| c.fits) {
                self.lose("a call that matches no known function");
            }
            return V::Unknown;
        }
        let list: Vec<&Cand> = live.iter().map(|(c, _)| *c).collect();
        // A lone overload must be the one, even if an argument type is unknown.
        self.record(&list);
        let first = &list[0].returns;
        if list.iter().all(|c| c.returns == *first) { many(first.iter().cloned().map(V::Val).collect()) } else { V::Unknown }
    }

    fn func_cand(&self, r: Ref, edge: Option<Edge>) -> Cand {
        let sig = self.s.sig(r);
        Cand {
            edge,
            params: sig.params.clone(),
            names: self.s.func(r).params.iter().map(|p| p.name).collect(),
            returns: sig.returns.clone(),
            fits: true,
        }
    }

    /// The meaning of a name that resolved to declarations.
    fn refs(&mut self, v: &[Ref], edge: impl Fn(Ref) -> Option<Edge>) -> V {
        let Some(&r) = v.first() else { return V::Unknown };
        match r.k {
            RK::Func => {
                let fs = v.iter().filter(|r| r.k == RK::Func);
                V::Fns(Rc::new(fs.map(|r| self.func_cand(*r, edge(*r))).collect()))
            }
            RK::Var => V::Val(self.s.ty(&self.s.var(r).ty, self.s.scope_of(r))),
            RK::Event | RK::Error => {
                if v.len() > 1 {
                    self.lose("an overloaded error or event");
                }
                V::Signal(r)
            }
            RK::Module => V::Module(r.f),
            _ => V::Type(self.s.as_type(r)),
        }
    }

    fn infer(&mut self, x: &Expr) -> V {
        match x {
            Expr::Id(n) => self.ident(*n),
            Expr::Member(b, n) => self.member(b, *n),
            Expr::Call(f, args, names) => self.call(f, args, names.as_deref()),
            Expr::Opts(f, es) => {
                es.iter().for_each(|x| drop(self.value(x)));
                self.infer(f)
            }
            Expr::Index(b, i) => {
                let b = self.value(b);
                if let (V::Type(t), None) = (&b, i) {
                    return V::Type(Ty::Array(Rc::new(t.clone()), None));
                }
                if let (V::Type(t), Some(i)) = (&b, i) {
                    let n = self.s.constant(i, self.scope, 0);
                    return V::Type(n.map_or(Ty::Unknown, |n| Ty::Array(Rc::new(t.clone()), Some(n))));
                }
                if let Some(i) = i {
                    self.value(i);
                }
                match b {
                    V::Val(Ty::Array(t, _)) => V::Val((*t).clone()),
                    V::Val(Ty::Map(m)) => V::Val(m.1.clone()),
                    V::Val(Ty::Elem(Elem::Bytes | Elem::FixedBytes(_))) => e(Elem::FixedBytes(1)),
                    _ => V::Unknown,
                }
            }
            Expr::Slice(b, es) => {
                es.iter().for_each(|x| drop(self.value(x)));
                self.value(b)
            }
            Expr::Un(op, a) => {
                let v = self.value(a);
                if matches!(*op, "-" | "~") {
                    self.operator(op, &[&v]);
                }
                match (*op, v) {
                    ("!", _) => e(Elem::Bool),
                    ("-", V::Lit(n, _)) => V::Lit(n.and_then(i128::checked_neg), None),
                    ("~", V::Lit(..)) => V::Lit(None, None),
                    ("delete", _) => V::Tuple(vec![]),
                    (_, v) => v,
                }
            }
            Expr::Bin(op, a, b) => {
                let (a, b) = (self.value(a), self.value(b));
                self.operator(op, &[&a, &b]);
                binary(op, a, b)
            }
            Expr::Assign(a, b) => {
                let l = self.value(a);
                self.value(b);
                l
            }
            Expr::Cond(c, a, b) => {
                self.value(c);
                let (a, b) = (mobile(self.value(a)), mobile(self.value(b)));
                match (&a, &b) {
                    (V::Val(x), V::Val(y)) if x == y => a,
                    (V::Val(x), V::Val(y)) => match (self.convert(x, y), self.convert(y, x)) {
                        (Fit::Yes, _) => b,
                        (_, Fit::Yes) => a,
                        _ => V::Unknown,
                    },
                    _ => V::Unknown,
                }
            }
            Expr::Tuple(v) => {
                let mut out: Vec<V> = v.iter().map(|x| x.as_ref().map_or(V::Unknown, |x| self.value(x))).collect();
                if out.len() == 1 { out.remove(0) } else { V::Tuple(out) }
            }
            Expr::List(v) => {
                let t: Vec<V> = v.iter().map(|x| mobile(self.value(x))).collect();
                match (&t[0], t.len()) {
                    (V::Val(first), n) if t.iter().all(|x| matches!(x, V::Val(y) if y == first)) => {
                        V::Val(Ty::Array(Rc::new(first.clone()), Some(n as i128)))
                    }
                    _ => V::Unknown,
                }
            }
            Expr::Num(n) => V::Lit(n.value, n.hex),
            Expr::Str(n) => V::Str(*n),
            Expr::Bool => e(Elem::Bool),
            Expr::Type(t) => V::Type(self.s.ty(t, self.scope)),
            Expr::New(t) => V::New(self.s.ty(t, self.scope)),
        }
    }

    fn ident(&mut self, n: Sym) -> V {
        if let Some((_, t)) = self.locals.iter().rev().find(|(m, _)| *m == n) {
            return V::Val(t.clone());
        }
        let refs = self.s.lookup(n, self.scope);
        if !refs.is_empty() {
            let s = self.s;
            return self.refs(&refs, |r| {
                let (_, c) = s.named(r);
                let inherits = c.is_some_and(|c| s.contract(c).kind != CKind::Library);
                Some(if inherits { Edge::Virtual(r) } else { Edge::To(r) })
            });
        }
        let name = self.s.text(n);
        const BUILTIN: &[&str] = &[
            "msg", "block", "tx", "abi", "type", "keccak256", "sha256", "ripemd160", "ecrecover", "addmod",
            "mulmod", "gasleft", "blockhash", "blobhash", "assert", "require", "revert", "selfdestruct", "erc7201",
        ];
        match name.as_str() {
            "this" => self.scope.contract.map_or(V::Unknown, |c| V::Val(Ty::Contract(c))),
            "super" => V::Super,
            "now" => V::Val(UINT),
            _ => match BUILTIN.iter().find(|b| **b == name) {
                Some(b) => V::Builtin(b),
                None => {
                    self.lose(&format!("the unknown name `{name}`"));
                    V::Unknown
                }
            },
        }
    }

    fn member(&mut self, b: &Expr, n: Sym) -> V {
        let base = self.value(b);
        let name = self.s.text(n);
        let s = self.s;
        match base {
            V::Module(f) => {
                let refs = s.file_lookup(f, n);
                if refs.is_empty() {
                    self.lose(&format!("the unknown name `{name}`"));
                }
                self.refs(&refs, |r| Some(Edge::To(r)))
            }
            V::Type(Ty::Contract(c)) => {
                let refs = s.members(c, n);
                let library = s.contract(c).kind == CKind::Library;
                let base = self.scope.contract.is_some_and(|me| s.derives(me, c));
                if refs.is_empty() {
                    self.lose(&format!("the unknown name `{name}`"));
                }
                self.refs(&refs, |r| {
                    let vis = s.func(r).vis;
                    let inside = if library { vis < Vis::Public } else { base && vis != Vis::External };
                    inside.then_some(Edge::To(r))
                })
            }
            V::Type(Ty::Enum(r)) => V::Val(Ty::Enum(r)),
            V::Type(Ty::Udvt(r)) if name == "wrap" || name == "unwrap" => {
                let (udvt, under) = (Ty::Udvt(r), Ty::Elem(s.ast(r.f).udvts[r.i as usize].under));
                let (p, q) = if name == "wrap" { (under, udvt) } else { (udvt, under) };
                V::Fns(Rc::new(vec![Cand { edge: None, params: vec![p], names: vec![], returns: vec![q], fits: true }]))
            }
            V::Type(Ty::Elem(x @ (Elem::Bytes | Elem::Str))) if name == "concat" => {
                V::Builtin(if x == Elem::Bytes { "bytes.concat" } else { "string.concat" })
            }
            V::Super => {
                let Some(me) = self.scope.contract else { return V::Unknown };
                let mut refs: Vec<Ref> = vec![];
                for b in s.lin(me).iter().flat_map(|l| l.iter().skip(1)) {
                    for &r in s.own(b.f, Some(b.i), n) {
                        let dup = refs.iter().any(|o| s.sig(*o).params == s.sig(r).params);
                        if r.k == RK::Func && !dup && s.func(r).vis != Vis::External {
                            refs.push(r);
                        }
                    }
                }
                if refs.is_empty() {
                    self.lose("an unknown super function");
                }
                self.refs(&refs, |r| Some(Edge::Super(me, r)))
            }
            V::Meta(t) => match name.as_str() {
                "min" | "max" => V::Val(t),
                "interfaceId" => e(Elem::FixedBytes(4)),
                "name" => e(Elem::Str),
                _ => e(Elem::Bytes),
            },
            V::Builtin(o) => match (o, name.as_str()) {
                ("msg", "sender") | ("tx", "origin") => e(Elem::Address),
                ("block", "coinbase") => e(Elem::Payable),
                ("msg", "data") => e(Elem::Bytes),
                ("msg", "sig") => e(Elem::FixedBytes(4)),
                ("msg" | "tx" | "block", _) => V::Val(UINT),
                ("abi", "decode") => V::Builtin("abi.decode"),
                ("abi", _) => V::Builtin("abi.encode"),
                _ => V::Unknown,
            },
            V::Signal(_) => e(if self.is_event(b) { B32 } else { Elem::FixedBytes(4) }),
            other => self.instance(other, n, &name),
        }
    }

    fn is_event(&self, b: &Expr) -> bool {
        dotted(b).is_some_and(|p| self.s.lookup_path(&p, self.scope).first().is_some_and(|r| r.k == RK::Event))
    }

    /// A member of a value: a field, an external function, or a library function attached by
    /// `using for`.
    fn instance(&mut self, base: V, n: Sym, name: &str) -> V {
        let s = self.s;
        let mut cands: Vec<Cand> = vec![];
        let ty = match &base {
            V::Val(t) => Some(t.clone()),
            V::Unknown => Some(Ty::Unknown),
            _ => None,
        };
        match ty.as_ref() {
            Some(Ty::Struct(r)) => {
                if let Some((_, t)) = s.fields(*r).into_iter().find(|(m, _)| *m == n) {
                    return V::Val(t);
                }
            }
            Some(Ty::Contract(c)) => {
                for r in s.members(*c, n) {
                    if r.k == RK::Func && s.func(r).vis >= Vis::Public {
                        cands.push(self.func_cand(r, None));
                    } else if r.k == RK::Var && s.var(r).public {
                        if let Some((params, returns)) = self.getter(r) {
                            cands.push(Cand { edge: None, params, names: vec![], returns, fits: true });
                        }
                    }
                }
            }
            Some(Ty::Elem(Elem::Address | Elem::Payable)) => match name {
                "balance" => return V::Val(UINT),
                "code" => return e(Elem::Bytes),
                "codehash" => return e(B32),
                "call" | "delegatecall" | "staticcall" => return V::Builtin("address.call"),
                "transfer" => return V::Builtin("address.transfer"),
                "send" => return V::Builtin("address.send"),
                _ => {}
            },
            Some(Ty::Elem(Elem::Bytes | Elem::FixedBytes(_))) if name == "length" => return V::Val(UINT),
            Some(Ty::Elem(Elem::Bytes)) if name == "push" || name == "pop" => return V::Builtin("push"),
            Some(Ty::Array(..)) if name == "length" => return V::Val(UINT),
            Some(Ty::Array(..)) if name == "push" || name == "pop" => return V::Builtin("push"),
            Some(Ty::Func(_)) => match name {
                "selector" => return e(Elem::FixedBytes(4)),
                "address" => return e(Elem::Address),
                _ => {}
            },
            _ => {}
        }
        self.attached(&base, n, &mut cands);
        if ty == Some(Ty::Unknown) {
            // The receiver may also have an ordinary member of this name.
            return if cands.is_empty() { V::Unknown } else { V::Fns(Rc::new(cands)) };
        }
        if cands.is_empty() {
            self.lose(&format!("the unknown member `{name}`"));
            return V::Unknown;
        }
        V::Fns(Rc::new(cands))
    }

    fn getter(&self, r: Ref) -> Option<(Vec<Ty>, Vec<Ty>)> {
        let mut t = self.s.ty(&self.s.var(r).ty, self.s.scope_of(r));
        let mut params = vec![];
        loop {
            t = match t {
                Ty::Map(m) => {
                    params.push(m.0.clone());
                    m.1.clone()
                }
                Ty::Array(b, _) => {
                    params.push(UINT);
                    (*b).clone()
                }
                Ty::Struct(r) => {
                    let f = self.s.fields(r).into_iter().map(|f| f.1);
                    return Some((params, f.filter(|t| !matches!(t, Ty::Map(_) | Ty::Array(..))).collect()));
                }
                t => return Some((params, vec![t])),
            }
        }
    }

    /// `using` directives that can apply to code in this scope.
    fn usings(&self) -> Vec<(Scope, &'a Using, bool)> {
        let s = self.s;
        let me = self.scope;
        let mut out = vec![];
        for u in &s.ast(me.file).usings {
            if u.contract.is_none() || u.contract == me.contract.map(|c| c.i) {
                let contract = u.contract.map(|i| Ref { k: RK::Contract, f: me.file, i });
                out.push((Scope { file: me.file, contract }, u, false));
            }
        }
        for &(f, i) in &s.globals {
            if f != me.file {
                out.push((Scope { file: f, contract: None }, &s.ast(f).usings[i as usize], true));
            }
        }
        out
    }

    fn attached(&self, recv: &V, n: Sym, out: &mut Vec<Cand>) {
        let s = self.s;
        let unknown = match recv {
            V::Val(t) => has_unknown(t),
            V::Unknown => true,
            _ => false,
        };
        let mut seen: Vec<Ref> = vec![];
        for (at, u, _) in self.usings() {
            let mut sure = true;
            if let Some(t) = &u.target {
                let t = s.ty(t, at);
                if t == Ty::Unknown || unknown {
                    sure = false;
                } else if !matches!(recv, V::Val(r) if *r == t) {
                    continue;
                }
            }
            for (path, op) in &u.list {
                if op.is_some() || (u.braced && path.last() != Some(&n)) {
                    continue;
                }
                let refs = s.lookup_path(path, at);
                let fns = match refs.first() {
                    Some(r) if !u.braced && r.k == RK::Contract => s.own(r.f, Some(r.i), n).to_vec(),
                    _ if u.braced => refs,
                    _ => vec![],
                };
                for r in fns {
                    if r.k != RK::Func || seen.contains(&r) || s.func(r).params.is_empty() {
                        continue;
                    }
                    let mut c = self.func_cand(r, (s.func(r).vis < Vis::Public).then_some(Edge::To(r)));
                    let own = c.params.remove(0);
                    c.names.remove(0);
                    let fit = self.fits(recv, &own);
                    if fit == Fit::No {
                        continue;
                    }
                    c.fits = sure && fit == Fit::Yes;
                    seen.push(r);
                    out.push(c);
                }
            }
        }
    }

    /// Records the functions behind a user-defined operator.
    fn operator(&mut self, op: &str, args: &[&V]) {
        let is_udvt = |v: &&V| matches!(v, V::Val(Ty::Udvt(_)));
        let open = |v: &&V| matches!(v, V::Unknown) || matches!(v, V::Val(t) if has_unknown(t));
        let known = args.iter().find(|v| is_udvt(v));
        if known.is_none() && !args.iter().any(open) {
            return;
        }
        let s = self.s;
        let mut hits: Vec<Edge> = vec![];
        for &(f, i) in &s.globals {
            let u = &s.ast(f).usings[i as usize];
            let at = Scope { file: f, contract: None };
            if let (Some(V::Val(t)), Some(target)) = (known, &u.target) {
                if s.ty(target, at) != *t {
                    continue;
                }
            }
            for (path, o) in &u.list {
                if *o != Some(op) {
                    continue;
                }
                let fns = s.lookup_path(path, at).into_iter().filter(|r| r.k == RK::Func);
                let fns = fns.filter(|r| s.func(*r).params.len() == args.len());
                hits.extend(fns.map(Edge::To));
            }
        }
        hits.sort();
        hits.dedup();
        match (known.is_some(), hits.len()) {
            (true, 1) => self.out.sure.push(hits[0]),
            (true, 0) => self.lose("an unknown operator"),
            (_, 0) => {}
            _ => self.out.maybe.push(hits),
        }
    }

    fn call(&mut self, f: &Expr, args: &[Expr], names: Option<&[Sym]>) -> V {
        let callee = self.infer(f);
        let vals: Vec<V> = args.iter().map(|a| self.value(a)).collect();
        match callee {
            V::Fns(c) => self.choose(&c, &vals, names),
            V::Type(t) | V::New(t) => V::Val(t),
            V::Val(Ty::Func(t)) => many(t.returns.iter().cloned().map(V::Val).collect()),
            V::Signal(r) => {
                self.out.sure.push(Edge::Uses(r));
                V::Tuple(vec![])
            }
            V::Builtin(b) => match b {
                "type" => match vals.first() {
                    Some(V::Type(t)) => V::Meta(t.clone()),
                    _ => V::Unknown,
                },
                "keccak256" | "sha256" | "blockhash" | "blobhash" => e(B32),
                "ripemd160" => e(Elem::FixedBytes(20)),
                "ecrecover" => e(Elem::Address),
                "addmod" | "mulmod" | "gasleft" | "erc7201" => V::Val(UINT),
                "abi.encode" | "bytes.concat" => e(Elem::Bytes),
                "string.concat" => e(Elem::Str),
                "abi.decode" => match vals.into_iter().nth(1) {
                    Some(V::Type(t)) => V::Val(t),
                    Some(V::Tuple(v)) => {
                        V::Tuple(v.into_iter().map(|v| if let V::Type(t) = v { V::Val(t) } else { V::Unknown }).collect())
                    }
                    _ => V::Unknown,
                },
                "address.call" => V::Tuple(vec![e(Elem::Bool), e(Elem::Bytes)]),
                "address.send" => e(Elem::Bool),
                "push" => V::Unknown,
                _ => V::Tuple(vec![]),
            },
            _ => V::Unknown,
        }
    }

    // ---- conversions ----

    fn fits(&self, v: &V, to: &Ty) -> Fit {
        match v {
            V::Val(t) => self.convert(t, to),
            V::Unknown => Fit::Maybe,
            _ if has_unknown(to) => Fit::Maybe,
            V::Lit(n, hex) => match (to, n) {
                (Ty::Elem(Elem::Uint(b)), Some(n)) => yes(*n >= 0 && (*b >= 127 || *n < 1i128 << b)),
                (Ty::Elem(Elem::Int(b)), Some(n)) => {
                    yes(*b >= 128 || (*n < 1i128 << (b - 1) && *n >= -(1i128 << (b - 1))))
                }
                (Ty::Elem(Elem::Uint(_) | Elem::Int(_)), None) if *hex == Some(40) => Fit::No,
                (Ty::Elem(Elem::Uint(_) | Elem::Int(_)), None) => Fit::Maybe,
                (Ty::Elem(Elem::FixedBytes(b)), n) => yes(*n == Some(0) || *hex == Some(2 * u32::from(*b))),
                (Ty::Elem(Elem::Address), _) => yes(*hex == Some(40)),
                _ => Fit::No,
            },
            V::Str(n) => match to {
                Ty::Elem(Elem::Str | Elem::Bytes) => Fit::Yes,
                Ty::Elem(Elem::FixedBytes(b)) => yes(*n <= u32::from(*b)),
                _ => Fit::No,
            },
            V::Tuple(_) | V::Type(_) => Fit::No,
            _ => Fit::Maybe,
        }
    }

    fn convert(&self, a: &Ty, b: &Ty) -> Fit {
        if has_unknown(a) || has_unknown(b) {
            return Fit::Maybe;
        }
        match (a, b) {
            _ if a == b => Fit::Yes,
            (Ty::Elem(Elem::Payable), Ty::Elem(Elem::Address)) => Fit::Yes,
            (Ty::Elem(Elem::Uint(x)), Ty::Elem(Elem::Uint(y))) => yes(x <= y),
            (Ty::Elem(Elem::Int(x)), Ty::Elem(Elem::Int(y))) => yes(x <= y),
            (Ty::Elem(Elem::FixedBytes(x)), Ty::Elem(Elem::FixedBytes(y))) => yes(x <= y),
            (Ty::Contract(x), Ty::Contract(y)) => yes(self.s.derives(*x, *y)),
            (Ty::Func(_), Ty::Func(_)) => Fit::Maybe,
            // References need the same element type. Lengths of fixed arrays are not compared here.
            (Ty::Array(x, Some(_)), Ty::Array(y, Some(_))) if x == y => Fit::Maybe,
            _ => Fit::No,
        }
    }
}

fn yes(b: bool) -> Fit {
    if b { Fit::Yes } else { Fit::No }
}

fn many(mut v: Vec<V>) -> V {
    if v.len() == 1 { v.remove(0) } else { V::Tuple(v) }
}

pub fn has_unknown(t: &Ty) -> bool {
    match t {
        Ty::Unknown => true,
        Ty::Array(b, _) => has_unknown(b),
        Ty::Map(m) => has_unknown(&m.0) || has_unknown(&m.1),
        Ty::Func(f) => f.params.iter().chain(&f.returns).any(has_unknown),
        Ty::Tuple(v) => v.iter().any(has_unknown),
        _ => false,
    }
}

/// The type a literal takes when nothing else decides it.
fn mobile(v: V) -> V {
    match v {
        V::Lit(None, Some(40)) => e(Elem::Address),
        V::Lit(Some(n), _) => {
            let bits = (1..=16u16).map(|b| b * 8);
            let mut fit = bits.filter(|b| if n >= 0 { *b >= 127 || n < 1i128 << b } else { *b >= 128 || n >= -(1i128 << (b - 1)) });
            fit.next().map_or(V::Unknown, |b| e(if n >= 0 { Elem::Uint(b) } else { Elem::Int(b) }))
        }
        V::Lit(None, _) => V::Unknown,
        V::Str(_) => e(Elem::Str),
        v => v,
    }
}

fn binary(op: &str, a: V, b: V) -> V {
    match op {
        "==" | "!=" | "<" | ">" | "<=" | ">=" | "&&" | "||" => return e(Elem::Bool),
        _ => {}
    }
    let shift = matches!(op, "<<" | ">>" | ">>>" | "**");
    match (a, b) {
        (V::Lit(x, _), V::Lit(y, _)) => {
            let v = x.zip(y).and_then(|(x, y)| match op {
                "+" => x.checked_add(y),
                "-" => x.checked_sub(y),
                "*" => x.checked_mul(y),
                "/" if y != 0 && x % y == 0 => Some(x / y),
                "**" => u32::try_from(y).ok().and_then(|y| x.checked_pow(y)),
                "<<" if (0..120).contains(&y) => x.checked_mul(1i128 << y),
                _ => None,
            });
            V::Lit(v, None)
        }
        // A literal base takes the type uint256 or int256.
        (V::Lit(x, _), V::Val(_)) if shift => match x {
            Some(x) => e(if x < 0 { Elem::Int(256) } else { Elem::Uint(256) }),
            None => V::Unknown,
        },
        (V::Val(t), _) if shift => V::Val(t),
        (V::Val(t @ Ty::Elem(_)), V::Lit(Some(n), _)) | (V::Lit(Some(n), _), V::Val(t @ Ty::Elem(_))) => {
            // The literal may need a wider type than the other operand.
            match (&t, mobile(V::Lit(Some(n), None))) {
                (Ty::Elem(Elem::Uint(x)), V::Val(Ty::Elem(Elem::Uint(y)))) if *x >= y => V::Val(t),
                (Ty::Elem(Elem::Int(x)), V::Val(Ty::Elem(Elem::Uint(y)))) if *x > y => V::Val(t),
                (Ty::Elem(Elem::Int(x)), V::Val(Ty::Elem(Elem::Int(y)))) if *x >= y => V::Val(t),
                (Ty::Elem(Elem::FixedBytes(_)), _) => V::Val(t),
                _ => V::Unknown,
            }
        }
        (V::Val(x), V::Val(y)) if x == y => V::Val(x),
        (V::Val(Ty::Elem(x)), V::Val(Ty::Elem(y))) => match (x, y) {
            (Elem::Uint(m), Elem::Uint(n)) => e(Elem::Uint(m.max(n))),
            (Elem::Int(m), Elem::Int(n)) => e(Elem::Int(m.max(n))),
            (Elem::FixedBytes(m), Elem::FixedBytes(n)) => e(Elem::FixedBytes(m.max(n))),
            _ => V::Unknown,
        },
        _ => V::Unknown,
    }
}
