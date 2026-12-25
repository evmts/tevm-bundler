/* Declarations-only syntax tree. Function bodies stay as token ranges and are scanned on demand. */
#ifndef AST_H
#define AST_H
#include "rt.h"

typedef u32 Sym; /* interned string, 0 = none */

typedef struct Tok {
	u32 pos, end;
	u32 v;   /* identifier: Sym. open bracket: index of its closing token */
	u32 doc; /* 1-based index into File.docs of the doc comment right before the token */
	u16 op;  /* punctuation code */
	u8 k;
} Tok;
enum { T_EOF, T_ID, T_NUM, T_STR, T_P };
#define OP2(a, b) ((u16)((a) | (b) << 8))

typedef struct Doc {
	u32 a, b;
	bool block;
} Doc;

typedef struct Type Type;
typedef struct Param Param;
typedef struct Decl Decl;
typedef struct File File;
typedef struct RT RT;

typedef struct Path {
	Sym *s;
	u32 n;
} Path;

enum { TY_ELEM, TY_PATH, TY_MAP, TY_ARRAY, TY_FUNC };
struct Type {
	u8 k;
	u8 payable;
	u8 mut, vis;
	Sym elem;
	Path path;
	Type *key, *val; /* mapping key and value, or array base in val */
	Sym keyName, valName;
	u32 lenA, lenB; /* tokens of the array length, empty when dynamic */
	Param *ps, *rs;
	u32 nps, nrs;
	RT *rt;
	u32 rtGen;
};
enum { LOC_NONE, LOC_MEMORY, LOC_STORAGE, LOC_CALLDATA };
struct Param {
	Type *t;
	Sym name;
	u8 loc, indexed;
};

typedef struct Base {
	Path path;
	u32 argA, argB;
} Base;

typedef struct UsingItem {
	Path path;
	u16 op; /* operator bound by `f as +`, 0 when none */
	Sym opSym;
} UsingItem;
typedef struct Using {
	struct Using *next;
	UsingItem *items;
	u32 n;
	bool braces, global;
	Type *target; /* NULL for `*` */
	File *file;
	Decl *contract;
} Using;

enum { D_CONTRACT = 1, D_FUNC, D_VAR, D_STRUCT, D_ENUM, D_UDVT, D_EVENT, D_ERROR, D_MODIFIER, D_MODULE };
enum { VIS_NONE, VIS_EXTERNAL, VIS_PUBLIC, VIS_INTERNAL, VIS_PRIVATE };
enum { MUT_NONPAYABLE, MUT_PURE, MUT_VIEW, MUT_PAYABLE };
enum { F_PLAIN, F_CTOR, F_FALLBACK, F_RECEIVE };
enum { C_CONTRACT, C_INTERFACE, C_LIBRARY };

typedef struct Ref Ref;
typedef struct DocInfo DocInfo;
struct Decl {
	u8 kind, vis, mut, sub; /* sub: F_* for functions, C_* for contracts */
	bool abstract, anonymous, constant;
	Sym name;
	File *file;
	Decl *contract; /* enclosing contract */
	u32 pos;
	u32 doc;
	/* functions, events, errors, structs (ps = fields), enums (nps = members) */
	Param *ps, *rs;
	u32 nps, nrs;
	u32 attrA, attrB; /* tokens between parameters and body, for modifier calls */
	u32 bodyA, bodyB;
	/* variables and user-defined value types */
	Type *type;
	/* contracts */
	Base *bases;
	u32 nbases;
	Decl **members;
	u32 nmembers;
	Using *usings;
	u32 *mtab; /* hash of member name to 1-based member index */
	u32 mmask;
	u32 nextSame; /* 1-based index of the next member with the same name */
	File *mod;
	/* caches, valid while the generation matches */
	Decl **lin;
	u32 nlin, linGen;
	bool linBusy;
	Sym esig, isig;
	u32 esigGen, isigGen;
	Ref *refs;
	u32 refGen;
	DocInfo *docInfo;
	u32 docGen;
	u32 seen, seenCertain, passed;
};

typedef struct ImportName {
	Sym name, alias;
} ImportName;
typedef struct Import {
	Str spec;
	Sym module; /* import "x" as M */
	ImportName *names;
	u32 nnames;
	bool named;
	File *target;
	Decl *modDecl;
} Import;

struct Cand;
struct File {
	Sym id;
	u8 *text;
	u32 len;
	Arena a;
	bool ok; /* parsed without a syntax error */
	Tok *toks;
	u32 ntoks;
	Doc *docs;
	u32 ndocs;
	Decl **decls;
	u32 ndecls;
	Import *imports;
	u32 nimports;
	Using *usings;
	/* caches */
	struct LookupEntry *lc;
	u32 lcMask, lcUsed, lcGen;
	File **closure;
	u32 nclosure, closureGen;
	u32 mark;
};

typedef struct SymEnt {
	Str s;
	u32 hash;
	u32 elem; /* Sym of the canonical spelling when this names an elementary type */
	u32 mark; /* last contract whose ABI has this signature */
	u8 kw;
} SymEnt;

enum { FAIL_NONE, FAIL_SYNTAX, FAIL_DECLINED, FAIL_USAGE };
typedef struct Engine {
	Arena perm, gen, tmp;
	SymEnt *syms;
	u32 nsyms, symCap;
	u32 *symTab;
	u32 symMask;
	File **files; /* by table slot, open addressing on File.id */
	u32 nfiles, fileMask;
	Using *globals; /* `using ... global` directives, rebuilt per generation */
	u32 globalsGen;
	u32 generation, stamp, depth, refs;
	void *jb[5];
	int failKind;
	char failMsg[400];
	/* selector callback, only used to order overloads the way solc does */
	bool (*selector)(void *, Str, u32 *);
	void *selectorArg;
} Engine;

/* ---- failure: every entry point arms E->jb with __builtin_setjmp ---- */
static NORETURN void fail(Engine *E, int kind) {
	E->failKind = kind;
	__builtin_longjmp(E->jb, 1);
}
static NORETURN void on_oom(void *arg) {
	Engine *E = arg;
	const char *m = "needs too much memory";
	size_t i = 0;
	for (; m[i]; i++) E->failMsg[i] = m[i];
	E->failMsg[i] = 0;
	fail(E, FAIL_DECLINED);
}
static void msg_put(Engine *E, size_t *n, Str s) {
	for (u32 i = 0; i < s.n && *n + 1 < sizeof E->failMsg; i++) E->failMsg[(*n)++] = (char)s.p[i];
	E->failMsg[*n] = 0;
}
static Str cstr(const char *s) {
	u32 n = 0;
	while (s[n]) n++;
	return (Str){(const u8 *)s, n};
}
static Str sym_str(const Engine *E, Sym s) { return E->syms[s].s; }
static NORETURN void decline(Engine *E, const char *why, Sym a, Sym b) {
	size_t n = 0;
	msg_put(E, &n, cstr(why));
	if (a) {
		msg_put(E, &n, LIT(" "));
		msg_put(E, &n, sym_str(E, a));
	}
	if (b) {
		msg_put(E, &n, LIT(" in "));
		msg_put(E, &n, sym_str(E, b));
	}
	fail(E, FAIL_DECLINED);
}

/* ---- interning ---- */
static u32 hash_bytes(const u8 *p, u32 n) {
	u32 h = 2166136261u;
	for (u32 i = 0; i < n; i++) h = (h ^ p[i]) * 16777619u;
	return h ^ h >> 15;
}
static Sym intern(Engine *E, Str s) {
	u32 h = hash_bytes(s.p, s.n);
	for (u32 i = h & E->symMask;; i = (i + 1) & E->symMask) {
		u32 id = E->symTab[i];
		if (!id) {
			if (E->nsyms + 1 >= E->symCap) {
				SymEnt *ns = arena_alloc(&E->perm, sizeof(SymEnt) * E->symCap * 2);
				memcpy(ns, E->syms, sizeof(SymEnt) * E->nsyms);
				E->syms = ns;
				E->symCap *= 2;
				u32 mask = E->symMask * 2 + 1;
				u32 *nt = arena_zalloc(&E->perm, sizeof(u32) * ((size_t)mask + 1));
				for (u32 k = 1; k < E->nsyms; k++) {
					u32 j = E->syms[k].hash & mask;
					while (nt[j]) j = (j + 1) & mask;
					nt[j] = k;
				}
				E->symTab = nt;
				E->symMask = mask;
				return intern(E, s);
			}
			u8 *p = arena_alloc(&E->perm, (size_t)s.n + 1);
			memcpy(p, s.p, s.n);
			id = E->nsyms++;
			E->syms[id] = (SymEnt){{p, s.n}, h, 0, 0, 0};
			E->symTab[i] = id;
			return id;
		}
		if (E->syms[id].hash == h && str_eq(E->syms[id].s, s)) return id;
	}
}

/* Keywords in a fixed order, so the enum below is their Sym. */
#define KEYWORDS(X)                                                                                                    \
	X(pragma) X(import) X(contract) X(interface) X(library) X(abstract) X(is) X(struct) X(enum) X(event) X(error)      \
	X(function) X(constructor) X(fallback) X(receive) X(modifier) X(using) X(for) X(type) X(mapping) X(returns)        \
	X(public) X(external) X(internal) X(private) X(pure) X(view) X(payable) X(constant) X(immutable) X(virtual)        \
	X(override) X(anonymous) X(indexed) X(memory) X(storage) X(calldata) X(as) X(from) X(global) X(transient)          \
	X(assembly) X(new) X(emit) X(revert) X(return) X(if) X(else) X(while) X(do) X(try) X(catch) X(unchecked)           \
	X(delete) X(super) X(this) X(true) X(false) X(break) X(continue) X(throw) X(layout) X(address) X(var) X(notice)    \
	X(inheritdoc) X(param) X(msg) X(block) X(tx) X(sender) X(value) X(length) X(wrap) X(unwrap) X(balance) X(selector) \
	X(origin) X(data) X(sig) X(timestamp) X(number) X(push) X(pop) X(transfer) X(send) X(call) X(delegatecall)         \
	X(staticcall) X(code) X(codehash) X(hex) X(unicode) X(abi) X(string) X(bytes) X(bool) X(at) X(min) X(max)          \
	X(concat) X(artifacts) X(createContract) X(Contract) X(__proto__) X(_) X(in) X(byte)
enum {
	KW_NONE,
#define X(n) KW_##n,
	KEYWORDS(X)
#undef X
	    KW_COUNT
};
/* Words that can precede an identifier without forming a `Type name` declaration. */
static bool is_stmt_word(Sym s) {
	switch (s) {
	case KW_new: case KW_emit: case KW_revert: case KW_return: case KW_else: case KW_do: case KW_delete:
	case KW_if: case KW_while: case KW_for: case KW_try: case KW_catch: case KW_unchecked: case KW_returns:
	case KW_assembly: case KW_break: case KW_continue: case KW_throw: case KW_as: case KW_is:
		return true;
	default:
		return false;
	}
}
#endif
