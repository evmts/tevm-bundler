//! Computes the ABI that solc would report for a contract, from declarations alone.

use crate::lex::Span;
use crate::syntax::{
    ContractKind, Expr, Function, FunctionKind, Items, Mutability, Param, Record, Ref, RefKind, Ty, Variable,
    Visibility,
};
use crate::world::{ContractId, Scope, Symbol, World};
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct AbiParam {
    pub name: String,
    pub ty: String,
    pub internal: String,
    pub components: Vec<AbiParam>,
    pub indexed: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Class {
    Constructor,
    Error,
    Event,
    Fallback,
    Function,
    Receive,
}

impl Class {
    pub fn as_str(self) -> &'static str {
        match self {
            Class::Constructor => "constructor",
            Class::Error => "error",
            Class::Event => "event",
            Class::Fallback => "fallback",
            Class::Function => "function",
            Class::Receive => "receive",
        }
    }
}

/// One ABI entry and the declaration it comes from.
#[derive(Clone, Debug)]
pub struct Entry {
    pub class: Class,
    pub name: String,
    pub inputs: Vec<AbiParam>,
    pub outputs: Vec<AbiParam>,
    pub mutability: Mutability,
    pub anonymous: bool,
    pub origin: Scope,
    pub span: Span,
    pub doc: Option<String>,
}

#[derive(Default)]
pub struct Interface {
    /// Sorted by class, then name, as solc prints them.
    pub entries: Vec<Entry>,
    /// Types that could not be resolved.
    pub problems: Vec<(Scope, Span, String)>,
}

/// Nesting deeper than this only occurs in a recursive type, which has no ABI encoding.
const MAX_DEPTH: usize = 32;

pub struct Resolver<'w> {
    pub world: &'w World,
}

impl Resolver<'_> {
    pub fn constant(&self, scope: Scope, expr: &Expr, depth: usize) -> Option<u128> {
        if depth > MAX_DEPTH {
            return None;
        }
        match expr {
            Expr::Number(value) => Some(*value),
            Expr::Path(path) => match self.world.lookup(scope, path)? {
                Symbol::Constant(at, index) => {
                    self.constant(at, &self.world.items(at).variables[index].value, depth + 1)
                }
                _ => None,
            },
            Expr::Binary(operator, left, right) => {
                let left = self.constant(scope, left, depth + 1)?;
                let right = self.constant(scope, right, depth + 1)?;
                match operator {
                    b'+' => left.checked_add(right),
                    b'-' => left.checked_sub(right),
                    b'*' => left.checked_mul(right),
                    b'/' => left.checked_div(right),
                    b'%' => left.checked_rem(right),
                    b'^' => left.checked_pow(right.try_into().ok()?),
                    b'<' => left.checked_shl(right.try_into().ok()?),
                    b'>' => left.checked_shr(right.try_into().ok()?),
                    _ => None,
                }
            }
            Expr::Unknown => None,
        }
    }

    /// ABI form of a type, or the reason why it has none.
    pub fn param(&self, scope: Scope, ty: &Ty, name: &str, depth: usize) -> Result<AbiParam, (Span, String)> {
        let plain = |ty: &str, internal: String| AbiParam {
            name: name.to_owned(),
            ty: ty.to_owned(),
            internal,
            ..AbiParam::default()
        };
        if depth > MAX_DEPTH {
            return Err((Span::default(), "Recursive type in an external interface".to_owned()));
        }
        match ty {
            Ty::Elementary(ty) => Ok(plain(if ty == "address payable" { "address" } else { ty }, ty.clone())),
            Ty::Function(source) => Ok(plain("function", source.clone())),
            Ty::Mapping { .. } => Err((Span::default(), "Mappings have no external type".to_owned())),
            Ty::Array(item, size) => {
                let mut inner = self.param(scope, item, name, depth + 1)?;
                let suffix = match size {
                    None => "[]".to_owned(),
                    Some(expr) => {
                        let size = self.constant(scope, expr, 0);
                        format!("[{}]", size.ok_or((Span::default(), "Array size is not a known constant".to_owned()))?)
                    }
                };
                inner.ty.push_str(&suffix);
                inner.internal.push_str(&suffix);
                Ok(inner)
            }
            Ty::Path(path, span) => {
                let unknown = || (*span, format!("Cannot find type '{}'", path.join(".")));
                let symbol = self.world.lookup(scope, path).ok_or_else(unknown)?;
                let qualified = |at: Scope, name: &str| match at.contract_id() {
                    Some(id) => format!("{}.{name}", self.world.contract(id).name.name),
                    None => name.to_owned(),
                };
                match symbol {
                    Symbol::Contract(id) => {
                        Ok(plain("address", format!("contract {}", self.world.contract(id).name.name)))
                    }
                    Symbol::Enum(at, index) => {
                        let name = &self.world.items(at).enums[index].name;
                        Ok(plain("uint8", format!("enum {}", qualified(at, name))))
                    }
                    Symbol::Alias(at, index) => {
                        let (alias, target) = &self.world.items(at).aliases[index];
                        let mut target = self.param(at, target, name, depth + 1)?;
                        target.internal = qualified(at, &alias.name);
                        Ok(target)
                    }
                    Symbol::Struct(at, index) => {
                        let record = &self.world.items(at).structs[index];
                        let mut tuple = plain("tuple", format!("struct {}", qualified(at, &record.name.name)));
                        for field in &record.params {
                            // Point at the use when the field is in another file.
                            let field = self.param(at, &field.ty, &field.name, depth + 1);
                            tuple.components.push(field.map_err(|(_, message)| (*span, message))?);
                        }
                        Ok(tuple)
                    }
                    _ => Err(unknown()),
                }
            }
        }
    }

    /// Inputs and outputs of the getter that solc generates for a public variable.
    fn getter(&self, scope: Scope, variable: &Variable) -> Result<(Vec<AbiParam>, Vec<AbiParam>), (Span, String)> {
        let mut inputs = Vec::new();
        let mut ty = &variable.ty;
        let mut output_name = String::new();
        loop {
            match ty {
                Ty::Mapping { key, key_name, value, value_name } => {
                    inputs.push(self.param(scope, key, key_name, 0)?);
                    output_name.clone_from(value_name);
                    ty = value;
                }
                Ty::Array(item, _) => {
                    inputs.push(AbiParam { ty: "uint256".into(), internal: "uint256".into(), ..AbiParam::default() });
                    output_name.clear();
                    ty = item;
                }
                _ => break,
            }
        }
        if let Ty::Path(path, _) = ty {
            if let Some(Symbol::Struct(at, index)) = self.world.lookup(scope, path) {
                let fields = self.world.items(at).structs[index].params.iter();
                let outputs = fields
                    .filter(|field| !matches!(field.ty, Ty::Mapping { .. } | Ty::Array(..)))
                    .map(|field| self.param(at, &field.ty, &field.name, 0))
                    .collect::<Result<_, _>>()?;
                return Ok((inputs, outputs));
            }
        }
        Ok((inputs, vec![self.param(scope, ty, &output_name, 0)?]))
    }

    fn params(&self, scope: Scope, params: &[Param]) -> Result<Vec<AbiParam>, (Span, String)> {
        params
            .iter()
            .map(|p| {
                let mut param = self.param(scope, &p.ty, &p.name, 0)?;
                param.indexed = p.indexed;
                Ok(param)
            })
            .collect()
    }

    /// Identity of a function for overriding: its name and parameter types.
    fn signature(&self, scope: Scope, function: &Function) -> String {
        let types: Vec<_> = function
            .params
            .iter()
            .map(|p| self.param(scope, &p.ty, "", 0).map_or_else(|_| format!("{:?}", p.ty), |p| canonical(&p)))
            .collect();
        format!("{}({})", function.name.name, types.join(","))
    }

    pub fn interface(&self, id: ContractId) -> Rc<Interface> {
        if let Some(known) = self.world.interfaces.borrow().get(&id) {
            return Rc::clone(known);
        }
        let interface = Rc::new(self.compute(id));
        self.world.interfaces.borrow_mut().insert(id, Rc::clone(&interface));
        interface
    }

    fn compute(&self, id: ContractId) -> Interface {
        let mut out = Interface::default();
        let order = self.world.linearize(id);
        let kind = self.world.contract(id).kind;
        let library = kind == ContractKind::Library;
        let mut seen = HashSet::new();
        let mut events = HashSet::new();
        for (position, base) in order.iter().enumerate() {
            let scope = Scope::from(*base);
            let items = self.world.items(scope);
            let mut add =
                |out: &mut Interface, entry: Result<Entry, (Span, String)>, name: Span, unique: bool| match entry {
                    Ok(mut entry) => {
                        if library && entry.class == Class::Function {
                            entry.inputs.iter_mut().chain(&mut entry.outputs).for_each(library_type);
                        }
                        let key = format!("{}{}", entry.class.as_str(), key(&entry));
                        if !unique || seen.insert(key) {
                            out.entries.push(entry);
                        }
                    }
                    Err((span, message)) => {
                        out.problems.push((scope, if span == Span::default() { name } else { span }, message));
                    }
                };
            for f in &items.functions {
                let external = matches!(f.visibility, Visibility::External | Visibility::Public);
                let class = match f.kind {
                    FunctionKind::Function if external => Class::Function,
                    // An abstract contract cannot be deployed, so solc lists no constructor for it.
                    FunctionKind::Constructor if position == 0 && kind != ContractKind::Abstract => Class::Constructor,
                    FunctionKind::Fallback => Class::Fallback,
                    FunctionKind::Receive => Class::Receive,
                    _ => continue,
                };
                let named = class == Class::Function;
                // Only `delegatecall` can run a library function that writes or takes a storage
                // reference, so solc leaves those out of the ABI.
                let writes = !matches!(f.mutability, Mutability::Pure | Mutability::View);
                if library && named && (writes || f.params.iter().any(|p| p.storage)) {
                    continue;
                }
                // The parameters of `fallback(bytes calldata) returns (bytes memory)` are not in the ABI.
                let typed = named || class == Class::Constructor;
                let entry = self.params(scope, if typed { &f.params } else { &[] }).and_then(|inputs| {
                    Ok(Entry {
                        class,
                        name: if named { f.name.name.clone() } else { String::new() },
                        inputs,
                        outputs: self.params(scope, if typed { &f.returns } else { &[] })?,
                        mutability: f.mutability,
                        anonymous: false,
                        origin: scope,
                        span: f.name.span,
                        doc: f.doc.clone(),
                    })
                });
                add(&mut out, entry, f.name.span, true);
            }
            for v in items.variables.iter().filter(|v| v.public) {
                let entry = self.getter(scope, v).map(|(inputs, outputs)| Entry {
                    class: Class::Function,
                    name: v.name.name.clone(),
                    inputs,
                    outputs,
                    mutability: Mutability::View,
                    anonymous: false,
                    origin: scope,
                    span: v.name.span,
                    doc: v.doc.clone(),
                });
                add(&mut out, entry, v.name.span, true);
            }
            for (index, event) in items.events.iter().enumerate() {
                events.insert((scope, index));
                add(&mut out, self.record(scope, event, Class::Event), event.name.span, true);
            }
            for error in &items.errors {
                add(&mut out, self.record(scope, error, Class::Error), error.name.span, false);
            }
        }
        let declared: HashSet<Scope> = order.iter().map(|id| Scope::from(*id)).collect();
        for symbol in Reach::new(self, id).run(&out.entries) {
            let (scope, record, class) = match symbol {
                Symbol::Error(at, index) => (at, &self.world.items(at).errors[index], Class::Error),
                Symbol::Event(at, index) => (at, &self.world.items(at).events[index], Class::Event),
                _ => continue,
            };
            if !declared.contains(&scope) {
                match self.record(scope, record, class) {
                    Ok(entry) => out.entries.push(entry),
                    Err((_, message)) => out.problems.push((scope, record.name.span, message)),
                }
            }
        }
        self.keep_last_good(id, &mut out);
        out.entries.sort_by(|a, b| (a.class, &a.name).cmp(&(b.class, &b.name)));
        out
    }

    /// While a contract is being edited, puts back the entries of its last finished version that
    /// the unfinished text no longer yields. Nothing is put back once the text is complete.
    fn keep_last_good(&self, id: ContractId, out: &mut Interface) {
        let contract = self.world.contract(id);
        let key = (self.world.path(id.0).to_owned(), contract.name.name.clone());
        if out.problems.is_empty() && !self.world.unfinished(id) {
            self.world
                .good
                .borrow_mut()
                .insert(key, Rc::new(Interface { entries: out.entries.clone(), problems: Vec::new() }));
            return;
        }
        let Some(good) = self.world.good.borrow().get(&key).cloned() else { return };
        for old in &good.entries {
            let count =
                |entries: &[Entry]| entries.iter().filter(|e| e.class == old.class && e.name == old.name).count();
            let present = out.entries.iter().any(|e| e.class == old.class && self::key(e) == self::key(old));
            if !present && count(&out.entries) < count(&good.entries) {
                // Positions in the finished version mean nothing now: find the name again.
                let span = declaration(&contract.items, old).unwrap_or_default();
                out.entries.push(Entry { origin: Scope::from(id), span, ..old.clone() });
            }
        }
    }

    fn record(&self, scope: Scope, record: &Record, class: Class) -> Result<Entry, (Span, String)> {
        Ok(Entry {
            class,
            name: record.name.name.clone(),
            inputs: self.params(scope, &record.params)?,
            outputs: Vec::new(),
            mutability: Mutability::Nonpayable,
            anonymous: record.anonymous,
            origin: scope,
            span: record.name.span,
            doc: record.doc.clone(),
        })
    }
}

/// `(uint256,address)[]` style spelling with tuples expanded.
pub fn canonical(param: &AbiParam) -> String {
    match param.ty.strip_prefix("tuple") {
        Some(suffix) => {
            let inner: Vec<_> = param.components.iter().map(canonical).collect();
            format!("({}){suffix}", inner.join(","))
        }
        None => param.ty.clone(),
    }
}

/// Library functions name contracts and enums in their ABI instead of encoding them.
fn library_type(param: &mut AbiParam) {
    if let Some(name) = param.internal.strip_prefix("enum ").or_else(|| param.internal.strip_prefix("contract ")) {
        param.ty = name.to_owned();
    }
    param.components.iter_mut().for_each(library_type);
}

/// Where `items` declares a function, variable, event or error with the name of `entry`.
fn declaration(items: &Items, entry: &Entry) -> Option<Span> {
    let functions = items.functions.iter().map(|f| &f.name);
    let variables = items.variables.iter().map(|v| &v.name);
    let records = match entry.class {
        Class::Event => &items.events,
        Class::Error => &items.errors,
        Class::Function => return functions.chain(variables).find(|n| n.name == entry.name).map(|n| n.span),
        _ => return None,
    };
    records.iter().map(|r| &r.name).find(|n| n.name == entry.name).map(|n| n.span)
}

fn key(entry: &Entry) -> String {
    let inputs: Vec<_> = entry.inputs.iter().map(canonical).collect();
    format!("{}({})", entry.name, inputs.join(","))
}

type FunctionId = (Scope, usize);

/// Finds the errors and events a contract can raise through code it runs internally.
///
/// solc records these from its typed call graph. Here calls are matched by name, argument
/// count and visibility, so an ambiguous member call can only add entries, never lose them.
struct Reach<'r, 'w> {
    resolver: &'r Resolver<'w>,
    id: ContractId,
    order: Vec<ContractId>,
    queue: Vec<FunctionId>,
    seen: HashSet<FunctionId>,
    found: Vec<Symbol>,
    signatures: HashMap<FunctionId, String>,
    /// Functions and libraries attached with `using ... global` anywhere in the import closure.
    global: Vec<(Scope, Vec<String>)>,
}

impl<'r, 'w> Reach<'r, 'w> {
    fn new(resolver: &'r Resolver<'w>, id: ContractId) -> Self {
        let world = resolver.world;
        let mut global = Vec::new();
        for file in world.closure(id.0) {
            let scope = Scope { file, contract: None };
            for using in world.items(scope).usings.iter().filter(|u| u.global) {
                global.extend(using.paths.iter().map(|path| (scope, path.clone())));
            }
        }
        Reach {
            resolver,
            id,
            order: world.linearize(id).to_vec(),
            queue: Vec::new(),
            seen: HashSet::new(),
            found: Vec::new(),
            signatures: HashMap::new(),
            global,
        }
    }

    fn function(&self, id: FunctionId) -> &'w Function {
        &self.resolver.world.items(id.0).functions[id.1]
    }

    fn push(&mut self, id: FunctionId) {
        if self.seen.insert(id) {
            self.queue.push(id);
        }
    }

    fn run(mut self, entries: &[Entry]) -> Vec<Symbol> {
        let world = self.resolver.world;
        for id in self.order.clone() {
            let scope = Scope::from(id);
            let contract = world.contract(id);
            let library = contract.kind == ContractKind::Library;
            for (index, f) in contract.items.functions.iter().enumerate() {
                let entry_point = match f.kind {
                    FunctionKind::Modifier => false,
                    // A library's external functions run even when its ABI cannot list them.
                    FunctionKind::Function if library => {
                        matches!(f.visibility, Visibility::External | Visibility::Public)
                    }
                    // Only the most derived implementation of an external function is an entry point.
                    FunctionKind::Function => entries.iter().any(|e| e.origin == scope && e.span == f.name.span),
                    _ => true,
                };
                if entry_point {
                    self.push((scope, index));
                }
            }
            self.follow(scope, &contract.base_refs);
            for variable in contract.items.variables.iter().filter(|v| !v.constant) {
                self.follow(scope, &variable.refs);
            }
        }
        while let Some(id) = self.queue.pop() {
            let function = self.function(id);
            self.follow(id.0, &function.refs);
        }
        self.found
    }

    fn record(&mut self, symbol: Symbol) {
        if !self.found.contains(&symbol) {
            self.found.push(symbol);
        }
    }

    fn follow(&mut self, scope: Scope, refs: &'w [Ref]) {
        for reference in refs {
            self.reference(scope, reference);
        }
    }

    fn reference(&mut self, scope: Scope, reference: &'w Ref) {
        let world = self.resolver.world;
        let Some((name, prefix)) = reference.path.split_last() else { return };
        if reference.kind == RefKind::Emit {
            if let Some(symbol @ Symbol::Event(..)) = world.lookup(scope, &reference.path) {
                self.record(symbol);
            }
            return;
        }
        if !reference.member {
            if prefix.first().is_some_and(|first| first == "super") {
                self.call_in_bases(scope, name, reference.kind);
                return;
            }
            match world.lookup(scope, &reference.path) {
                Some(symbol @ Symbol::Error(..)) if matches!(reference.kind, RefKind::Call(_)) => {
                    self.record(symbol);
                    return;
                }
                Some(Symbol::Function(at)) => {
                    let virtual_call = prefix.is_empty() && at.contract_id().is_some_and(|c| self.order.contains(&c));
                    let targets = if virtual_call { self.order.clone() } else { Vec::new() };
                    if virtual_call {
                        self.call_virtual(&targets, name, reference.kind);
                    } else {
                        self.call_static(at, name, reference.kind, 0);
                    }
                    return;
                }
                Some(_) if prefix.is_empty() => return,
                _ => {}
            }
        }
        if let (RefKind::Call(arguments), true) = (reference.kind, reference.member || !prefix.is_empty()) {
            self.call_attached(scope, name, arguments);
        }
    }

    fn accepts(&self, id: FunctionId, name: &str, kind: RefKind, bound: usize) -> bool {
        let function = self.function(id);
        let callable = matches!(function.kind, FunctionKind::Function | FunctionKind::Modifier);
        callable
            && function.name.name == *name
            && match kind {
                RefKind::Call(arguments) => function.params.len() == arguments + bound,
                RefKind::Name => {
                    function.kind == FunctionKind::Modifier
                        || matches!(function.visibility, Visibility::Internal | Visibility::Private)
                }
                RefKind::Emit => false,
            }
    }

    fn matching(&self, scope: Scope, name: &str, kind: RefKind, bound: usize) -> Vec<FunctionId> {
        let count = self.resolver.world.items(scope).functions.len();
        (0..count).map(|index| (scope, index)).filter(|id| self.accepts(*id, name, kind, bound)).collect()
    }

    /// Dispatches to the most derived implementation of every overload that fits.
    fn call_virtual(&mut self, order: &[ContractId], name: &str, kind: RefKind) {
        let mut done = HashSet::new();
        for contract in order {
            for id in self.matching(Scope::from(*contract), name, kind, 0) {
                let function = self.function(id);
                let signature =
                    self.signatures.entry(id).or_insert_with(|| self.resolver.signature(id.0, function)).clone();
                if done.insert(signature) {
                    self.push(id);
                }
            }
        }
    }

    fn call_in_bases(&mut self, scope: Scope, name: &str, kind: RefKind) {
        let position = self.order.iter().position(|id| Some(*id) == scope.contract_id());
        let after: Vec<_> = self.order.iter().skip(position.map_or(0, |p| p + 1)).copied().collect();
        self.call_virtual(&after, name, kind);
    }

    fn call_static(&mut self, at: Scope, name: &str, kind: RefKind, bound: usize) {
        let library = at.contract_id().is_some_and(|id| self.resolver.world.contract(id).kind == ContractKind::Library);
        for id in self.matching(at, name, kind, bound) {
            // Public library functions run through delegatecall, outside this contract's code.
            let external = library && matches!(self.function(id).visibility, Visibility::External | Visibility::Public);
            if !external || at.contract_id() == Some(self.id) {
                self.push(id);
            }
        }
    }

    /// `value.name(...)`: functions attached with `using` where the call is written.
    fn call_attached(&mut self, scope: Scope, name: &str, arguments: usize) {
        let world = self.resolver.world;
        let file = Scope { file: scope.file, contract: None };
        let mut attached: Vec<(Scope, Vec<String>)> = self.global.clone();
        for at in [scope, file] {
            attached.extend(world.items(at).usings.iter().flat_map(|u| u.paths.iter().map(move |p| (at, p.clone()))));
        }
        for (at, path) in attached {
            match world.lookup(at, &path) {
                Some(Symbol::Contract(library)) => {
                    self.call_static(Scope::from(library), name, RefKind::Call(arguments), 1);
                }
                Some(Symbol::Function(at)) if path.last().is_some_and(|last| last == name) => {
                    self.call_static(at, name, RefKind::Call(arguments), 1);
                }
                _ => {}
            }
        }
    }
}
