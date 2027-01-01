//! ABI and user documentation of one contract, in the order and form the compiler uses.
use crate::ast::*;
use crate::json::{obj, s, J};
use crate::lexer::{doc_text, Doc};
use crate::sema::*;
use crate::walk::{has_unknown, Used, Walker};
use std::cell::RefCell;
use std::collections::{BTreeMap, HashMap};
use std::rc::Rc;
use tiny_keccak::{Hasher, Keccak};

type Tags = Rc<Vec<(String, String)>>;
type Res<T> = Result<T, String>;

pub struct Abi<'s, 'a> {
    s: &'s Sema<'a>,
    walker: Walker<'s, 'a>,
    tags: RefCell<HashMap<Ref, Tags>>,
    /// Events used but declared elsewhere are listed since solc 0.8.20.
    foreign_events: bool,
}

/// An entry of the external interface: a function, or the getter of a public variable.
struct Entry {
    r: Ref,
    name: String,
    signature: String,
    params: Vec<(String, Ty)>,
    returns: Vec<(String, Ty)>,
    mutab: Mutab,
    /// Takes or returns a storage reference, which only library functions can do.
    storage: bool,
}

fn mutability(m: Mutab) -> &'static str {
    match m {
        Mutab::Pure => "pure",
        Mutab::View => "view",
        Mutab::NonPayable => "nonpayable",
        Mutab::Payable => "payable",
    }
}

fn selector(signature: &str) -> [u8; 4] {
    let mut out = [0; 32];
    let mut k = Keccak::v256();
    k.update(signature.as_bytes());
    k.finalize(&mut out);
    [out[0], out[1], out[2], out[3]]
}

impl<'s, 'a> Abi<'s, 'a> {
    pub fn new(s: &'s Sema<'a>, foreign_events: bool) -> Self {
        Abi { s, walker: Walker::new(s), tags: Default::default(), foreign_events }
    }

    // ---- type names ----

    fn elem(e: Elem) -> String {
        match e {
            Elem::Bool => "bool".into(),
            Elem::Address | Elem::Payable => "address".into(),
            Elem::Int(n) => format!("int{n}"),
            Elem::Uint(n) => format!("uint{n}"),
            Elem::FixedBytes(n) => format!("bytes{n}"),
            Elem::Bytes => "bytes".into(),
            Elem::Str => "string".into(),
        }
    }

    /// Type name inside a function signature.
    fn canonical(&self, t: &Ty, lib: bool, depth: u32) -> Res<String> {
        if depth > 32 {
            return Err("a type is nested too deeply".into());
        }
        let go = |t: &Ty| self.canonical(t, lib, depth + 1);
        Ok(match t {
            Ty::Elem(e) => Self::elem(*e),
            Ty::Contract(r) if lib => self.s.qualified(*r),
            Ty::Contract(_) => "address".into(),
            Ty::Enum(r) if lib => self.s.qualified(*r),
            Ty::Enum(_) => "uint8".into(),
            Ty::Udvt(r) => Self::elem(self.s.ast(r.f).udvts[r.i as usize].under),
            Ty::Struct(r) if lib => self.s.qualified(*r),
            Ty::Struct(r) => {
                let f: Res<Vec<String>> = self.s.fields(*r).iter().map(|(_, t)| go(t)).collect();
                format!("({})", f?.join(","))
            }
            Ty::Array(b, None) => format!("{}[]", go(b)?),
            Ty::Array(b, Some(n)) => format!("{}[{n}]", go(b)?),
            Ty::Map(m) if lib => format!("mapping({} => {})", go(&m.0)?, go(&m.1)?),
            Ty::Func(f) if f.external => "function".into(),
            _ => return Err("a type is unknown or not allowed in an interface".into()),
        })
    }

    /// Type as written in the source, for `internalType`.
    fn internal(&self, t: &Ty) -> Res<String> {
        Ok(match t {
            Ty::Elem(Elem::Payable) => "address payable".into(),
            Ty::Elem(e) => Self::elem(*e),
            Ty::Contract(r) => format!("contract {}", self.s.qualified(*r)),
            Ty::Enum(r) => format!("enum {}", self.s.qualified(*r)),
            Ty::Struct(r) => format!("struct {}", self.s.qualified(*r)),
            Ty::Udvt(r) => self.s.qualified(*r),
            Ty::Array(b, None) => format!("{}[]", self.internal(b)?),
            Ty::Array(b, Some(n)) => format!("{}[{n}]", self.internal(b)?),
            Ty::Map(m) => format!("mapping({} => {})", self.internal(&m.0)?, self.internal(&m.1)?),
            Ty::Func(f) => {
                let list = |v: &[Ty]| -> Res<String> {
                    Ok(v.iter().map(|t| self.internal(t)).collect::<Res<Vec<_>>>()?.join(","))
                };
                let mut o = format!("function ({})", list(&f.params)?);
                if f.mutab != Mutab::NonPayable {
                    o += &format!(" {}", mutability(f.mutab));
                }
                if f.external {
                    o += " external";
                }
                if !f.returns.is_empty() {
                    o += &format!(" returns ({})", list(&f.returns)?);
                }
                o
            }
            _ => return Err("a type is unknown".into()),
        })
    }

    fn param(&self, name: &str, t: &Ty, lib: bool, indexed: Option<bool>, depth: u32) -> Res<J> {
        if depth > 32 {
            return Err("a type is nested too deeply".into());
        }
        let mut o = vec![];
        let ty = match self.tuple(t) {
            Some((r, suffix)) => {
                let f: Res<Vec<J>> = self
                    .s
                    .fields(r)
                    .iter()
                    .map(|(n, t)| self.param(&self.s.text(*n), t, lib, None, depth + 1))
                    .collect();
                o.push(("components".to_owned(), J::Arr(f?)));
                format!("tuple{suffix}")
            }
            None => self.canonical(t, lib, 0)?,
        };
        if let Some(i) = indexed {
            o.push(("indexed".into(), J::Bool(i)));
        }
        o.push(("internalType".into(), s(self.internal(t)?)));
        o.push(("name".into(), s(name)));
        o.push(("type".into(), s(ty)));
        Ok(J::Obj(o))
    }

    /// The struct at the core of a possibly nested array, with the array suffix.
    fn tuple(&self, t: &Ty) -> Option<(Ref, String)> {
        match t {
            Ty::Struct(r) => Some((*r, String::new())),
            Ty::Array(b, n) => {
                let (r, x) = self.tuple(b)?;
                Some((r, format!("{x}[{}]", n.map_or(String::new(), |n| n.to_string()))))
            }
            _ => None,
        }
    }

    // ---- external interface ----

    fn getter(&self, r: Ref) -> Entry {
        let v = self.s.var(r);
        let scope = self.s.scope_of(r);
        let mut params = vec![];
        let mut t = &v.ty;
        let mut out = String::new();
        loop {
            match t {
                TypeName::Map(m) => {
                    params.push((self.s.text(m.1), self.s.ty(&m.0, scope)));
                    out = self.s.text(m.3);
                    t = &m.2;
                }
                TypeName::Array(b, _) => {
                    params.push((String::new(), UINT));
                    t = b;
                }
                _ => break,
            }
        }
        let returns = match self.s.ty(t, scope) {
            Ty::Struct(r) => {
                let f = self.s.fields(r).into_iter().filter(|(_, t)| !matches!(t, Ty::Map(_) | Ty::Array(..)));
                f.map(|(n, t)| (self.s.text(n), t)).collect()
            }
            t => vec![(out, t)],
        };
        let name = self.s.text(v.name);
        Entry { r, name, signature: String::new(), params, returns, mutab: Mutab::View, storage: false }
    }

    fn function(&self, r: Ref) -> Entry {
        let (f, sig) = (self.s.func(r), self.s.sig(r));
        let pair = |p: &[Param], t: &[Ty]| p.iter().zip(t).map(|(p, t)| (self.s.text(p.name), t.clone())).collect();
        Entry {
            r,
            name: self.s.text(f.name),
            signature: String::new(),
            params: pair(&f.params, &sig.params),
            returns: pair(&f.returns, &sig.returns),
            mutab: f.mutab,
            storage: f.params.iter().chain(&f.returns).any(|p| p.storage),
        }
    }

    fn signature(&self, name: &str, params: &[(String, Ty)], storage: &[bool], lib: bool) -> Res<String> {
        let mut v = vec![];
        for (i, (_, t)) in params.iter().enumerate() {
            let mut n = self.canonical(t, lib, 0)?;
            if storage.get(i) == Some(&true) {
                n += " storage";
            }
            v.push(n);
        }
        Ok(format!("{name}({})", v.join(",")))
    }

    fn interface(&self, c: Ref, lib: bool) -> Res<Vec<Entry>> {
        let lin = self.s.lin(c).ok_or("a base contract is unknown")?;
        let mut out: Vec<Entry> = vec![];
        for b in lin.iter() {
            let a = self.s.ast(b.f);
            let funcs = a.funcs.iter().enumerate().filter(|(_, f)| {
                f.contract == Some(b.i) && f.kind == FnKind::Ordinary && f.vis >= Vis::Public
            });
            let funcs = funcs.map(|(i, _)| self.function(Ref { k: RK::Func, f: b.f, i: i as u32 }));
            let vars = a.vars.iter().enumerate().filter(|(_, v)| v.contract == Some(b.i) && v.public);
            let vars = vars.map(|(i, _)| self.getter(Ref { k: RK::Var, f: b.f, i: i as u32 }));
            for mut x in funcs.chain(vars) {
                let storage: Vec<bool> = match x.r.k {
                    RK::Func => self.s.func(x.r).params.iter().map(|p| p.storage).collect(),
                    _ => vec![],
                };
                x.signature = self.signature(&x.name, &x.params, &storage, lib)?;
                if !out.iter().any(|o| o.signature == x.signature) {
                    out.push(x);
                }
            }
        }
        // By name, and overloads by selector.
        out.sort_by(|a, b| a.name.cmp(&b.name).then_with(|| selector(&a.signature).cmp(&selector(&b.signature))));
        Ok(out)
    }

    fn special(&self, lin: &[Ref], kind: FnKind) -> Option<Ref> {
        lin.iter().find_map(|b| {
            let mut own = self.s.ast(b.f).funcs.iter().enumerate();
            let hit = own.find(|(_, f)| f.contract == Some(b.i) && f.kind == kind)?;
            Some(Ref { k: RK::Func, f: b.f, i: hit.0 as u32 })
        })
    }

    fn signal(&self, r: Ref) -> Res<J> {
        let d = self.s.signal(r);
        let event = r.k == RK::Event;
        let sig = self.s.sig(r);
        let inputs: Res<Vec<J>> = d
            .params
            .iter()
            .zip(&sig.params)
            .map(|(p, t)| self.param(&self.s.text(p.name), t, false, event.then_some(p.indexed), 0))
            .collect();
        let mut o = vec![];
        if event {
            o.push(("anonymous".to_owned(), J::Bool(d.anonymous)));
        }
        o.push(("inputs".into(), J::Arr(inputs?)));
        o.push(("name".into(), s(self.s.text(d.name))));
        o.push(("type".into(), s(if event { "event" } else { "error" })));
        Ok(J::Obj(o))
    }

    /// ABI and user documentation, or the reason they cannot be decided from source alone.
    pub fn contract(&self, c: Ref) -> Res<(J, J)> {
        let d = self.s.contract(c);
        let lib = d.kind == CKind::Library;
        let lin = self.s.lin(c).ok_or("a base contract is unknown or the inheritance order is impossible")?;
        let entries = self.interface(c, lib)?;
        let list = |v: &[(String, Ty)]| -> Res<J> {
            Ok(J::Arr(v.iter().map(|(n, t)| self.param(n, t, lib, None, 0)).collect::<Res<Vec<_>>>()?))
        };

        let mut used = Used::default();
        for b in lin.iter() {
            let a = self.s.ast(b.f);
            let own = |v: &'a [Signal], k: RK| {
                let v = v.iter().enumerate().filter(|(_, e)| e.contract == Some(b.i));
                v.map(|(i, _)| Ref { k, f: b.f, i: i as u32 }).collect::<Vec<_>>()
            };
            used.events.extend(own(&a.events, RK::Event));
            used.errors.extend(own(&a.errors, RK::Error));
        }
        let mut roots: Vec<Ref> = entries.iter().map(|x| x.r).filter(|r| r.k == RK::Func).collect();
        let fallback = self.special(&lin, FnKind::Fallback);
        let receive = self.special(&lin, FnKind::Receive);
        roots.extend(fallback.iter().chain(&receive));
        let declared = used.events.clone();
        let mut used = self.walker.used(c, &roots, used)?;
        if !self.foreign_events {
            used.events = declared;
        }

        let mut abi: Vec<J> = vec![];
        let ctor = self.special(&lin[..1], FnKind::Constructor);
        if let Some(f) = ctor.filter(|_| !d.is_abstract) {
            let x = self.function(f);
            abi.push(obj([
                ("inputs", list(&x.params)?),
                ("stateMutability", s(mutability(x.mutab))),
                ("type", s("constructor")),
            ]));
        }
        for group in [&used.errors, &used.events] {
            let mut v = vec![];
            for r in group {
                v.push((self.s.text(self.s.signal(*r).name), self.signal(*r)?));
            }
            v.sort_by(|a, b| a.0.cmp(&b.0));
            abi.extend(v.into_iter().map(|x| x.1));
        }
        let entry_point = |f: Option<Ref>, kind: &str| {
            f.map(|f| obj([("stateMutability", s(mutability(self.s.func(f).mutab))), ("type", s(kind))]))
        };
        abi.extend(entry_point(fallback, "fallback"));
        for x in &entries {
            let refs = x.params.iter().chain(&x.returns).any(|(_, t)| matches!(t, Ty::Map(_)));
            if lib && (x.storage || refs || x.mutab > Mutab::View) {
                continue;
            }
            abi.push(obj([
                ("inputs", list(&x.params)?),
                ("name", s(&x.name)),
                ("outputs", list(&x.returns)?),
                ("stateMutability", s(mutability(x.mutab))),
                ("type", s("function")),
            ]));
        }
        abi.extend(entry_point(receive, "receive"));
        Ok((J::Arr(abi), self.userdoc(c, ctor, &entries, &used)?))
    }

    // ---- documentation ----

    fn notice(tags: &[(String, String)]) -> Option<String> {
        let v: String = tags.iter().filter(|t| t.0 == "notice").map(|t| t.1.as_str()).collect();
        (!v.is_empty()).then_some(v)
    }

    fn userdoc(&self, c: Ref, ctor: Option<Ref>, entries: &[Entry], used: &Used) -> Res<J> {
        let note = |n: String| obj([("notice", s(n))]);
        let mut methods: BTreeMap<String, J> = BTreeMap::new();
        if let Some(n) = ctor.and_then(|f| Self::notice(&self.own_tags(f.f, self.s.func(f).doc))) {
            methods.insert("constructor".into(), note(n));
        }
        for x in entries {
            if let Some(n) = Self::notice(&self.tags(x.r)?) {
                methods.insert(x.signature.clone(), note(n));
            }
        }
        let sig = |r: Ref| {
            let t: Vec<(String, Ty)> = self.s.sig(r).params.iter().map(|t| (String::new(), t.clone())).collect();
            self.signature(&self.s.text(self.s.signal(r).name), &t, &[], false)
        };
        let mut events: BTreeMap<String, J> = BTreeMap::new();
        let mut errors: BTreeMap<String, Vec<J>> = BTreeMap::new();
        for r in used.events.iter().chain(&used.errors) {
            if let Some(n) = Self::notice(&self.own_tags(r.f, self.s.signal(*r).doc)) {
                if r.k == RK::Event {
                    events.insert(sig(*r)?, note(n));
                } else {
                    errors.entry(sig(*r)?).or_default().push(note(n));
                }
            }
        }
        let mut o = vec![];
        if !errors.is_empty() {
            o.push(("errors".to_owned(), J::Obj(errors.into_iter().map(|(k, v)| (k, J::Arr(v))).collect())));
        }
        if !events.is_empty() {
            o.push(("events".into(), J::Obj(events.into_iter().collect())));
        }
        o.push(("kind".into(), s("user")));
        o.push(("methods".into(), J::Obj(methods.into_iter().collect())));
        if let Some(n) = Self::notice(&self.own_tags(c.f, self.s.contract(c).doc)) {
            o.push(("notice".into(), s(n)));
        }
        o.push(("version".into(), J::Num(1)));
        Ok(J::Obj(o))
    }

    fn own_tags(&self, f: u32, d: Option<Doc>) -> Vec<(String, String)> {
        d.map_or(vec![], |d| parse_tags(&doc_text(self.s.src(f).as_bytes(), d)))
    }

    /// Tags of a function or public variable after inheritance from the function it overrides.
    fn tags(&self, r: Ref) -> Res<Tags> {
        if let Some(t) = self.tags.borrow().get(&r) {
            return Ok(t.clone());
        }
        let doc = if r.k == RK::Func { self.s.func(r).doc } else { self.s.var(r).doc };
        let mut tags = self.own_tags(r.f, doc);
        let bases = self.overridden(r)?;
        let from = if let Some((_, name)) = tags.iter().find(|t| t.0 == "inheritdoc") {
            let word = name.split_whitespace().next().unwrap_or("");
            let names = self.s.names.borrow();
            let path: Option<Path> = word.split('.').map(|n| names.find(n)).collect();
            drop(names);
            let target = path.and_then(|p| self.s.lookup_path(&p, Scope { file: r.f, contract: None }).first().copied());
            let target = target.ok_or("an unknown contract in @inheritdoc")?;
            Some(self.find_base(&bases, target)?.ok_or("nothing to inherit documentation from")?)
        } else if tags.is_empty() && bases.len() == 1 {
            let names = |f: Ref| self.s.func(f).params.iter().map(|p| p.name).collect::<Vec<_>>();
            (r.k == RK::Var || names(r) == names(bases[0])).then_some(bases[0])
        } else {
            None
        };
        if let Some(b) = from {
            let theirs = self.tags(b)?;
            let mine: Vec<String> = tags.iter().map(|t| t.0.clone()).collect();
            let new = theirs.iter().filter(|t| t.0 != "inheritdoc" && !t.0.starts_with("custom") && !mine.contains(&t.0));
            tags.extend(new.cloned());
        }
        let tags = Rc::new(tags);
        self.tags.borrow_mut().insert(r, tags.clone());
        Ok(tags)
    }

    fn find_base(&self, bases: &[Ref], c: Ref) -> Res<Option<Ref>> {
        for b in bases {
            if self.s.named(*b).1 == Some(c) {
                return Ok(Some(*b));
            }
            if let Some(r) = self.find_base(&self.overridden(*b)?, c)? {
                return Ok(Some(r));
            }
        }
        Ok(None)
    }

    /// The functions that this one directly overrides, one per direct base that has any.
    fn overridden(&self, r: Ref) -> Res<Vec<Ref>> {
        let (name, c) = self.s.named(r);
        let Some(c) = c else { return Ok(vec![]) };
        let params = if r.k == RK::Func {
            self.s.sig(r).params.clone()
        } else {
            self.getter(r).params.into_iter().map(|p| p.1).collect()
        };
        if params.iter().any(has_unknown) {
            return Err("a type is unknown".into());
        }
        let mut out = vec![];
        self.exposed(c, name, &params, &mut out);
        Ok(out)
    }

    fn exposed(&self, c: Ref, name: Sym, params: &[Ty], out: &mut Vec<Ref>) {
        for b in self.s.bases(c).unwrap_or_default() {
            let mut own = self.s.own(b.f, Some(b.i), name).iter();
            let hit = own.find(|r| match r.k {
                RK::Func => {
                    let f = self.s.func(**r);
                    f.kind == FnKind::Ordinary && f.vis != Vis::Private && self.s.sig(**r).params == params
                }
                _ => false,
            });
            match hit {
                Some(r) if !out.contains(r) => out.push(*r),
                Some(_) => {}
                None => self.exposed(b, name, params, out),
            }
        }
    }
}

/// Splits documentation text into tags. Text before the first tag is a notice.
fn parse_tags(text: &str) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = vec![];
    let mut rest = text;
    let take_line = |rest: &mut &str| {
        let (line, next) = rest.split_once('\n').unwrap_or((rest, ""));
        *rest = next;
        line.trim_start_matches([' ', '\t']).to_owned()
    };
    while !rest.is_empty() {
        let line = rest.split('\n').next().unwrap_or("");
        if let Some(at) = line.find('@') {
            let name = line[at + 1..].split([' ', '\t']).next().unwrap_or("").to_owned();
            rest = &rest[at + 1 + name.len()..];
            // A tag that ends its line takes the whole next line, even one with another tag.
            rest = rest.strip_prefix('\n').unwrap_or(rest);
            out.push((name, take_line(&mut rest)));
        } else if let Some(last) = out.last_mut() {
            if !line.is_empty() && !line.starts_with([' ', '\t']) {
                last.1.push(' ');
            }
            last.1.push_str(line);
            rest = rest.get(line.len() + 1..).unwrap_or("");
        } else {
            out.push(("notice".into(), take_line(&mut rest)));
        }
    }
    out
}
