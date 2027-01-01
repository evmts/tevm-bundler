/* Which errors and events defined outside a contract does it use?
 *
 * solc lists them in the ABI by walking the call graph from the constructor and every external entry point.
 * This file walks the same graph over tokens. Every edge carries a certainty: an edge is certain only when one
 * target remains after applying scope, argument count and the receiver type. A contract whose answer depends on
 * an uncertain edge is declined, never guessed. */
#ifndef USES_H
#define USES_H
#include "sema.h"

enum { REF_VIRTUAL, REF_STATIC, REF_SUPER, REF_ERROR, REF_EVENT };
struct Ref {
	Ref *next;
	u8 kind;
	bool certain;
	Decl *d;
	Sym name;  /* REF_SUPER */
	int arity; /* REF_SUPER, -1 when unknown */
};
typedef struct Local {
	Sym name;
	Type *t;
} Local;
typedef struct Scan {
	Engine *E;
	File *f;
	Decl *c; /* contract whose scope the tokens are in */
	Tok *t;
	Local *loc;
	u32 nloc, caploc;
	Ref *refs;
} Scan;

static void add_ref(Scan *s, u8 kind, bool certain, Decl *d, Sym name, int arity) {
	for (Ref *r = s->refs; r; r = r->next)
		if (r->kind == kind && r->d == d && r->name == name && r->arity == arity) {
			r->certain |= certain;
			return;
		}
	Ref *r = arena_alloc(&s->E->gen, sizeof(Ref));
	*r = (Ref){s->refs, kind, certain, d, name, arity};
	s->refs = r;
}
static void add_local(Scan *s, Sym name, Type *t) {
	if (!name) return;
	if (s->nloc == s->caploc) {
		const u32 cap = s->caploc ? s->caploc * 2 : 16;
		Local *g = arena_alloc(&s->E->gen, sizeof(Local) * cap);
		if (s->nloc) memcpy(g, s->loc, sizeof(Local) * s->nloc);
		s->loc = g;
		s->caploc = cap;
	}
	s->loc[s->nloc++] = (Local){name, t};
}
static Local *find_local(Scan *s, Sym name) {
	for (u32 i = s->nloc; i--;)
		if (s->loc[i].name == name) return &s->loc[i];
	return NULL;
}
/* Number of call arguments in the bracket at `j`, which may hold named arguments. */
static int count_args(const Tok *t, u32 j) {
	u32 a = j + 1, b = t[j].v;
	if (a == b) return 0;
	if (is_op(&t[a], '{') && t[a].v == b - 1) {
		b = t[a].v;
		if (++a == b) return 0;
	}
	int n = 1;
	for (; a < b; a++) {
		if (is_op(&t[a], '(') || is_op(&t[a], '[') || is_op(&t[a], '{')) a = t[a].v;
		else if (is_op(&t[a], ',')) n++;
	}
	return n;
}
/* Index of the `(` when a call follows token `i`, allowing `{value: x}` options, else 0. */
static u32 call_after(const Tok *t, u32 i) {
	if (is_op(&t[i + 1], '(')) return i + 1;
	if (is_op(&t[i + 1], '{') && is_op(&t[t[i + 1].v + 1], '(') && t[i + 2].k == T_ID && is_op(&t[i + 3], ':')) return t[i + 1].v + 1;
	return 0;
}

/* ---- a small, partial expression typer. NULL means unknown ---- */
typedef struct ET {
	RT *r;       /* value of this type */
	Decl *scope; /* or the name of a contract, library, module, enum, struct or UDVT */
} ET;
static const ET UNKNOWN = {NULL, NULL};
static ET type_before(Scan *s, u32 k);
static ET elem_type(Scan *s, Sym canonical, bool payable) {
	RT *r = arena_zalloc(&s->E->gen, sizeof(RT));
	r->k = R_ELEM;
	r->elem = canonical;
	r->payable = payable;
	return (ET){r, NULL};
}
static ET decl_type(Scan *s, u8 k, Decl *d) {
	RT *r = arena_zalloc(&s->E->gen, sizeof(RT));
	r->k = k;
	r->d = d;
	if (k == R_UDVT) r->a = resolve_type(s->E, d->file, d->contract, d->type);
	return (ET){r, NULL};
}
static ET uint256_type(Scan *s) { return elem_type(s, intern(s->E, LIT("uint256")), false); }
static bool same_type(Engine *E, const RT *a, const RT *b) {
	if (a->k != b->k) return false;
	switch (a->k) {
	case R_ELEM: return a->elem == b->elem;
	case R_CONTRACT: case R_ENUM: case R_STRUCT: case R_UDVT: return a->d == b->d;
	case R_ARRAY: return a->dynamic == b->dynamic && a->len == b->len && same_type(E, a->a, b->a);
	case R_MAP: return same_type(E, a->a, b->a) && same_type(E, a->b, b->b);
	default: return false;
	}
}
static ET returns_of(Scan *s, Decl *d) {
	if (d->kind == D_FUNC && d->nrs == 1) return (ET){resolve_type(s->E, d->file, d->contract, d->rs[0].t), NULL};
	return UNKNOWN;
}
/* Type of the call result, when every candidate with this argument count returns the same type. */
static ET common_return(Scan *s, Cand *c, int arity) {
	ET r = UNKNOWN;
	for (; c; c = c->next) {
		if (c->d->kind != D_FUNC || (arity >= 0 && (int)c->d->nps != arity)) continue;
		const ET x = returns_of(s, c->d);
		if (!x.r || (r.r && !same_type(s->E, r.r, x.r))) return UNKNOWN;
		r = x;
	}
	return r;
}
static ET from_decl(Scan *s, Cand *c) {
	if (!c) return UNKNOWN;
	Decl *d = c->d;
	switch (d->kind) {
	case D_VAR: return (ET){resolve_type(s->E, d->file, d->contract, d->type), NULL};
	case D_CONTRACT: case D_MODULE: case D_ENUM: case D_STRUCT: case D_UDVT: return (ET){NULL, d};
	default: return UNKNOWN;
	}
}
static Cand *attached(Scan *s, const RT *recv, Sym name, int arity);
static ET member_type(Scan *s, ET recv, Sym name, int arity) { /* arity < 0: not a call */
	Engine *E = s->E;
	if (recv.scope) {
		Decl *d = recv.scope;
		if (d->kind == D_ENUM && arity < 0) return decl_type(s, R_ENUM, d);
		if (d->kind == D_UDVT && name == KW_wrap) return decl_type(s, R_UDVT, d);
		if (d->kind == D_UDVT && name == KW_unwrap) return (ET){resolve_type(E, d->file, d->contract, d->type), NULL};
		Cand *c = d->kind == D_MODULE ? lookup_file(E, d->mod, name) : d->kind == D_CONTRACT ? lookup_member(E, d, name) : NULL;
		if (arity >= 0 && c && c->d->kind == D_FUNC) return common_return(s, c, arity);
		const ET r = from_decl(s, c);
		if (arity >= 0 && r.scope && r.scope->kind == D_CONTRACT) return decl_type(s, R_CONTRACT, r.scope);
		if (arity >= 0 && r.scope && r.scope->kind == D_STRUCT) return decl_type(s, R_STRUCT, r.scope);
		return r;
	}
	const RT *r = recv.r;
	if (!r) return UNKNOWN;
	if (r->k == R_STRUCT && arity < 0)
		for (u32 i = 0; i < r->d->nps; i++)
			if (r->d->ps[i].name == name) return (ET){param_type(E, r->d, i), NULL};
	if (r->k == R_CONTRACT && arity >= 0) {
		Cand *c = lookup_member(E, r->d, name);
		if (c && c->d->kind == D_VAR) {
			Getter g;
			getter_of(E, c->d, &g);
			return g.value->k == R_STRUCT || (int)g.nkeys != arity ? UNKNOWN : (ET){g.value, NULL};
		}
		if (c) return common_return(s, c, arity);
	}
	if (arity < 0 && (name == KW_length || (name == KW_balance && r->k == R_ELEM))) return uint256_type(s);
	if (arity < 0 && name == KW_code && r->k == R_ELEM) return elem_type(s, KW_bytes, false);
	if (arity < 0 && name == KW_codehash && r->k == R_ELEM) return elem_type(s, intern(E, LIT("bytes32")), false);
	if (arity >= 0) return common_return(s, attached(s, r, name, arity), -1);
	return UNKNOWN;
}
/* Type of the postfix expression whose last token is `k`. */
static ET type_before(Scan *s, u32 k) {
	Engine *E = s->E;
	const Tok *t = &s->t[k];
	ET out = UNKNOWN;
	enter(E);
	if (t->k == T_STR) out = elem_type(s, KW_string, false);
	else if (t->k == T_ID) {
		if (is_op(&s->t[k - 1], '.')) {
			const Tok *h = &s->t[k - 2];
			const bool builtin = h->k == T_ID && !is_op(&h[-1], '.') && !find_local(s, h->v);
			if (builtin && (h->v == KW_msg || h->v == KW_tx || h->v == KW_block)) {
				if (t->v == KW_sender || t->v == KW_origin) out = elem_type(s, KW_address, h->v == KW_tx);
				else if (t->v == KW_data) out = elem_type(s, KW_bytes, false);
				else if (t->v == KW_sig) out = elem_type(s, intern(E, LIT("bytes4")), false);
				else if (t->v == KW_value || t->v == KW_timestamp || t->v == KW_number) out = uint256_type(s);
			} else if ((t->v == KW_max || t->v == KW_min) && is_op(h, ')') && is_kw(&s->t[h->v - 1], KW_type)) {
				const ET in = type_before(s, k - 3);
				const Tok *e = &s->t[k - 3];
				out = e->k == T_ID && E->syms[e->v].elem ? elem_type(s, E->syms[e->v].elem, false)
				      : in.scope && in.scope->kind == D_ENUM ? decl_type(s, R_ENUM, in.scope) : UNKNOWN;
			} else
				out = member_type(s, type_before(s, k - 2), t->v, -1);
		} else {
			Local *l = find_local(s, t->v);
			if (l) out = l->t ? (ET){resolve_type(E, s->f, s->c, l->t), NULL} : UNKNOWN;
			else if (t->v == KW_this && s->c) out = decl_type(s, R_CONTRACT, s->c);
			else if (t->v == KW_true || t->v == KW_false) out = elem_type(s, KW_bool, false);
			else if (!E->syms[t->v].elem) out = from_decl(s, lookup(E, s->f, s->c, t->v));
		}
	} else if (is_op(t, ']')) {
		const u32 open = t->v;
		const ET b = open ? type_before(s, open - 1) : UNKNOWN;
		bool slice = false;
		for (u32 j = open + 1; j < k; j++) {
			if (is_op(&s->t[j], '(') || is_op(&s->t[j], '[')) j = s->t[j].v;
			else slice |= is_op(&s->t[j], ':');
		}
		if (b.r && slice) out = b;
		else if (b.r && b.r->k == R_ARRAY) out = (ET){b.r->a, NULL};
		else if (b.r && b.r->k == R_MAP) out = (ET){b.r->b, NULL};
		else if (b.r && b.r->k == R_ELEM && b.r->elem == KW_bytes) out = elem_type(s, intern(E, LIT("bytes1")), false);
	} else if (is_op(t, ')')) {
		const u32 open = t->v;
		u32 h = open - 1;
		const int arity = count_args(s->t, open);
		if (is_op(&s->t[h], '}') && s->t[h].v) h = s->t[h].v - 1; /* call options */
		const Tok *c = &s->t[h];
		if (c->k == T_ID && !is_stmt_word(c->v)) {
			if (E->syms[c->v].elem) out = elem_type(s, E->syms[c->v].elem, false);
			else if (c->v == KW_payable) out = elem_type(s, KW_address, true);
			else if (is_op(&c[-1], '.')) {
				if (is_kw(&c[-2], KW_abi)) out = elem_type(s, KW_bytes, false);
				else if (is_kw(&c[-2], KW_super) && s->c) out = common_return(s, lookup_member(E, s->c, c->v), arity);
				else if (E->syms[c[-2].v].elem && c[-2].k == T_ID && c->v == KW_concat) out = elem_type(s, E->syms[c[-2].v].elem, false);
				else out = member_type(s, type_before(s, h - 2), c->v, arity);
			} else if (!find_local(s, c->v)) {
				Cand *d = lookup(E, s->f, s->c, c->v);
				if (d && d->d->kind == D_CONTRACT) out = decl_type(s, R_CONTRACT, d->d);
				else if (d && d->d->kind == D_STRUCT) out = decl_type(s, R_STRUCT, d->d);
				else if (d && d->d->kind == D_ENUM) out = decl_type(s, R_ENUM, d->d);
				else if (d) out = common_return(s, d, arity);
			}
		} else if (c->k == T_P || c->k == T_ID) {
			/* Parenthesized. The type is clear when it is one postfix expression or same-typed arithmetic. */
			bool arithmetic = true, compare = false;
			u32 last = open;
			ET first = UNKNOWN;
			bool same = true;
			for (u32 j = open + 1; j <= k; j++) {
				const Tok *x = &s->t[j];
				if (is_op(x, '(') || is_op(x, '[')) {
					j = x->v;
					continue;
				}
				if (x->k != T_P || is_op(x, '.') || (is_op(x, ']') && j < k)) continue;
				if (j < k && j == last + 1) { /* prefix operator */
					arithmetic = false;
					continue;
				}
				if (j < k) {
					const u16 o = x->op;
					if (o == OP2('=', '=') || o == OP2('!', '=') || o == '<' || o == '>' || o == OP2('<', '=') || o == OP2('>', '=') ||
					    o == OP2('&', '&') || o == OP2('|', '|'))
						compare = true;
					else if (precedence(x) < 0)
						arithmetic = false;
				}
				const ET e = s->t[j - 1].k == T_NUM ? UNKNOWN : type_before(s, j - 1);
				if (e.r && first.r) same &= same_type(E, e.r, first.r);
				if (e.r && !first.r) first = e;
				last = j;
			}
			if (compare) out = elem_type(s, KW_bool, false);
			else if (arithmetic && same) out = first;
		}
	}
	leave(E);
	return out;
}

/* ---- `using L for T` ---- */
static void collect_globals(Engine *E) {
	if (E->globalsGen == E->generation) return;
	E->globals = NULL;
	for (u32 i = 0; i <= E->fileMask; i++) {
		if (!E->files[i]) continue;
		for (Using *u = E->files[i]->usings; u; u = u->next) {
			if (!u->global) continue;
			Using *g = arena_alloc(&E->gen, sizeof(Using));
			*g = *u;
			g->next = E->globals;
			E->globals = g;
		}
	}
	E->globalsGen = E->generation;
}
static Cand *functions_of(Engine *E, Using *u, const UsingItem *it, Sym name) {
	Cand *r = NULL;
	if (u->braces) {
		if (it->op || it->path.s[it->path.n - 1] != name) return NULL;
		for (Cand *c = lookup_path(E, u->file, u->contract, it->path); c; c = c->next)
			if (c->d->kind == D_FUNC) r = cand_add(E, r, c->d);
	} else {
		Decl *lib = one_of_kind(lookup_path(E, u->file, u->contract, it->path), D_CONTRACT);
		for (Decl *d = lib ? member_first(lib, name) : NULL; d; d = member_next(lib, d))
			if (d->kind == D_FUNC) r = cand_add(E, r, d);
	}
	return r;
}
static bool target_matches(Engine *E, Using *u, const RT *recv) {
	return !u->target || !recv || same_type(E, resolve_type(E, u->file, u->contract, u->target), recv);
}
static bool converts(Engine *E, const RT *from, const RT *to) {
	if (same_type(E, from, to)) return true;
	if (from->k == R_CONTRACT && to->k == R_CONTRACT) return inherits(E, from->d, to->d);
	if (from->k == R_ELEM && to->k == R_ELEM) {
		const Str a = sym_str(E, from->elem), b = sym_str(E, to->elem);
		return a.p[0] == b.p[0] && a.n <= b.n && a.p[a.n - 1] != 's' && b.p[b.n - 1] != 's' && (a.n < b.n || str_cmp(a, b) <= 0);
	}
	return false;
}
/* Library and free functions callable as `recv.name(...)` with `arity` arguments. recv NULL = any type. */
static Cand *attached(Scan *s, const RT *recv, Sym name, int arity) {
	Engine *E = s->E;
	Cand *r = NULL;
	collect_globals(E);
	Using *sets[] = {s->c ? s->c->usings : NULL, s->f->usings, E->globals};
	for (u32 q = 0; q < COUNT(sets); q++)
		for (Using *u = sets[q]; u; u = u->next)
			for (u32 i = 0; i < u->n; i++) {
				Cand *c = functions_of(E, u, &u->items[i], name);
				if (!c || !target_matches(E, u, recv)) continue;
				for (; c; c = c->next) {
					Decl *d = c->d;
					if (!d->nps || (arity >= 0 && (int)d->nps != arity + 1)) continue;
					if (recv && !converts(E, recv, param_type(E, d, 0))) continue;
					r = cand_add(E, r, d);
				}
			}
	return r;
}
/* Could `x.name(...)` be an external call or a built-in for some type of x? */
static bool is_member_elsewhere(Engine *E, Sym name, int arity) {
	switch (name) {
	case KW_push: case KW_pop: case KW_transfer: case KW_send: case KW_call: case KW_delegatecall: case KW_staticcall:
		return true;
	}
	for (u32 i = 0; i <= E->fileMask; i++) {
		if (!E->files[i]) continue;
		for (u32 k = 0; k < E->files[i]->ndecls; k++) {
			const Decl *c = E->files[i]->decls[k];
			if (c->kind != D_CONTRACT || c->sub == C_LIBRARY) continue;
			for (const Decl *d = member_first(c, name); d; d = member_next(c, d))
				if (is_exposed(d) && (d->kind == D_VAR || (int)d->nps == arity)) return true;
		}
	}
	return false;
}

static bool is_delegate(const Decl *d) { return in_library(d) && (d->vis == VIS_PUBLIC || d->vis == VIS_EXTERNAL); }

/* Narrows overloads by comparing the types of simple arguments. Returns the survivors. */
static Cand *narrow(Scan *s, Cand *c, u32 open, u32 skip) {
	Engine *E = s->E;
	if (!c || !c->next || is_op(&s->t[open + 1], '{')) return c;
	const u32 close = s->t[open].v;
	u32 arg = skip;
	for (u32 j = open + 1; j <= close; j++) {
		const Tok *x = &s->t[j];
		if (j < close && (is_op(x, '(') || is_op(x, '[') || is_op(x, '{'))) {
			j = x->v;
			continue;
		}
		if (j < close && !is_op(x, ',')) continue;
		/* The argument is one postfix expression only if no operator sits at depth 0. */
		bool simple = true;
		for (u32 b = j; b-- > open + 1;) {
			const Tok *y = &s->t[b];
			if (is_op(y, ')') || is_op(y, ']')) {
				b = y->v;
				if (b == open + 1) break;
				continue;
			}
			if (is_op(y, ',')) break;
			if (y->k == T_P && !is_op(y, '.')) simple = false;
			if (y->k == T_ID && is_stmt_word(y->v)) simple = false;
		}
		const ET e = simple && j > open + 1 ? type_before(s, j - 1) : UNKNOWN;
		if (e.r && s->t[j - 1].k != T_STR) {
			Cand *exact = NULL, *loose = NULL;
			for (Cand *k = c; k; k = k->next) {
				if (arg >= k->d->nps) continue;
				const RT *want = param_type(E, k->d, arg);
				if (same_type(E, e.r, want)) exact = cand_add(E, exact, k->d);
				if (converts(E, e.r, want)) loose = cand_add(E, loose, k->d);
			}
			/* An exact match on one argument decides only when nothing else converts. */
			if (loose && !loose->next) return loose;
			if (loose) c = loose;
			(void)exact;
		}
		arg++;
	}
	return c;
}

static void ref_functions(Scan *s, Cand *all, u32 open, bool virtual_, u32 skip, bool unsure) {
	Engine *E = s->E;
	const int arity = open ? count_args(s->t, open) + (int)skip : -1;
	Cand *c = NULL;
	for (Cand *k = all; k; k = k->next) {
		if (k->d->kind != D_FUNC || (arity >= 0 && (int)k->d->nps != arity)) continue;
		bool dup = false; /* an override is not another candidate */
		for (Cand *o = c; o; o = o->next) dup |= internal_sig(E, o->d) == internal_sig(E, k->d);
		if (!dup) c = cand_add(E, c, k->d);
	}
	if (open) c = narrow(s, c, open, skip);
	const bool certain = c && !c->next && !unsure;
	for (; c; c = c->next)
		if (!is_delegate(c->d) || s->c == c->d->contract) add_ref(s, virtual_ ? REF_VIRTUAL : REF_STATIC, certain, c->d, 0, 0);
}
static void ref_event_or_error(Scan *s, Cand *all, u32 open) {
	const int arity = count_args(s->t, open);
	Cand *c = NULL;
	for (Cand *k = all; k; k = k->next)
		if ((k->d->kind == D_ERROR || k->d->kind == D_EVENT) && (int)k->d->nps == arity) {
			bool dup = false;
			for (Cand *o = c; o; o = o->next) dup |= external_sig(s->E, o->d) == external_sig(s->E, k->d);
			if (!dup) c = cand_add(s->E, c, k->d);
		}
	const bool certain = c && !c->next;
	for (; c; c = c->next) add_ref(s, c->d->kind == D_ERROR ? REF_ERROR : REF_EVENT, certain, c->d, 0, 0);
}

/* `Type name` where a statement, parameter or tuple component may start. Returns the index of the name, else 0. */
static u32 local_decl_at(Scan *s, u32 i) {
	const Tok *t = s->t;
	const Tok *prev = &t[i - 1];
	if (!(is_op(prev, '{') || is_op(prev, '}') || is_op(prev, ';') || is_op(prev, '(') || is_op(prev, ',') || is_op(prev, ')'))) return 0;
	u32 j = i;
	if (is_kw(&t[j], KW_mapping) && is_op(&t[j + 1], '(')) j = t[j + 1].v + 1;
	else if (is_kw(&t[j], KW_function) && is_op(&t[j + 1], '(')) {
		for (j = t[j + 1].v + 1; t[j].k == T_ID && (vis_of(t[j].v) || mut_of(t[j].v) != MUT_NONPAYABLE); j++) {}
		if (is_kw(&t[j], KW_returns)) j = t[j + 1].v + 1;
	} else if (is_stmt_word(t[j].v)) return 0;
	else {
		for (j++; is_op(&t[j], '.') && t[j + 1].k == T_ID; j += 2) {}
		if (is_kw(&t[j], KW_payable)) j++;
	}
	while (is_op(&t[j], '[')) j = t[j].v + 1;
	if (is_kw(&t[j], KW_memory) || is_kw(&t[j], KW_storage) || is_kw(&t[j], KW_calldata)) j++;
	if (t[j].k != T_ID || is_stmt_word(t[j].v)) return 0;
	const Tok *n = &t[j + 1];
	return is_op(n, '=') || is_op(n, ';') || is_op(n, ',') || is_op(n, ')') ? j : 0;
}

static void scan_operators(Scan *s, u32 i) {
	Engine *E = s->E;
	for (Using *u = E->globals; u; u = u->next)
		for (u32 k = 0; k < u->n; k++) {
			if (!u->braces || u->items[k].op != s->t[i].op) continue;
			RT *want = u->target ? resolve_type(E, u->file, u->contract, u->target) : NULL;
			const Tok *l = &s->t[i - 1];
			const bool has_left = l->k == T_ID ? !is_stmt_word(l->v) : l->k == T_NUM || l->k == T_STR || is_op(l, ')') || is_op(l, ']');
			ET e = has_left ? type_before(s, i - 1) : UNKNOWN;
			if (!e.r && has_left && l->k == T_NUM) continue; /* literals never have a user-defined type */
			if (e.r && (!want || !same_type(E, e.r, want))) continue;
			for (Cand *c = lookup_path(E, u->file, u->contract, u->items[k].path); c; c = c->next)
				if (c->d->kind == D_FUNC && c->d->nps == (has_left ? 2u : 1u)) add_ref(s, REF_STATIC, e.r != NULL, c->d, 0, 0);
		}
}

static void scan_range(Scan *s, u32 a, u32 b) {
	Engine *E = s->E;
	const Tok *t = s->t;
	collect_globals(E);
	for (u32 i = a; i < b; i++) {
		if (t[i].k == T_P && E->globals && t[i].op != '(' && t[i].op != ')' && t[i].op != ';' && t[i].op != ',' && t[i].op != '.')
			scan_operators(s, i);
		if (t[i].k != T_ID) continue;
		const Sym name = t[i].v;
		if (name == KW_assembly) {
			u32 j = i + 1;
			if (t[j].k == T_STR) j++;
			if (is_op(&t[j], '(')) j = t[j].v + 1;
			if (is_op(&t[j], '{')) i = t[j].v;
			continue;
		}
		const u32 dn = local_decl_at(s, i);
		if (dn) {
			P p = {E, s->f, s->f->toks, i, s->c};
			add_local(s, t[dn].v, parse_type(&p));
			i = dn;
			continue;
		}
		if (is_op(&t[i - 1], '.')) { /* member of an expression */
			const u32 open = call_after(t, i);
			if (!open) continue;
			const int arity = count_args(t, open);
			Cand *any = attached(s, NULL, name, arity);
			if (!any) continue;
			const ET e = type_before(s, i - 2);
			if (e.scope) continue; /* Lib.f(...) and M.f(...) were handled at their head */
			if (e.r) {
				if (e.r->k == R_CONTRACT) {
					bool external = false;
					for (Cand *c = lookup_member(E, e.r->d, name); c; c = c->next)
						external |= is_exposed(c->d) && (c->d->kind == D_VAR || (int)c->d->nps == arity);
					if (external) continue;
				}
				Cand *c = attached(s, e.r, name, arity);
				ref_functions(s, c, open, false, 1, false);
			} else
				ref_functions(s, any, open, false, 1, is_member_elsewhere(E, name, arity));
			continue;
		}
		if (name == KW_new) {
			P p = {E, s->f, s->f->toks, i + 1, s->c};
			(void)parse_type(&p);
			i = p.i - 1;
			continue;
		}
		if (name == KW_super && is_op(&t[i + 1], '.') && t[i + 2].k == T_ID) {
			const u32 open = call_after(t, i + 2);
			add_ref(s, REF_SUPER, true, s->c, t[i + 2].v, open ? count_args(t, open) : -1);
			i += 2;
			continue;
		}
		if (is_stmt_word(name) || name == KW_this || find_local(s, name)) continue;
		if (is_op(&t[i + 1], ':') && (is_op(&t[i - 1], '{') || is_op(&t[i - 1], ','))) continue; /* named argument */
		Cand *c = lookup(E, s->f, s->c, name);
		if (!c) continue;
		u32 j = i; /* last token of the qualified name */
		bool member = s->c != NULL && c->d->contract != NULL, qualified = false;
		while (c && (c->d->kind == D_MODULE || c->d->kind == D_CONTRACT) && is_op(&t[j + 1], '.') && t[j + 2].k == T_ID) {
			Decl *d = c->d;
			c = d->kind == D_MODULE ? lookup_file(E, d->mod, t[j + 2].v) : lookup_member(E, d, t[j + 2].v);
			if (d->kind == D_CONTRACT) {
				qualified = true;
				/* `IFoo.bar` is a selector or an external call unless IFoo is a library or a base. */
				if (d->sub != C_LIBRARY && c && c->d->kind == D_FUNC && !(s->c && inherits(E, s->c, d))) c = NULL;
			}
			member = false;
			j += 2;
		}
		if (c) {
			const u32 open = call_after(t, j);
			if (c->d->kind == D_FUNC) ref_functions(s, c, open, member && !qualified, 0, false);
			else if (open && (c->d->kind == D_ERROR || c->d->kind == D_EVENT)) ref_event_or_error(s, c, open);
		}
		i = j;
	}
}

static Ref *function_refs(Engine *E, Decl *d) {
	if (d->refGen == E->generation) return d->refs;
	Scan s = {E, d->file, d->contract, d->file->toks, NULL, 0, 0, NULL};
	if (d->kind == D_VAR) scan_range(&s, d->bodyA, d->bodyB);
	else {
		for (u32 i = 0; i < d->nps; i++) add_local(&s, d->ps[i].name, d->ps[i].t);
		for (u32 i = 0; i < d->nrs; i++) add_local(&s, d->rs[i].name, d->rs[i].t);
		const Tok *t = s.t;
		for (u32 i = d->attrA; i < d->attrB; i++) { /* modifiers and base constructor calls */
			if (t[i].k != T_ID || vis_of(t[i].v) || mut_of(t[i].v) != MUT_NONPAYABLE || t[i].v == KW_virtual) continue;
			if (t[i].v == KW_override) {
				if (is_op(&t[i + 1], '(')) i = t[i + 1].v;
				continue;
			}
			Cand *c = lookup(E, d->file, d->contract, t[i].v);
			bool qualified = false;
			while (is_op(&t[i + 1], '.') && c) {
				c = c->d->kind == D_MODULE ? lookup_file(E, c->d->mod, t[i + 2].v) : c->d->kind == D_CONTRACT ? lookup_member(E, c->d, t[i + 2].v) : NULL;
				qualified = true;
				i += 2;
			}
			Decl *m = one_of_kind(c, D_MODIFIER);
			if (m) add_ref(&s, qualified ? REF_STATIC : REF_VIRTUAL, true, m, 0, 0);
			if (is_op(&t[i + 1], '(')) {
				scan_range(&s, i + 2, t[i + 1].v);
				i = t[i + 1].v;
			}
		}
		if (d->bodyB) scan_range(&s, d->bodyA, d->bodyB);
	}
	d->refs = s.refs;
	d->refGen = E->generation;
	return d->refs;
}

/* The implementation that runs when a contract of type `top` calls `d`. */
static Decl *resolve_virtual(Engine *E, Decl *top, Decl *d) {
	if (!d->contract || in_library(d) || d->vis == VIS_PRIVATE) return d;
	for (u32 i = 0; i < top->nlin; i++)
		for (Decl *x = member_first(top->lin[i], d->name); x; x = member_next(top->lin[i], x)) {
			if (x->kind != d->kind || x->sub != d->sub) continue;
			if (x == d || d->kind == D_MODIFIER || (x->nps == d->nps && internal_sig(E, x) == internal_sig(E, d))) return x;
		}
	return d;
}

typedef struct Use {
	Decl *d;
	bool certain;
} Use;
typedef struct Uses {
	Use *v;
	u32 n, cap;
} Uses;
typedef struct Work {
	Decl **v;
	bool *certain;
	u32 n, cap;
} Work;
static void add_use(Engine *E, Uses *u, Decl *d, bool certain) {
	for (u32 i = 0; i < u->n; i++)
		if (u->v[i].d == d) {
			u->v[i].certain |= certain;
			return;
		}
	if (u->n == u->cap) {
		const u32 cap = u->cap ? u->cap * 2 : 16;
		Use *v = arena_alloc(&E->tmp, sizeof(Use) * cap);
		if (u->n) memcpy(v, u->v, sizeof(Use) * u->n);
		u->v = v;
		u->cap = cap;
	}
	u->v[u->n++] = (Use){d, certain};
}
static void visit(Engine *E, Work *w, Decl *d, bool certain, u32 stamp) {
	/* Visit once per certainty: a certain path must upgrade everything behind an uncertain one. */
	if (certain ? d->seenCertain == stamp : d->seen == stamp || d->seenCertain == stamp) return;
	*(certain ? &d->seenCertain : &d->seen) = stamp;
	if (w->n == w->cap) {
		const u32 cap = w->cap ? w->cap * 2 : 64;
		Decl **v = arena_alloc(&E->tmp, sizeof(Decl *) * cap);
		bool *c = arena_alloc(&E->tmp, cap);
		if (w->n) {
			memcpy(v, w->v, sizeof(Decl *) * w->n);
			memcpy(c, w->certain, w->n);
		}
		w->v = v;
		w->certain = c;
		w->cap = cap;
	}
	w->v[w->n] = d;
	w->certain[w->n++] = certain;
}
static void collect_uses(Engine *E, Decl *top, Uses *out) {
	linearize(E, top);
	const u32 stamp = ++E->stamp;
	Work w = {0};
	bool special[F_RECEIVE + 1] = {false}; /* only the most derived fallback and receive run */
	for (u32 i = 0; i < top->nlin; i++) {
		Decl *c = top->lin[i];
		for (u32 k = 0; k < c->nmembers; k++) {
			Decl *d = c->members[k];
			if (d->kind == D_VAR ? d->bodyB != 0 : d->kind == D_FUNC && (d->sub != F_PLAIN || is_exposed(d))) {
				if (d->kind == D_FUNC && d->sub == F_PLAIN && resolve_virtual(E, top, d) != d) continue; /* overridden */
				if (d->kind == D_FUNC && (d->sub == F_FALLBACK || d->sub == F_RECEIVE)) {
					if (special[d->sub]) continue;
					special[d->sub] = true;
				}
				visit(E, &w, d, true, stamp);
			}
		}
		for (u32 k = 0; k < c->nbases; k++) {
			if (c->bases[k].argA == c->bases[k].argB) continue;
			Scan s = {E, c->file, c, c->file->toks, NULL, 0, 0, NULL};
			scan_range(&s, c->bases[k].argA, c->bases[k].argB);
			for (Ref *r = s.refs; r; r = r->next)
				if (r->kind == REF_ERROR || r->kind == REF_EVENT) add_use(E, out, r->d, r->certain);
				else if (r->kind != REF_SUPER) visit(E, &w, r->kind == REF_VIRTUAL ? resolve_virtual(E, top, r->d) : r->d, r->certain, stamp);
		}
	}
	for (u32 i = 0; i < w.n; i++) {
		const bool sure = w.certain[i];
		for (Ref *r = function_refs(E, w.v[i]); r; r = r->next) {
			const bool c = sure && r->certain;
			if (r->kind == REF_ERROR || r->kind == REF_EVENT) add_use(E, out, r->d, c);
			else if (r->kind == REF_SUPER) {
				u32 at = 0;
				while (at < top->nlin && top->lin[at] != r->d) at++;
				Cand *found = NULL;
				for (at++; at < top->nlin; at++)
					for (Decl *x = member_first(top->lin[at], r->name); x; x = member_next(top->lin[at], x)) {
						if (x->kind != D_FUNC || x->vis == VIS_PRIVATE || (r->arity >= 0 && (int)x->nps != r->arity)) continue;
						bool dup = false;
						for (Cand *o = found; o; o = o->next) dup |= internal_sig(E, o->d) == internal_sig(E, x);
						if (!dup) found = cand_add(E, found, x);
					}
				for (Cand *k = found; k; k = k->next) visit(E, &w, k->d, c && !found->next, stamp);
			} else
				visit(E, &w, r->kind == REF_VIRTUAL ? resolve_virtual(E, top, r->d) : r->d, c, stamp);
		}
	}
}
#endif
