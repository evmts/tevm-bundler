/* Lexer and declaration parser. */
#ifndef PARSE_H
#define PARSE_H
#include "ast.h"

static bool is_id0(u8 c) { return (u8)((c | 32) - 'a') < 26 || c == '_' || c == '$'; }
static bool is_digit(u8 c) { return (u8)(c - '0') < 10; }
static bool is_id(u8 c) { return is_id0(c) || is_digit(c); }
static bool is_space(u8 c) { return c == ' ' || c == '\t' || c == '\n' || c == '\r'; }

static NORETURN void syntax_error(Engine *E, File *f, u32 pos, const char *why) {
	u32 line = 1, col = 1;
	for (u32 i = 0; i < pos && i < f->len; i++) {
		if (f->text[i] == '\n') {
			line++;
			col = 1;
		} else
			col++;
	}
	SB s = {&E->tmp, 0, 0, 0};
	sb_str(&s, cstr(why));
	sb_lit(&s, " at ");
	sb_str(&s, sym_str(E, f->id));
	sb_c(&s, ':');
	sb_u64(&s, line);
	sb_c(&s, ':');
	sb_u64(&s, col);
	size_t n = 0;
	msg_put(E, &n, sb_done(&s));
	fail(E, FAIL_SYNTAX);
}

static void lex(Engine *E, File *f) {
	const u8 *t = f->text;
	const u32 n = f->len;
	u32 cap = n / 5 + 16, nt = 0, dcap = 32, nd = 0, i = 0, doc = 0;
	Tok *toks = arena_alloc(&f->a, sizeof(Tok) * cap);
	Doc *docs = arena_alloc(&f->a, sizeof(Doc) * dcap);
	u32 scap = 64, ns = 0;
	u32 *stack = arena_alloc(&f->a, sizeof(u32) * scap);
	if (n >= 3 && t[0] == 0xEF && t[1] == 0xBB && t[2] == 0xBF) i = 3; /* byte order mark */
	for (;;) {
		while (i < n && is_space(t[i])) i++;
		if (nt + 1 >= cap) {
			Tok *g = arena_alloc(&f->a, sizeof(Tok) * cap * 2);
			memcpy(g, toks, sizeof(Tok) * nt);
			toks = g;
			cap *= 2;
		}
		if (i >= n) break;
		const u32 s = i;
		const u8 c = t[i];
		if (c == '/' && i + 1 < n && (t[i + 1] == '/' || t[i + 1] == '*')) {
			Doc d = {0, 0, false};
			if (t[i + 1] == '/') {
				const bool is_doc = i + 2 < n && t[i + 2] == '/' && !(i + 3 < n && t[i + 3] == '/');
				while (i < n && t[i] != '\n' && t[i] != '\r') i++;
				if (!is_doc) continue;
				/* Directly following `///` lines belong to the same comment. */
				for (;;) {
					u32 j = i;
					if (j < n && t[j] == '\r') j++;
					if (j < n && t[j] == '\n' && (j == i || t[j - 1] == '\r')) j++;
					while (j < n && (t[j] == ' ' || t[j] == '\t')) j++;
					if (!(j + 2 < n && t[j] == '/' && t[j + 1] == '/' && t[j + 2] == '/') || (j + 3 < n && t[j + 3] == '/')) break;
					i = j;
					while (i < n && t[i] != '\n' && t[i] != '\r') i++;
				}
				d = (Doc){s, i, false};
			} else {
				const bool is_doc = i + 3 < n && t[i + 2] == '*' && t[i + 3] != '/' && t[i + 3] != '*';
				i += 2;
				while (i + 1 < n && !(t[i] == '*' && t[i + 1] == '/')) i++;
				if (i + 1 >= n) syntax_error(E, f, s, "unterminated comment");
				i += 2;
				if (!is_doc) continue;
				d = (Doc){s + 3, i - 2, true};
			}
			if (nd == dcap) {
				Doc *g = arena_alloc(&f->a, sizeof(Doc) * dcap * 2);
				memcpy(g, docs, sizeof(Doc) * nd);
				docs = g;
				dcap *= 2;
			}
			docs[nd++] = d;
			doc = nd;
			continue;
		}
		Tok *k = &toks[nt++];
		*k = (Tok){s, 0, 0, doc, 0, T_P};
		doc = 0;
		if (is_id0(c)) {
			while (i < n && is_id(t[i])) i++;
			k->k = T_ID;
			k->v = intern(E, (Str){t + s, i - s});
		} else if (is_digit(c) || (c == '.' && i + 1 < n && is_digit(t[i + 1]))) {
			k->k = T_NUM;
			while (i < n && (is_id(t[i]) || (t[i] == '.' && i + 1 < n && is_digit(t[i + 1])) ||
			                 ((t[i] == '-' || t[i] == '+') && (t[i - 1] | 32) == 'e' && !(t[s] == '0' && (t[s + 1] | 32) == 'x'))))
				i++;
		} else if (c == '"' || c == '\'') {
			k->k = T_STR;
			for (i++; i < n && t[i] != c; i++) {
				if (t[i] == '\n' || t[i] == '\r') syntax_error(E, f, s, "unterminated string");
				if (t[i] == '\\') {
					i++;
					if (i + 1 < n && t[i] == '\r' && t[i + 1] == '\n') i++;
				}
			}
			if (i >= n) syntax_error(E, f, s, "unterminated string");
			i++;
		} else {
			i++;
			k->op = c;
			const u8 d = i < n ? t[i] : 0;
			if ((d == '=' && c != ';' && c != ',' && c != '(' && c != ')' && c != '[' && c != ']' && c != '{' && c != '}' && c != ':' &&
			     c != '.' && c != '?' && c != '~') ||
			    (c == d && (c == '*' || c == '<' || c == '>' || c == '&' || c == '|' || c == '+' || c == '-')) || (c == '=' && d == '>') ||
			    (c == '-' && d == '>')) {
				k->op = OP2(c, d);
				i++;
			}
			if (c >= 0x80 || c == '\\' || c == '`' || c == '#' || c == '@') syntax_error(E, f, s, "unexpected character");
			if (c == '(' || c == '[' || c == '{') {
				if (ns == scap) {
					u32 *g = arena_alloc(&f->a, sizeof(u32) * scap * 2);
					memcpy(g, stack, sizeof(u32) * ns);
					stack = g;
					scap *= 2;
				}
				stack[ns++] = nt - 1;
			} else if (c == ')' || c == ']' || c == '}') {
				const u8 want = c == ')' ? '(' : c == ']' ? '[' : '{';
				if (!ns || toks[stack[ns - 1]].op != want) syntax_error(E, f, s, "unbalanced bracket");
				k->v = stack[--ns];
				toks[k->v].v = nt - 1;
			}
		}
		k->end = i;
	}
	if (ns) syntax_error(E, f, toks[stack[ns - 1]].pos, "unclosed bracket");
	toks[nt] = (Tok){n, n, 0, doc, 0, T_EOF};
	f->toks = toks;
	f->ntoks = nt;
	f->docs = docs;
	f->ndocs = nd;
}

/* ---- parser ---- */
typedef struct P {
	Engine *E;
	File *f;
	Tok *t;
	u32 i;
	Decl *c; /* enclosing contract */
} P;

static NORETURN void perr(P *p, const char *why) { syntax_error(p->E, p->f, p->t[p->i].pos, why); }
static bool is_op(const Tok *t, u16 op) { return t->k == T_P && t->op == op; }
static bool is_kw(const Tok *t, Sym kw) { return t->k == T_ID && t->v == kw; }
static bool eat_op(P *p, u16 op) { return is_op(&p->t[p->i], op) ? p->i++, true : false; }
static bool eat_kw(P *p, Sym kw) { return is_kw(&p->t[p->i], kw) ? p->i++, true : false; }
static void need_op(P *p, u16 op) {
	if (!eat_op(p, op)) perr(p, op == ';' ? "expected ;" : op == '(' ? "expected (" : op == '{' ? "expected {" : "unexpected token");
}
static Sym need_id(P *p) {
	if (p->t[p->i].k != T_ID) perr(p, "expected identifier");
	return p->t[p->i++].v;
}
static Sym opt_id(P *p) { return p->t[p->i].k == T_ID ? p->t[p->i++].v : 0; }
static void enter(Engine *E) {
	if (++E->depth > 200) decline(E, "nesting is too deep", 0, 0);
}
static void leave(Engine *E) { E->depth--; }

static Path parse_path(P *p) {
	u32 n = 1;
	for (u32 j = p->i + 1; is_op(&p->t[j], '.') && p->t[j + 1].k == T_ID; j += 2) n++;
	Path r = {arena_alloc(&p->f->a, sizeof(Sym) * n), n};
	for (u32 k = 0; k < n; k++) {
		r.s[k] = need_id(p);
		if (k + 1 < n) p->i++;
	}
	return r;
}
/* Skips to the next `op` at bracket depth 0 and returns its index without consuming it. */
static u32 skip_until(P *p, u16 a, u16 b) {
	for (u32 j = p->i;; j++) {
		const Tok *t = &p->t[j];
		if (t->k == T_EOF) perr(p, "unexpected end of file");
		if (t->k != T_P) continue;
		if (t->op == a || t->op == b) return j;
		if (t->op == '(' || t->op == '[' || t->op == '{') j = t->v;
		else if (t->op == ')' || t->op == ']' || t->op == '}') perr(p, "unexpected closing bracket");
	}
}

static Param *parse_params(P *p, u32 *count);
static u8 mut_of(Sym s) {
	return s == KW_pure ? MUT_PURE : s == KW_view || s == KW_constant ? MUT_VIEW : s == KW_payable ? MUT_PAYABLE : MUT_NONPAYABLE;
}
static u8 vis_of(Sym s) {
	return s == KW_public ? VIS_PUBLIC : s == KW_external ? VIS_EXTERNAL : s == KW_internal ? VIS_INTERNAL : s == KW_private ? VIS_PRIVATE : VIS_NONE;
}

static Type *parse_type(P *p) {
	Engine *E = p->E;
	enter(E);
	Type *t = arena_zalloc(&p->f->a, sizeof(Type));
	const Tok *k = &p->t[p->i];
	if (k->k != T_ID) perr(p, "expected type");
	if (k->v == KW_mapping) {
		p->i++;
		need_op(p, '(');
		t->k = TY_MAP;
		t->key = parse_type(p);
		t->keyName = opt_id(p);
		need_op(p, OP2('=', '>'));
		t->val = parse_type(p);
		t->valName = opt_id(p);
		need_op(p, ')');
	} else if (k->v == KW_function) {
		p->i++;
		t->k = TY_FUNC;
		need_op(p, '(');
		t->ps = parse_params(p, &t->nps);
		for (;; p->i++) {
			const Sym s = p->t[p->i].k == T_ID ? p->t[p->i].v : 0;
			if (vis_of(s)) {
				/* A visibility after `internal`/`external` already belongs to the variable. */
				if (t->vis) break;
				t->vis = vis_of(s);
				if (t->vis != VIS_INTERNAL && t->vis != VIS_EXTERNAL) {
					t->vis = VIS_INTERNAL;
					break;
				}
			} else if (s && mut_of(s) != MUT_NONPAYABLE && s != KW_constant)
				t->mut = mut_of(s);
			else
				break;
		}
		if (!t->vis) t->vis = VIS_INTERNAL;
		if (eat_kw(p, KW_returns)) {
			need_op(p, '(');
			t->rs = parse_params(p, &t->nrs);
		}
	} else if (E->syms[k->v].elem) {
		p->i++;
		t->k = TY_ELEM;
		t->elem = E->syms[k->v].elem;
		if (k->v == KW_address && eat_kw(p, KW_payable)) t->payable = 1;
	} else {
		t->k = TY_PATH;
		t->path = parse_path(p);
	}
	while (is_op(&p->t[p->i], '[')) {
		Type *arr = arena_zalloc(&p->f->a, sizeof(Type));
		arr->k = TY_ARRAY;
		arr->val = t;
		arr->lenA = p->i + 1;
		arr->lenB = p->t[p->i].v;
		p->i = arr->lenB + 1;
		t = arr;
	}
	leave(E);
	return t;
}

/* Parses up to and including the closing parenthesis. */
static Param *parse_params(P *p, u32 *count) {
	u32 cap = 1;
	const u32 close = p->t[p->i - 1].v;
	for (u32 j = p->i; j < close; j++) {
		const Tok *t = &p->t[j];
		if (is_op(t, '(') || is_op(t, '[') || is_op(t, '{')) j = t->v;
		else if (is_op(t, ',')) cap++;
	}
	Param *ps = arena_zalloc(&p->f->a, sizeof(Param) * cap);
	u32 n = 0;
	while (p->i < close) {
		if (n == cap) perr(p, "unexpected token in parameter list");
		Param *q = &ps[n++];
		q->t = parse_type(p);
		for (;; p->i++) {
			const Tok *t = &p->t[p->i];
			if (is_kw(t, KW_memory)) q->loc = LOC_MEMORY;
			else if (is_kw(t, KW_storage)) q->loc = LOC_STORAGE;
			else if (is_kw(t, KW_calldata)) q->loc = LOC_CALLDATA;
			else if (is_kw(t, KW_indexed)) q->indexed = 1;
			else break;
		}
		q->name = opt_id(p);
		if (p->i < close) need_op(p, ',');
	}
	p->i = close + 1;
	*count = n;
	return ps;
}

static Decl *new_decl(P *p, u8 kind) {
	Decl *d = arena_zalloc(&p->f->a, sizeof(Decl));
	d->kind = kind;
	d->file = p->f;
	d->contract = p->c;
	d->pos = p->t[p->i].pos;
	d->doc = p->t[p->i].doc;
	return d;
}

static Decl *parse_function(P *p) {
	Decl *d = new_decl(p, D_FUNC);
	const Sym kw = need_id(p);
	if (kw == KW_modifier) d->kind = D_MODIFIER;
	else if (kw == KW_constructor) d->sub = F_CTOR;
	else if (kw == KW_fallback) d->sub = F_FALLBACK;
	else if (kw == KW_receive) d->sub = F_RECEIVE;
	if (kw == KW_function || kw == KW_modifier) {
		d->name = opt_id(p);
		if (!d->name) d->sub = F_FALLBACK; /* unnamed function, before 0.6 */
		else if (kw == KW_function && p->c && d->name == p->c->name) d->sub = F_CTOR; /* before 0.5 */
	}
	if (eat_op(p, '(')) d->ps = parse_params(p, &d->nps);
	else if (d->kind != D_MODIFIER) perr(p, "expected (");
	d->attrA = p->i;
	for (;;) {
		const Tok *t = &p->t[p->i];
		if (is_op(t, ';') || is_op(t, '{')) break;
		if (t->k != T_ID) perr(p, "unexpected token in function header");
		if (vis_of(t->v)) {
			d->vis = vis_of(t->v);
			p->i++;
		} else if (mut_of(t->v) != MUT_NONPAYABLE) {
			d->mut = mut_of(t->v);
			p->i++;
		} else if (t->v == KW_returns) {
			d->attrB = p->i++;
			need_op(p, '(');
			d->rs = parse_params(p, &d->nrs);
		} else {
			(void)parse_path(p); /* virtual, override, or a modifier; scanned later through attrA..attrB */
			if (is_op(&p->t[p->i], '(')) p->i = p->t[p->i].v + 1;
		}
	}
	if (!d->attrB) d->attrB = p->i;
	if (d->kind == D_FUNC && !d->vis) d->vis = p->c && d->sub != F_CTOR ? VIS_PUBLIC : VIS_INTERNAL;
	if (is_op(&p->t[p->i], '{')) {
		d->bodyA = p->i + 1;
		d->bodyB = p->t[p->i].v;
		p->i = d->bodyB + 1;
	} else
		p->i++;
	return d;
}

static Decl *parse_event_or_error(P *p, u8 kind) {
	Decl *d = new_decl(p, kind);
	p->i++;
	d->name = need_id(p);
	need_op(p, '(');
	d->ps = parse_params(p, &d->nps);
	if (eat_kw(p, KW_anonymous)) d->anonymous = true;
	need_op(p, ';');
	return d;
}
static Decl *parse_struct(P *p) {
	Decl *d = new_decl(p, D_STRUCT);
	p->i++;
	d->name = need_id(p);
	need_op(p, '{');
	const u32 close = p->t[p->i - 1].v;
	u32 cap = 0;
	for (u32 j = p->i; j < close; j++) cap += is_op(&p->t[j], ';');
	d->ps = arena_zalloc(&p->f->a, sizeof(Param) * (cap + 1));
	while (p->i < close) {
		Param *q = &d->ps[d->nps++];
		q->t = parse_type(p);
		q->name = need_id(p);
		need_op(p, ';');
	}
	p->i = close + 1;
	return d;
}
static Decl *parse_enum(P *p) {
	Decl *d = new_decl(p, D_ENUM);
	p->i++;
	d->name = need_id(p);
	need_op(p, '{');
	const u32 close = p->t[p->i - 1].v;
	for (; p->i < close; p->i++) d->nps += p->t[p->i].k == T_ID;
	p->i = close + 1;
	return d;
}
static Decl *parse_udvt(P *p) {
	Decl *d = new_decl(p, D_UDVT);
	p->i++;
	d->name = need_id(p);
	if (!eat_kw(p, KW_is)) perr(p, "expected is");
	d->type = parse_type(p);
	need_op(p, ';');
	return d;
}
static Decl *parse_var(P *p) {
	Decl *d = new_decl(p, D_VAR);
	d->type = parse_type(p);
	for (;;) {
		const Tok *t = &p->t[p->i];
		if (t->k != T_ID) perr(p, "expected variable name");
		const bool last = p->t[p->i + 1].k == T_P && !is_op(&p->t[p->i + 1], '(');
		if (vis_of(t->v)) d->vis = vis_of(t->v);
		else if (t->v == KW_constant) d->constant = true;
		else if (t->v == KW_override) {
			if (is_op(&p->t[p->i + 1], '(')) p->i = p->t[p->i + 1].v;
		} else if (t->v == KW_immutable || (t->v == KW_transient && !last)) {
		} else {
			d->name = t->v;
			p->i++;
			break;
		}
		p->i++;
	}
	if (!d->vis) d->vis = VIS_INTERNAL;
	if (eat_op(p, '=')) {
		d->bodyA = p->i;
		d->bodyB = p->i = skip_until(p, ';', ';');
	}
	need_op(p, ';');
	return d;
}
static void parse_using(P *p, Using ***tail) {
	Using *u = arena_zalloc(&p->f->a, sizeof(Using));
	u->file = p->f;
	u->contract = p->c;
	p->i++;
	if (is_op(&p->t[p->i], '{')) {
		const u32 close = p->t[p->i++].v;
		u32 cap = 1;
		for (u32 j = p->i; j < close; j++) cap += is_op(&p->t[j], ',');
		u->braces = true;
		u->items = arena_zalloc(&p->f->a, sizeof(UsingItem) * cap);
		while (p->i < close) {
			UsingItem *it = &u->items[u->n++];
			it->path = parse_path(p);
			if (eat_kw(p, KW_as)) it->op = p->t[p->i++].op;
			if (p->i < close) need_op(p, ',');
		}
		p->i = close + 1;
	} else {
		u->items = arena_zalloc(&p->f->a, sizeof(UsingItem));
		u->n = 1;
		u->items[0].path = parse_path(p);
	}
	if (!eat_kw(p, KW_for)) perr(p, "expected for");
	if (!eat_op(p, '*')) u->target = parse_type(p);
	if (eat_kw(p, KW_global)) u->global = true;
	need_op(p, ';');
	**tail = u;
	*tail = &u->next;
}

typedef struct DeclList {
	Decl **v;
	u32 n, cap;
} DeclList;
static void dl_push(Arena *a, DeclList *l, Decl *d) {
	if (l->n == l->cap) {
		const u32 cap = l->cap ? l->cap * 2 : 8;
		Decl **v = arena_alloc(a, sizeof(Decl *) * cap);
		if (l->n) memcpy(v, l->v, sizeof(Decl *) * l->n);
		l->v = v;
		l->cap = cap;
	}
	l->v[l->n++] = d;
}

/* Declarations that may appear both at file level and in a contract. NULL when none starts here. */
static Decl *parse_shared(P *p) {
	const Tok *t = &p->t[p->i];
	if (t->k != T_ID) return NULL;
	const bool id2 = t[1].k == T_ID;
	switch (t->v) {
	case KW_struct: return parse_struct(p);
	case KW_enum: return parse_enum(p);
	case KW_event: return id2 && is_op(&t[2], '(') ? parse_event_or_error(p, D_EVENT) : NULL;
	case KW_error: return id2 && is_op(&t[2], '(') ? parse_event_or_error(p, D_ERROR) : NULL;
	case KW_type: return id2 && is_kw(&t[2], KW_is) ? parse_udvt(p) : NULL;
	case KW_function: return parse_function(p);
	default: return NULL;
	}
}

static Decl *parse_contract(P *p) {
	Decl *d = new_decl(p, D_CONTRACT);
	if (eat_kw(p, KW_abstract)) d->abstract = true;
	const Sym kw = need_id(p);
	d->sub = kw == KW_interface ? C_INTERFACE : kw == KW_library ? C_LIBRARY : C_CONTRACT;
	d->name = need_id(p);
	for (;;) {
		if (eat_kw(p, KW_is)) {
			u32 cap = 1;
			for (u32 j = p->i; !is_op(&p->t[j], '{') && p->t[j].k != T_EOF; j++) {
				if (is_op(&p->t[j], '(')) j = p->t[j].v;
				else cap += is_op(&p->t[j], ',');
			}
			d->bases = arena_zalloc(&p->f->a, sizeof(Base) * cap);
			do {
				Base *b = &d->bases[d->nbases++];
				b->path = parse_path(p);
				if (is_op(&p->t[p->i], '(')) {
					b->argA = p->i + 1;
					b->argB = p->t[p->i].v;
					p->i = b->argB + 1;
				}
			} while (eat_op(p, ','));
		} else if (is_kw(&p->t[p->i], KW_layout) && is_kw(&p->t[p->i + 1], KW_at)) {
			p->i += 2;
			while (!is_op(&p->t[p->i], '{') && !is_kw(&p->t[p->i], KW_is) && p->t[p->i].k != T_EOF)
				p->i = is_op(&p->t[p->i], '(') ? p->t[p->i].v + 1 : p->i + 1;
		} else
			break;
	}
	need_op(p, '{');
	const u32 close = p->t[p->i - 1].v;
	p->c = d;
	DeclList m = {0};
	Using **utail = &d->usings;
	while (p->i < close) {
		const Tok *t = &p->t[p->i];
		if (is_kw(t, KW_using)) {
			parse_using(p, &utail);
			continue;
		}
		Decl *x = parse_shared(p);
		if (!x) {
			const bool call = is_op(&t[1], '(');
			if ((is_kw(t, KW_constructor) || is_kw(t, KW_fallback) || is_kw(t, KW_receive)) && call) x = parse_function(p);
			else if (is_kw(t, KW_modifier)) x = parse_function(p);
			else x = parse_var(p);
		}
		dl_push(&p->f->a, &m, x);
	}
	p->i = close + 1;
	p->c = NULL;
	d->members = m.v;
	d->nmembers = m.n;
	d->mmask = 7;
	while (d->mmask < m.n * 2) d->mmask = d->mmask * 2 + 1;
	d->mtab = arena_zalloc(&p->f->a, sizeof(u32) * ((size_t)d->mmask + 1));
	for (u32 k = m.n; k--;) { /* backwards, so a chain lists members in source order */
		if (!m.v[k]->name) continue;
		for (u32 h = m.v[k]->name & d->mmask;; h = (h + 1) & d->mmask) {
			if (d->mtab[h] && m.v[d->mtab[h] - 1]->name != m.v[k]->name) continue;
			m.v[k]->nextSame = d->mtab[h];
			d->mtab[h] = k + 1;
			break;
		}
	}
	return d;
}
static Decl *member_first(const Decl *c, Sym name) {
	for (u32 h = name & c->mmask; c->mtab[h]; h = (h + 1) & c->mmask)
		if (c->members[c->mtab[h] - 1]->name == name) return c->members[c->mtab[h] - 1];
	return NULL;
}
static Decl *member_next(const Decl *c, const Decl *d) { return d->nextSame ? c->members[d->nextSame - 1] : NULL; }

/* Decodes an import path literal. Escapes are rare in paths, so only the simple ones are supported. */
static Str import_literal(P *p) {
	const Tok *t = &p->t[p->i];
	if (t->k != T_STR) perr(p, "expected import path");
	p->i++;
	SB s = {&p->f->a, 0, 0, 0};
	for (u32 j = t->pos + 1; j + 1 < t->end; j++) {
		u8 c = p->f->text[j];
		if (c == '\\') {
			c = p->f->text[++j];
			if (c != '\\' && c != '"' && c != '\'') decline(p->E, "escape sequence in an import path", 0, 0);
		}
		sb_c(&s, c);
	}
	return sb_done(&s);
}
static void parse_import(P *p, Import *m) {
	p->i++;
	if (p->t[p->i].k == T_STR) {
		m->spec = import_literal(p);
		if (eat_kw(p, KW_as)) m->module = need_id(p);
	} else if (eat_op(p, '*')) {
		if (!eat_kw(p, KW_as)) perr(p, "expected as");
		m->module = need_id(p);
		if (!eat_kw(p, KW_from)) perr(p, "expected from");
		m->spec = import_literal(p);
	} else {
		need_op(p, '{');
		const u32 close = p->t[p->i - 1].v;
		u32 cap = 1;
		for (u32 j = p->i; j < close; j++) cap += is_op(&p->t[j], ',');
		m->named = true;
		m->names = arena_zalloc(&p->f->a, sizeof(ImportName) * cap);
		while (p->i < close) {
			ImportName *n = &m->names[m->nnames++];
			n->name = n->alias = need_id(p);
			if (eat_kw(p, KW_as)) n->alias = need_id(p);
			if (p->i < close) need_op(p, ',');
		}
		p->i = close + 1;
		if (!eat_kw(p, KW_from)) perr(p, "expected from");
		m->spec = import_literal(p);
	}
	need_op(p, ';');
}

static void parse_file(Engine *E, File *f) {
	lex(E, f);
	P ps = {E, f, f->toks, 0, NULL}, *p = &ps;
	DeclList top = {0};
	Using **utail = &f->usings;
	u32 cap = 0;
	for (u32 j = 0; j < f->ntoks; j++) cap += is_kw(&f->toks[j], KW_import);
	f->imports = arena_zalloc(&f->a, sizeof(Import) * (cap + 1));
	while (p->t[p->i].k != T_EOF) {
		const Tok *t = &p->t[p->i];
		if (is_kw(t, KW_pragma)) p->i = skip_until(p, ';', ';') + 1;
		else if (is_kw(t, KW_import)) parse_import(p, &f->imports[f->nimports++]);
		else if (is_kw(t, KW_using)) parse_using(p, &utail);
		else if (is_kw(t, KW_contract) || is_kw(t, KW_interface) || is_kw(t, KW_library) || is_kw(t, KW_abstract))
			dl_push(&f->a, &top, parse_contract(p));
		else if (!eat_op(p, ';')) {
			Decl *d = parse_shared(p);
			dl_push(&f->a, &top, d ? d : parse_var(p));
		}
	}
	f->decls = top.v;
	f->ndecls = top.n;
	f->ok = true;
}
#endif
