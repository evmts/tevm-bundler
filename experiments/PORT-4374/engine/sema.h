/* Name lookup, inheritance, types and canonical signatures. */
#ifndef SEMA_H
#define SEMA_H
#include "parse.h"

typedef struct Cand {
	Decl *d;
	struct Cand *next;
} Cand;
typedef struct LookupEntry {
	Sym s; /* 0 = empty slot */
	bool busy;
	Cand *c;
} LookupEntry;

/* ---- files ---- */
static File *find_file(const Engine *E, Sym id) {
	for (u32 i = (id * 2654435761u) & E->fileMask; E->files[i]; i = (i + 1) & E->fileMask)
		if (E->files[i]->id == id) return E->files[i];
	return NULL;
}
static void put_file(Engine *E, File *f) {
	if ((E->nfiles + 1) * 2 > E->fileMask) {
		const u32 mask = E->fileMask * 2 + 1;
		File **t = arena_zalloc(&E->perm, sizeof(File *) * ((size_t)mask + 1));
		for (u32 i = 0; i <= E->fileMask; i++) {
			if (!E->files[i]) continue;
			u32 j = (E->files[i]->id * 2654435761u) & mask;
			while (t[j]) j = (j + 1) & mask;
			t[j] = E->files[i];
		}
		E->files = t;
		E->fileMask = mask;
	}
	u32 i = (f->id * 2654435761u) & E->fileMask;
	while (E->files[i]) i = (i + 1) & E->fileMask;
	E->files[i] = f;
	E->nfiles++;
}

static Cand *cand_add(Engine *E, Cand *list, Decl *d) {
	Cand **t = &list;
	for (; *t; t = &(*t)->next)
		if ((*t)->d == d) return list;
	*t = arena_alloc(&E->gen, sizeof(Cand));
	**t = (Cand){d, NULL};
	return list;
}

/* Files reachable through imports that bring in every name (`import "x";`), including `f` itself. */
static void plain_closure(Engine *E, File *f) {
	if (f->closureGen == E->generation) return;
	u32 cap = 8, n = 1;
	File **v = arena_alloc(&E->gen, sizeof(File *) * cap);
	const u32 stamp = ++E->stamp;
	v[0] = f;
	f->mark = stamp;
	for (u32 k = 0; k < n; k++)
		for (u32 i = 0; i < v[k]->nimports; i++) {
			const Import *m = &v[k]->imports[i];
			if (m->module || m->named || !m->target || m->target->mark == stamp) continue;
			if (n == cap) {
				File **g = arena_alloc(&E->gen, sizeof(File *) * cap * 2);
				memcpy(g, v, sizeof(File *) * n);
				v = g;
				cap *= 2;
			}
			m->target->mark = stamp;
			v[n++] = m->target;
		}
	f->closure = v;
	f->nclosure = n;
	f->closureGen = E->generation;
}

static LookupEntry *lookup_slot(Engine *E, File *f, Sym s) {
	if (f->lcGen != E->generation || f->lcUsed * 2 >= f->lcMask) {
		const u32 mask = f->lcGen != E->generation ? 31 : f->lcMask * 2 + 1;
		LookupEntry *t = arena_zalloc(&E->gen, sizeof(LookupEntry) * ((size_t)mask + 1));
		if (f->lcGen == E->generation)
			for (u32 i = 0; i <= f->lcMask; i++) {
				if (!f->lc[i].s) continue;
				u32 j = f->lc[i].s & mask;
				while (t[j].s) j = (j + 1) & mask;
				t[j] = f->lc[i];
			}
		else
			f->lcUsed = 0;
		f->lc = t;
		f->lcMask = mask;
		f->lcGen = E->generation;
	}
	u32 i = s & f->lcMask;
	while (f->lc[i].s && f->lc[i].s != s) i = (i + 1) & f->lcMask;
	return &f->lc[i];
}
static Cand *lookup_file(Engine *E, File *f, Sym s) {
	LookupEntry *e = lookup_slot(E, f, s);
	if (e->s) return e->busy ? NULL : e->c;
	*e = (LookupEntry){s, true, NULL};
	f->lcUsed++;
	enter(E);
	plain_closure(E, f);
	Cand *r = NULL;
	for (u32 k = 0; k < f->nclosure; k++) {
		File *g = f->closure[k];
		for (u32 i = 0; i < g->ndecls; i++)
			if (g->decls[i]->name == s) r = cand_add(E, r, g->decls[i]);
		for (u32 i = 0; i < g->nimports; i++) {
			Import *m = &g->imports[i];
			if (m->module == s && m->target) {
				if (!m->modDecl) {
					m->modDecl = arena_zalloc(&g->a, sizeof(Decl));
					m->modDecl->kind = D_MODULE;
					m->modDecl->name = s;
					m->modDecl->file = g;
				}
				m->modDecl->mod = m->target;
				r = cand_add(E, r, m->modDecl);
			}
			for (u32 q = 0; q < m->nnames; q++)
				if (m->names[q].alias == s && m->target)
					for (Cand *c = lookup_file(E, m->target, m->names[q].name); c; c = c->next) r = cand_add(E, r, c->d);
		}
	}
	leave(E);
	e = lookup_slot(E, f, s); /* the table may have grown */
	e->busy = false;
	e->c = r;
	return r;
}

/* ---- inheritance ---- */
static Decl *one_of_kind(Cand *c, u8 kind) {
	for (; c; c = c->next)
		if (c->d->kind == kind) return c->d;
	return NULL;
}
static Decl *resolve_base(Engine *E, const Decl *c, Path path) {
	Cand *k = lookup_file(E, c->file, path.s[0]);
	for (u32 i = 1; i < path.n && k; i++) k = k->d->kind == D_MODULE ? lookup_file(E, k->d->mod, path.s[i]) : NULL;
	Decl *d = one_of_kind(k, D_CONTRACT);
	if (!d) decline(E, "unknown base contract", path.s[path.n - 1], c->name);
	return d;
}
/* C3, with the most derived contract first and later bases closer to it, as Solidity defines it. */
static void linearize(Engine *E, Decl *c) {
	if (c->linGen == E->generation) return;
	if (c->linBusy) decline(E, "cyclic inheritance at", c->name, 0);
	c->linBusy = true;
	enter(E);
	const u32 nb = c->nbases;
	Decl ***lists = arena_alloc(&E->gen, sizeof(Decl **) * ((size_t)nb + 1));
	u32 *len = arena_alloc(&E->gen, sizeof(u32) * ((size_t)nb + 1)), *at = arena_zalloc(&E->gen, sizeof(u32) * ((size_t)nb + 1));
	u32 total = 1;
	lists[nb] = arena_alloc(&E->gen, sizeof(Decl *) * ((size_t)nb + 1));
	len[nb] = nb;
	for (u32 i = 0; i < nb; i++) {
		Decl *b = resolve_base(E, c, c->bases[nb - 1 - i].path);
		linearize(E, b);
		lists[i] = b->lin;
		len[i] = b->nlin;
		total += b->nlin;
		lists[nb][i] = b;
	}
	Decl **out = arena_alloc(&E->gen, sizeof(Decl *) * total);
	u32 n = 0;
	out[n++] = c;
	for (;;) {
		Decl *pick = NULL;
		bool left = false;
		for (u32 i = 0; i <= nb && !pick; i++) {
			if (at[i] == len[i]) continue;
			left = true;
			Decl *h = lists[i][at[i]];
			bool in_tail = false;
			for (u32 j = 0; j <= nb && !in_tail; j++)
				for (u32 k = at[j] + 1; k < len[j]; k++) in_tail |= lists[j][k] == h;
			if (!in_tail) pick = h;
		}
		if (!left) break;
		if (!pick) decline(E, "inheritance cannot be linearized for", c->name, 0);
		out[n++] = pick;
		for (u32 j = 0; j <= nb; j++)
			if (at[j] < len[j] && lists[j][at[j]] == pick) at[j]++;
	}
	c->lin = out;
	c->nlin = n;
	c->linGen = E->generation;
	c->linBusy = false;
	leave(E);
}
static bool inherits(Engine *E, Decl *c, const Decl *base) {
	linearize(E, c);
	for (u32 i = 0; i < c->nlin; i++)
		if (c->lin[i] == base) return true;
	return false;
}

/* Members of a contract by name: derived contracts first, private members of bases skipped. */
static Cand *lookup_member(Engine *E, Decl *c, Sym s) {
	linearize(E, c);
	Cand *r = NULL;
	for (u32 i = 0; i < c->nlin; i++)
		for (Decl *d = member_first(c->lin[i], s); d; d = member_next(c->lin[i], d)) {
			if (i && d->vis == VIS_PRIVATE) continue;
			if (d->kind == D_FUNC && d->sub != F_PLAIN) continue;
			r = cand_add(E, r, d);
		}
	return r;
}
static Cand *lookup(Engine *E, File *f, Decl *c, Sym s) {
	if (c) {
		Cand *r = lookup_member(E, c, s);
		if (r) return r;
	}
	return lookup_file(E, f, s);
}
/* Follows `A.B.C` through modules and contracts. */
static Cand *lookup_path(Engine *E, File *f, Decl *c, Path path) {
	Cand *k = lookup(E, f, c, path.s[0]);
	for (u32 i = 1; i < path.n && k; i++) {
		Decl *d = k->d;
		k = d->kind == D_MODULE ? lookup_file(E, d->mod, path.s[i]) : d->kind == D_CONTRACT ? lookup_member(E, d, path.s[i]) : NULL;
	}
	return k;
}

/* ---- types ---- */
enum { R_ELEM, R_CONTRACT, R_ENUM, R_STRUCT, R_UDVT, R_ARRAY, R_MAP, R_FUNC };
struct RT {
	u8 k;
	bool payable;
	bool dynamic; /* array without a length */
	Sym elem;
	u64 len;
	RT *a, *b; /* array base; mapping key and value; underlying type of a UDVT */
	Decl *d;
	Type *t;
	File *f; /* scope in which `t` was written, for function types */
	Decl *c;
};

typedef struct CE {
	Engine *E;
	File *f;
	Decl *c;
	u32 i, end;
} CE;
static i128 eval_binary(CE *e, int min);
static i128 eval_range(Engine *E, File *f, Decl *c, u32 a, u32 b) {
	CE e = {E, f, c, a, b};
	enter(E);
	const i128 v = eval_binary(&e, 0);
	leave(E);
	if (e.i != e.end) decline(E, "unsupported constant expression", 0, c ? c->name : 0);
	return v;
}
static void no_overflow(CE *e, bool overflow) {
	if (overflow) decline(e->E, "constant expression is too large", 0, e->c ? e->c->name : 0);
}
static i128 eval_unary(CE *e) {
	const Tok *t = &e->f->toks[e->i];
	if (e->i >= e->end) decline(e->E, "unsupported constant expression", 0, 0);
	if (is_op(t, '-') || is_op(t, '~')) {
		e->i++;
		const i128 v = eval_unary(e);
		return is_op(t, '-') ? -v : ~v;
	}
	if (is_op(t, '(')) {
		const i128 v = eval_range(e->E, e->f, e->c, e->i + 1, t->v);
		e->i = t->v + 1;
		return v;
	}
	if (t->k == T_NUM) {
		const u8 *p = e->f->text + t->pos;
		const u32 n = t->end - t->pos;
		const bool hex = n > 2 && p[0] == '0' && (p[1] | 32) == 'x';
		i128 v = 0;
		for (u32 i = hex ? 2 : 0; i < n; i++) {
			if (p[i] == '_') continue;
			const u8 c = p[i] | 32;
			if (!hex && c == 'e') {
				u32 x = 0;
				for (i++; i < n; i++) {
					if (!is_digit(p[i])) decline(e->E, "unsupported number literal", 0, 0);
					x = x * 10 + (u32)(p[i] - '0');
					no_overflow(e, x > 38);
				}
				for (; x; x--) no_overflow(e, __builtin_mul_overflow(v, (i128)10, &v));
				break;
			}
			const int dig = is_digit(p[i]) ? p[i] - '0' : hex && c >= 'a' && c <= 'f' ? c - 'a' + 10 : -1;
			if (dig < 0) decline(e->E, "unsupported number literal", 0, 0);
			no_overflow(e, __builtin_mul_overflow(v, (i128)(hex ? 16 : 10), &v) || __builtin_add_overflow(v, (i128)dig, &v));
		}
		e->i++;
		if (e->i < e->end && e->f->toks[e->i].k == T_ID) decline(e->E, "unit in a constant expression", 0, 0);
		return v;
	}
	if (t->k == T_ID) {
		u32 n = 1;
		while (e->i + 2 * n < e->end && is_op(&t[2 * n - 1], '.') && t[2 * n].k == T_ID) n++;
		Path path = {arena_alloc(&e->E->tmp, sizeof(Sym) * n), n};
		for (u32 k = 0; k < n; k++) path.s[k] = t[2 * k].v;
		Decl *d = one_of_kind(lookup_path(e->E, e->f, e->c, path), D_VAR);
		if (!d || !d->constant || !d->bodyB) decline(e->E, "unknown constant", path.s[n - 1], e->c ? e->c->name : 0);
		e->i += 2 * n - 1;
		return eval_range(e->E, d->file, d->contract, d->bodyA, d->bodyB);
	}
	decline(e->E, "unsupported constant expression", 0, e->c ? e->c->name : 0);
}
static int precedence(const Tok *t) {
	if (t->k != T_P) return -1;
	switch (t->op) {
	case '|': return 1;
	case '^': return 2;
	case '&': return 3;
	case OP2('<', '<'): case OP2('>', '>'): return 4;
	case '+': case '-': return 5;
	case '*': case '/': case '%': return 6;
	case OP2('*', '*'): return 7;
	default: return -1;
	}
}
static i128 eval_binary(CE *e, int min) {
	i128 v = eval_unary(e);
	while (e->i < e->end) {
		const Tok *t = &e->f->toks[e->i];
		const int pr = precedence(t);
		if (pr < min || pr < 0) break;
		e->i++;
		const i128 w = eval_binary(e, t->op == OP2('*', '*') ? pr : pr + 1);
		bool bad = false;
		switch (t->op) {
		case '|': v |= w; break;
		case '^': v ^= w; break;
		case '&': v &= w; break;
		case '+': bad = __builtin_add_overflow(v, w, &v); break;
		case '-': bad = __builtin_sub_overflow(v, w, &v); break;
		case '*': bad = __builtin_mul_overflow(v, w, &v); break;
		case '/': /* solc keeps fractions here, so only exact division is safe to evaluate */
		case '%':
			/* 64-bit only: 128-bit division would need a compiler support library */
			if (w == 0 || v != (int64_t)v || w != (int64_t)w || (w == -1 && v == INT64_MIN)) bad = true;
			else if (t->op == '%') v = (int64_t)v % (int64_t)w;
			else if ((int64_t)v % (int64_t)w) bad = true;
			else v = (int64_t)v / (int64_t)w;
			break;
		case OP2('<', '<'):
			for (i128 k = 0; k < w && !bad; k++) bad = __builtin_mul_overflow(v, (i128)2, &v);
			break;
		case OP2('>', '>'): v = w > 126 ? 0 : v >> (int)w; break;
		default: {
			i128 r = 1;
			if (w < 0) bad = true;
			for (i128 k = 0; k < w && !bad; k++) bad = __builtin_mul_overflow(r, v, &r);
			v = r;
		}
		}
		no_overflow(e, bad);
	}
	return v;
}

static RT *resolve_type(Engine *E, File *f, Decl *c, Type *t) {
	if (t->rtGen == E->generation) return t->rt;
	enter(E);
	RT *r = arena_zalloc(&E->gen, sizeof(RT));
	switch (t->k) {
	case TY_ELEM:
		r->k = R_ELEM;
		r->elem = t->elem;
		r->payable = t->payable;
		break;
	case TY_MAP:
		r->k = R_MAP;
		r->a = resolve_type(E, f, c, t->key);
		r->b = resolve_type(E, f, c, t->val);
		r->t = t;
		break;
	case TY_ARRAY:
		r->k = R_ARRAY;
		r->a = resolve_type(E, f, c, t->val);
		r->dynamic = t->lenA == t->lenB;
		if (!r->dynamic) {
			const i128 v = eval_range(E, f, c, t->lenA, t->lenB);
			if (v <= 0 || v >> 64) decline(E, "unsupported array length", 0, c ? c->name : 0);
			r->len = (u64)v;
		}
		break;
	case TY_FUNC:
		r->k = R_FUNC;
		r->t = t;
		r->f = f;
		r->c = c;
		break;
	case TY_PATH: {
		Cand *k = lookup_path(E, f, c, t->path);
		for (; k; k = k->next)
			if (k->d->kind == D_CONTRACT || k->d->kind == D_STRUCT || k->d->kind == D_ENUM || k->d->kind == D_UDVT) break;
		if (!k) decline(E, "unknown type", t->path.s[t->path.n - 1], c ? c->name : 0);
		r->d = k->d;
		r->k = k->d->kind == D_CONTRACT ? R_CONTRACT : k->d->kind == D_STRUCT ? R_STRUCT : k->d->kind == D_ENUM ? R_ENUM : R_UDVT;
		if (r->k == R_UDVT) r->a = resolve_type(E, k->d->file, k->d->contract, k->d->type);
	}
	}
	t->rt = r;
	t->rtGen = E->generation;
	leave(E);
	return r;
}
static RT *param_type(Engine *E, const Decl *d, u32 i) { return resolve_type(E, d->file, d->contract, d->ps[i].t); }

/* The name solc calls canonical: `Contract.Type`, or `Type` at file level. */
static void put_canonical(Engine *E, SB *s, const Decl *d) {
	if (d->contract) {
		sb_str(s, sym_str(E, d->contract->name));
		sb_c(s, '.');
	}
	sb_str(s, sym_str(E, d->name));
}
static void put_length(SB *s, const RT *r) {
	sb_c(s, '[');
	if (!r->dynamic) sb_u64(s, r->len);
	sb_c(s, ']');
}
static void put_mut(SB *s, u8 mut) {
	sb_str(s, mut == MUT_PURE ? LIT("pure") : mut == MUT_VIEW ? LIT("view") : mut == MUT_PAYABLE ? LIT("payable") : LIT("nonpayable"));
}
/* ABI `internalType`, solc's short spelling of a type. */
static void put_internal(Engine *E, SB *s, const RT *r) {
	enter(E);
	switch (r->k) {
	case R_ELEM:
		sb_str(s, sym_str(E, r->elem));
		if (r->payable) sb_lit(s, " payable");
		break;
	case R_CONTRACT: sb_lit(s, "contract "); put_canonical(E, s, r->d); break;
	case R_ENUM: sb_lit(s, "enum "); put_canonical(E, s, r->d); break;
	case R_STRUCT: sb_lit(s, "struct "); put_canonical(E, s, r->d); break;
	case R_UDVT: put_canonical(E, s, r->d); break;
	case R_ARRAY: put_internal(E, s, r->a); put_length(s, r); break;
	case R_MAP:
		sb_lit(s, "mapping(");
		put_internal(E, s, r->a);
		sb_lit(s, " => ");
		put_internal(E, s, r->b);
		sb_c(s, ')');
		break;
	case R_FUNC:
		sb_lit(s, "function (");
		for (u32 i = 0; i < r->t->nps; i++) {
			if (i) sb_c(s, ',');
			put_internal(E, s, resolve_type(E, r->f, r->c, r->t->ps[i].t));
		}
		sb_c(s, ')');
		if (r->t->mut != MUT_NONPAYABLE) {
			sb_c(s, ' ');
			put_mut(s, r->t->mut);
		}
		if (r->t->vis == VIS_EXTERNAL) sb_lit(s, " external");
		if (r->t->nrs) {
			sb_lit(s, " returns (");
			for (u32 i = 0; i < r->t->nrs; i++) {
				if (i) sb_c(s, ',');
				put_internal(E, s, resolve_type(E, r->f, r->c, r->t->rs[i].t));
			}
			sb_c(s, ')');
		}
	}
	leave(E);
}
/* Type spelling inside a function signature. `lib`: libraries keep the names of user types. */
static void put_sig_type(Engine *E, SB *s, const RT *r, bool lib) {
	enter(E);
	switch (r->k) {
	case R_ELEM: sb_str(s, sym_str(E, r->elem)); break;
	case R_CONTRACT:
		if (lib) put_canonical(E, s, r->d);
		else sb_lit(s, "address");
		break;
	case R_ENUM:
		if (lib) put_canonical(E, s, r->d);
		else sb_lit(s, "uint8");
		break;
	case R_UDVT: put_sig_type(E, s, r->a, lib); break;
	case R_STRUCT:
		if (lib) put_canonical(E, s, r->d);
		else {
			sb_c(s, '(');
			for (u32 i = 0; i < r->d->nps; i++) {
				if (i) sb_c(s, ',');
				put_sig_type(E, s, param_type(E, r->d, i), lib);
			}
			sb_c(s, ')');
		}
		break;
	case R_ARRAY: put_sig_type(E, s, r->a, lib); put_length(s, r); break;
	case R_MAP:
		sb_lit(s, "mapping(");
		put_sig_type(E, s, r->a, true);
		sb_lit(s, " => ");
		put_sig_type(E, s, r->b, true);
		sb_c(s, ')');
		break;
	case R_FUNC: sb_lit(s, "function"); break;
	}
	leave(E);
}

/* Walks to the value a public state variable's getter returns, reporting each key on the way. */
typedef struct Getter {
	RT *keys[32];
	Sym keyNames[32];
	u32 nkeys;
	RT *value;
	Sym valueName;
} Getter;
static void getter_of(Engine *E, const Decl *v, Getter *g) {
	RT *r = resolve_type(E, v->file, v->contract, v->type);
	g->nkeys = 0;
	g->valueName = 0;
	for (;; g->nkeys++) {
		if (g->nkeys == COUNT(g->keys)) decline(E, "too many getter keys for", v->name, 0);
		if (r->k == R_MAP) {
			g->keys[g->nkeys] = r->a;
			g->keyNames[g->nkeys] = r->t->keyName;
			g->valueName = r->t->valName;
			r = r->b;
		} else if (r->k == R_ARRAY) {
			RT *u = arena_zalloc(&E->gen, sizeof(RT));
			u->k = R_ELEM;
			u->elem = intern(E, LIT("uint256"));
			g->keys[g->nkeys] = u;
			g->keyNames[g->nkeys] = 0;
			g->valueName = 0;
			r = r->a;
		} else
			break;
	}
	g->value = r;
}

static bool in_library(const Decl *d) { return d->contract && d->contract->sub == C_LIBRARY; }
static bool storage_param(const RT *r, const Param *q) { return q->loc == LOC_STORAGE || r->k == R_MAP; }
/* External signature: what solc hashes, and the key of `userdoc.methods`. */
static Sym external_sig(Engine *E, Decl *d) {
	if (d->esigGen == E->generation) return d->esig;
	SB s = {&E->tmp, 0, 0, 0};
	sb_str(&s, sym_str(E, d->name));
	sb_c(&s, '(');
	if (d->kind == D_VAR) {
		Getter g;
		getter_of(E, d, &g);
		for (u32 i = 0; i < g.nkeys; i++) {
			if (i) sb_c(&s, ',');
			put_sig_type(E, &s, g.keys[i], false);
		}
	} else {
		const bool lib = d->kind == D_FUNC && in_library(d);
		for (u32 i = 0; i < d->nps; i++) {
			RT *r = param_type(E, d, i);
			if (i) sb_c(&s, ',');
			put_sig_type(E, &s, r, lib);
			if (lib && storage_param(r, &d->ps[i])) sb_lit(&s, " storage");
		}
	}
	sb_c(&s, ')');
	d->esig = intern(E, sb_done(&s));
	d->esigGen = E->generation;
	return d->esig;
}
/* Identity of an internal function among its overloads. */
static Sym internal_sig(Engine *E, Decl *d) {
	if (d->isigGen == E->generation) return d->isig;
	SB s = {&E->tmp, 0, 0, 0};
	sb_str(&s, sym_str(E, d->name));
	sb_c(&s, '(');
	for (u32 i = 0; i < d->nps; i++) {
		if (i) sb_c(&s, ',');
		put_internal(E, &s, param_type(E, d, i));
	}
	sb_c(&s, ')');
	d->isig = intern(E, sb_done(&s));
	d->isigGen = E->generation;
	return d->isig;
}
static bool is_exposed(const Decl *d) {
	return (d->kind == D_FUNC && d->sub == F_PLAIN && (d->vis == VIS_PUBLIC || d->vis == VIS_EXTERNAL)) ||
	       (d->kind == D_VAR && d->vis == VIS_PUBLIC);
}
#endif
