//! Reads one contract ABI and renders it the way `packages/runtime-rs` does.

use crate::scan::Scanner;
use crate::Result;

/// Nesting limit for tuples. Solidity's own stack limits are far below it.
const MAX_TUPLE_DEPTH: usize = 64;

/// Declared in output order: `runtime-rs` groups items by kind, then sorts them by name.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum Kind {
    Constructor,
    Fallback,
    Receive,
    Function,
    Event,
    Error,
}

impl Kind {
    fn parse(text: &str) -> Option<Self> {
        Some(match text {
            "constructor" => Self::Constructor,
            "fallback" => Self::Fallback,
            "receive" => Self::Receive,
            "function" => Self::Function,
            "event" => Self::Event,
            "error" => Self::Error,
            _ => return None,
        })
    }

    fn name(self) -> &'static str {
        match self {
            Self::Constructor => "constructor",
            Self::Fallback => "fallback",
            Self::Receive => "receive",
            Self::Function => "function",
            Self::Event => "event",
            Self::Error => "error",
        }
    }

    fn is_named(self) -> bool {
        self >= Self::Function
    }

    fn is_callable(self) -> bool {
        self <= Self::Function
    }
}

#[derive(Default)]
struct Param {
    name: String,
    ty: String,
    internal_type: Option<String>,
    indexed: Option<bool>,
    components: Vec<Param>,
}

struct Item {
    kind: Kind,
    name: String,
    inputs: Vec<Param>,
    outputs: Vec<Param>,
    mutability: &'static str,
    anonymous: bool,
}

/// The two renderings of an ABI that generated modules need.
pub struct Abi {
    /// Human-readable signatures. They contain no character that JSON escapes.
    pub signatures: Vec<String>,
    /// Set when an anonymous event makes the signatures lossy.
    items: Option<Vec<Item>>,
}

impl Abi {
    pub fn empty() -> Self {
        Self {
            signatures: Vec::new(),
            items: None,
        }
    }

    /// Reads the ABI array at the scanner's position.
    pub fn read(scanner: &mut Scanner) -> Result<Self> {
        let mut items: Vec<Item> = Vec::new();
        scanner.array(|scanner| {
            let item = read_item(scanner)?;
            if !item.kind.is_named() && items.iter().any(|other| other.kind == item.kind) {
                return scanner.error(&format!("second {} in one ABI", item.kind.name()));
            }
            items.push(item);
            Ok(())
        })?;
        // Stable, so overloads keep the compiler's order.
        items.sort_by(|a, b| (a.kind, &a.name).cmp(&(b.kind, &b.name)));
        let signatures = items.iter().map(signature).collect();
        let lossy = items.iter().any(|item| item.anonymous);
        Ok(Self {
            signatures,
            items: lossy.then_some(items),
        })
    }

    pub fn is_lossy(&self) -> bool {
        self.items.is_some()
    }

    /// JSON ABI, present only when the signatures cannot carry it. `indent` is the
    /// column of the enclosing line for pretty output, or None for compact output.
    pub fn json(&self, indent: Option<usize>) -> Option<String> {
        let items = self.items.as_ref()?;
        let mut json = Json {
            text: String::new(),
            indent,
        };
        json.list(items, Json::item);
        Some(json.text)
    }
}

fn read_item(scanner: &mut Scanner) -> Result<Item> {
    let mut kind = None;
    let mut name = None;
    let mut inputs = None;
    let mut outputs = None;
    let mut mutability = None;
    let mut anonymous = None;
    let (mut constant, mut payable) = (false, false);
    scanner.object(|scanner, key| {
        match key {
            "type" => {
                let text = scanner.string()?;
                kind = Kind::parse(&text);
                if kind.is_none() {
                    return scanner.error(&format!("unknown ABI item type {text:?}"));
                }
            }
            "name" => name = Some(scanner.string()?),
            "inputs" => inputs = Some(read_params(scanner, 0)?),
            "outputs" => outputs = Some(read_params(scanner, 0)?),
            "stateMutability" => {
                mutability = Some(match scanner.string()?.as_str() {
                    "pure" => "pure",
                    "view" => "view",
                    "payable" => "payable",
                    "nonpayable" => "nonpayable",
                    _ => return scanner.error("unknown state mutability"),
                });
            }
            "anonymous" => anonymous = Some(scanner.boolean()?),
            "constant" => constant = scanner.boolean()?,
            "payable" => payable = scanner.boolean()?,
            _ => scanner.skip()?,
        }
        Ok(())
    })?;
    let Some(kind) = kind else {
        return scanner.error("ABI item without a type");
    };
    let name = name.unwrap_or_default();
    if kind.is_named() && !is_identifier(&name) {
        return scanner.error(&format!("{name:?} is not a Solidity identifier"));
    }
    let has_inputs = !matches!(kind, Kind::Fallback | Kind::Receive);
    if (has_inputs && inputs.is_none())
        || (kind == Kind::Function && outputs.is_none())
        || (kind == Kind::Event && anonymous.is_none())
    {
        return scanner.error(&format!("incomplete ABI {}", kind.name()));
    }
    let inputs: Vec<Param> = inputs.unwrap_or_default();
    let outputs: Vec<Param> = outputs.unwrap_or_default();
    if kind != Kind::Event
        && inputs
            .iter()
            .chain(&outputs)
            .any(|param| param.indexed.is_some())
    {
        return scanner.error("indexed parameter outside an event");
    }
    Ok(Item {
        kind,
        name,
        inputs,
        outputs,
        // Compilers before 0.4.16 wrote two booleans instead of stateMutability.
        mutability: mutability.unwrap_or(match (constant, payable) {
            (true, _) => "view",
            (_, true) => "payable",
            _ => "nonpayable",
        }),
        anonymous: anonymous == Some(true) && kind == Kind::Event,
    })
}

fn read_params(scanner: &mut Scanner, depth: usize) -> Result<Vec<Param>> {
    if depth > MAX_TUPLE_DEPTH {
        return scanner.error("tuple is nested too deeply");
    }
    let mut params = Vec::new();
    scanner.array(|scanner| {
        let mut param = Param::default();
        scanner.object(|scanner, key| {
            match key {
                "name" => param.name = scanner.string()?,
                "type" => param.ty = scanner.string()?,
                "internalType" => {
                    param.internal_type = if scanner.null()? {
                        None
                    } else {
                        Some(scanner.string()?)
                    }
                }
                "indexed" => param.indexed = Some(scanner.boolean()?),
                "components" => param.components = read_params(scanner, depth + 1)?,
                _ => scanner.skip()?,
            }
            Ok(())
        })?;
        if !param.name.is_empty() && !is_identifier(&param.name) {
            return scanner.error(&format!("{:?} is not a Solidity identifier", param.name));
        }
        if !is_type(&param.ty) || (!param.components.is_empty() && !param.ty.starts_with("tuple")) {
            return scanner.error(&format!("{:?} is not an ABI type", param.ty));
        }
        if depth > 0 && param.indexed.is_some() {
            return scanner.error("indexed parameter inside a tuple");
        }
        let needs_escape =
            |byte: u8| !(b' '..=b'~').contains(&byte) || byte == b'"' || byte == b'\\';
        if param
            .internal_type
            .as_ref()
            .is_some_and(|text| text.bytes().any(needs_escape))
        {
            return scanner.error("unexpected character in an internal type");
        }
        params.push(param);
        Ok(())
    })?;
    Ok(params)
}

/// ASCII only, as in the Solidity grammar.
pub fn is_identifier(text: &str) -> bool {
    let start = |byte: u8| byte.is_ascii_alphabetic() || byte == b'_' || byte == b'$';
    let mut bytes = text.bytes();
    bytes.next().is_some_and(start) && bytes.all(|byte| start(byte) || byte.is_ascii_digit())
}

/// `uint256`, `tuple[2][]`, or `Library.Enum` as external library functions have it.
fn is_type(text: &str) -> bool {
    let (stem, mut sizes) = text.split_at(text.find('[').unwrap_or(text.len()));
    while let Some((size, rest)) = sizes
        .strip_prefix('[')
        .and_then(|open| open.split_once(']'))
    {
        if size.starts_with('0') || !size.bytes().all(|byte| byte.is_ascii_digit()) {
            return false;
        }
        sizes = rest;
    }
    let (first, second) = stem.split_once('.').unwrap_or((stem, "_"));
    sizes.is_empty() && is_identifier(first) && is_identifier(second)
}

fn signature(item: &Item) -> String {
    let mut text = item.kind.name().to_owned();
    match item.kind {
        Kind::Fallback => text.push_str("() external"),
        Kind::Receive => return "receive() external payable".to_owned(),
        kind => {
            if kind.is_named() {
                text.push(' ');
                text.push_str(&item.name);
            }
            push_tuple(&mut text, &item.inputs);
        }
    }
    // A constructor or fallback can only be payable or not.
    if item.kind.is_callable()
        && (item.mutability == "payable"
            || (item.kind == Kind::Function && item.mutability != "nonpayable"))
    {
        text.push(' ');
        text.push_str(item.mutability);
    }
    if !item.outputs.is_empty() && item.kind == Kind::Function {
        text.push_str(" returns ");
        push_tuple(&mut text, &item.outputs);
    }
    text
}

fn push_tuple(text: &mut String, params: &[Param]) {
    text.push('(');
    for (index, param) in params.iter().enumerate() {
        if index > 0 {
            text.push_str(", ");
        }
        match param.ty.strip_prefix("tuple") {
            Some(suffix) => {
                push_tuple(text, &param.components);
                text.push_str(suffix);
            }
            None => text.push_str(&param.ty),
        }
        if param.indexed == Some(true) {
            text.push_str(" indexed");
        }
        if !param.name.is_empty() {
            text.push(' ');
            text.push_str(&param.name);
        }
    }
    text.push(')');
}

/// Minimal JSON writer. Keys are written in alphabetical order, as `serde_json::Value` does.
/// Every string it is given was checked to need no escaping.
struct Json {
    text: String,
    indent: Option<usize>,
}

impl Json {
    fn line(&mut self) {
        if let Some(indent) = self.indent {
            self.text.push('\n');
            self.text.extend(std::iter::repeat_n(' ', indent));
        }
    }

    fn step(&mut self, by: isize) {
        self.indent = self.indent.map(|indent| indent.saturating_add_signed(by));
        self.line();
    }

    fn list<T>(&mut self, values: &[T], write: fn(&mut Self, &T)) {
        if values.is_empty() {
            return self.text.push_str("[]");
        }
        self.text.push('[');
        self.step(2);
        for (index, value) in values.iter().enumerate() {
            if index > 0 {
                self.text.push(',');
                self.line();
            }
            write(self, value);
        }
        self.step(-2);
        self.text.push(']');
    }

    /// Starts a member of the current object.
    fn key(&mut self, name: &str) {
        if !self.text.ends_with('{') {
            self.text.push(',');
            self.line();
        } else {
            self.step(2);
        }
        self.text.push('"');
        self.text.push_str(name);
        self.text
            .push_str(if self.indent.is_some() { "\": " } else { "\":" });
    }

    fn string(&mut self, name: &str, value: &str) {
        self.key(name);
        self.text.push('"');
        self.text.push_str(value);
        self.text.push('"');
    }

    fn boolean(&mut self, name: &str, value: bool) {
        self.key(name);
        self.text.push_str(if value { "true" } else { "false" });
    }

    fn close(&mut self) {
        self.step(-2);
        self.text.push('}');
    }

    fn item(&mut self, item: &Item) {
        self.text.push('{');
        if item.kind == Kind::Event {
            self.boolean("anonymous", item.anonymous);
        }
        if !matches!(item.kind, Kind::Fallback | Kind::Receive) {
            self.key("inputs");
            if item.kind == Kind::Event {
                self.list(&item.inputs, Self::event_param);
            } else {
                self.list(&item.inputs, Self::param);
            }
        }
        if item.kind.is_named() {
            self.string("name", &item.name);
        }
        if item.kind == Kind::Function {
            self.key("outputs");
            self.list(&item.outputs, Self::param);
        }
        if item.kind.is_callable() {
            self.string("stateMutability", item.mutability);
        }
        self.string("type", item.kind.name());
        self.close();
    }

    fn param(&mut self, param: &Param) {
        self.write_param(param, None);
    }

    fn event_param(&mut self, param: &Param) {
        self.write_param(param, Some(param.indexed.unwrap_or(false)));
    }

    fn write_param(&mut self, param: &Param, indexed: Option<bool>) {
        self.text.push('{');
        if !param.components.is_empty() {
            self.key("components");
            self.list(&param.components, Self::param);
        }
        if let Some(indexed) = indexed {
            self.boolean("indexed", indexed);
        }
        if let Some(internal_type) = &param.internal_type {
            self.string("internalType", internal_type);
        }
        self.string("name", &param.name);
        self.string("type", &param.ty);
        self.close();
    }
}
