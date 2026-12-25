//! Syntax of one file. Declarations are parsed eagerly. Function bodies and initial values
//! are kept as source offsets and parsed only when a contract can reach them.
use crate::lexer::Doc;

pub type Sym = u32;
/// A dotted name such as `A.B`.
pub type Path = Vec<Sym>;

#[derive(Clone, Copy, PartialEq, Eq, Debug, Hash, PartialOrd, Ord)]
pub enum Mutab {
    Pure,
    View,
    NonPayable,
    Payable,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Hash, PartialOrd, Ord)]
pub enum Vis {
    Private,
    Internal,
    Public,
    External,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Hash)]
pub enum Elem {
    Bool,
    Address,
    Payable,
    Int(u16),
    Uint(u16),
    FixedBytes(u8),
    Bytes,
    Str,
}

#[derive(Clone, Debug)]
pub enum TypeName {
    Elem(Elem),
    Path(Path),
    Array(Box<TypeName>, Option<Box<Expr>>),
    Map(Box<(TypeName, Sym, TypeName, Sym)>),
    Func(Box<FuncType>),
}

#[derive(Clone, Debug)]
pub struct FuncType {
    pub params: Vec<Param>,
    pub returns: Vec<Param>,
    pub external: bool,
    pub mutab: Mutab,
}

/// `name` is 0 when the parameter has none.
#[derive(Clone, Debug)]
pub struct Param {
    pub name: Sym,
    pub ty: TypeName,
    pub storage: bool,
    pub indexed: bool,
}

#[derive(Clone, Debug)]
pub enum Expr {
    Id(Sym),
    Member(Box<Expr>, Sym),
    /// Callee, arguments, and argument names when written as `f({a: 1})`.
    Call(Box<Expr>, Vec<Expr>, Option<Vec<Sym>>),
    /// `f{value: 1}`
    Opts(Box<Expr>, Vec<Expr>),
    Index(Box<Expr>, Option<Box<Expr>>),
    Slice(Box<Expr>, Vec<Expr>),
    Bin(&'static str, Box<Expr>, Box<Expr>),
    Un(&'static str, Box<Expr>),
    Assign(Box<Expr>, Box<Expr>),
    Cond(Box<Expr>, Box<Expr>, Box<Expr>),
    Tuple(Vec<Option<Expr>>),
    List(Vec<Expr>),
    Num(Num),
    /// String literal with its byte length.
    Str(u32),
    Bool,
    Type(TypeName),
    New(TypeName),
}

#[derive(Clone, Debug)]
pub struct Num {
    /// None when the value is fractional or does not fit.
    pub value: Option<i128>,
    /// Number of digits of a hexadecimal literal.
    pub hex: Option<u32>,
}

#[derive(Clone, Debug)]
pub enum Stmt {
    Block(Vec<Stmt>),
    If(Expr, Box<Stmt>, Option<Box<Stmt>>),
    /// `for`, `while` and `do`: optional init, then expressions, then body.
    Loop(Option<Box<Stmt>>, Vec<Expr>, Box<Stmt>),
    Return(Option<Expr>),
    Emit(Expr),
    Revert(Expr),
    Try(Expr, Vec<(Vec<Param>, Stmt)>),
    Let(Vec<Option<Param>>, Option<Expr>),
    Expr(Expr),
    Nop,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum FnKind {
    Ordinary,
    Constructor,
    Fallback,
    Receive,
    Free,
    Modifier,
}

#[derive(Debug)]
pub struct Func {
    pub contract: Option<u32>,
    pub name: Sym,
    pub kind: FnKind,
    pub vis: Vis,
    pub mutab: Mutab,
    pub is_virtual: bool,
    pub params: Vec<Param>,
    pub returns: Vec<Param>,
    /// Modifier or base constructor invocations.
    pub mods: Vec<(Path, Vec<Expr>)>,
    /// Offset of the opening brace.
    pub body: Option<u32>,
    pub doc: Option<Doc>,
}

#[derive(Debug)]
pub struct Var {
    pub contract: Option<u32>,
    pub name: Sym,
    pub ty: TypeName,
    pub public: bool,
    pub private: bool,
    pub constant: bool,
    /// Offset of the initial value.
    pub init: Option<u32>,
    pub doc: Option<Doc>,
}

#[derive(Debug)]
pub struct Struct {
    pub contract: Option<u32>,
    pub name: Sym,
    pub fields: Vec<Param>,
}

#[derive(Debug)]
pub struct Enum {
    pub contract: Option<u32>,
    pub name: Sym,
    pub values: Vec<Sym>,
}

#[derive(Debug)]
pub struct Udvt {
    pub contract: Option<u32>,
    pub name: Sym,
    pub under: Elem,
}

/// An event or an error.
#[derive(Debug)]
pub struct Signal {
    pub contract: Option<u32>,
    pub name: Sym,
    pub params: Vec<Param>,
    pub anonymous: bool,
    pub doc: Option<Doc>,
}

#[derive(Debug)]
pub struct Using {
    pub contract: Option<u32>,
    /// A single path is a library. A braced list names functions, some bound to an operator.
    pub list: Vec<(Path, Option<&'static str>)>,
    pub braced: bool,
    /// None for `*`.
    pub target: Option<TypeName>,
    pub global: bool,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum CKind {
    Contract,
    Interface,
    Library,
}

#[derive(Debug)]
pub struct Contract {
    pub name: Sym,
    pub kind: CKind,
    pub is_abstract: bool,
    pub bases: Vec<(Path, Vec<Expr>)>,
    pub doc: Option<Doc>,
}

#[derive(Debug)]
pub struct Import {
    pub path: String,
    /// `import "x" as M` or `import * as M from "x"`
    pub unit: Option<Sym>,
    /// `import {A as B} from "x"`. None imports every name.
    pub names: Option<Vec<(Sym, Sym)>>,
}

#[derive(Debug, Default)]
pub struct File {
    /// Byte ranges of the version conditions in `pragma solidity ...;`.
    pub pragmas: Vec<(u32, u32)>,
    pub imports: Vec<Import>,
    pub contracts: Vec<Contract>,
    pub funcs: Vec<Func>,
    pub vars: Vec<Var>,
    pub structs: Vec<Struct>,
    pub enums: Vec<Enum>,
    pub udvts: Vec<Udvt>,
    pub events: Vec<Signal>,
    pub errors: Vec<Signal>,
    pub usings: Vec<Using>,
}
