/* ABI, userdoc, human-readable signatures and the generated module, in the exact form @tevm/runtime writes them. */
#ifndef EMIT_H
#define EMIT_H
#include "uses.h"

/* ---- JSON tree ---- */
typedef struct J {
	u8 k;
	bool b;
	Str key, s;
	struct J *first, *last, *next;
} J;
enum { J_STR, J_RAW, J_BOOL, J_ARR, J_OBJ };
static J *jnew(Engine *E, u8 k) {
	J *j = arena_zalloc(&E->tmp, sizeof(J));
	j->k = k;
	return j;
}
static J *jstr(Engine *E, Str s) {
	J *j = jnew(E, J_STR);
	j->s = s;
	return j;
}
static J *jbool(Engine *E, bool b) {
	J *j = jnew(E, J_BOOL);
	j->b = b;
	return j;
}
static J *jadd(J *parent, J *child) {
	if (parent->last) parent->last->next = child;
	else parent->first = child;
	parent->last = child;
	return child;
}
static J *jset(J *obj, Str key, J *child) {
	child->key = key;
	return jadd(obj, child);
}
static void put_json_str(SB *s, Str v) {
	sb_c(s, '"');
	u32 from = 0;
	for (u32 i = 0; i < v.n; i++) {
		const u8 c = v.p[i];
		if (c >= 0x20 && c != '"' && c != '\\') continue;
		sb_put(s, v.p + from, i - from);
		from = i + 1;
		static const char hex[] = "0123456789abcdef";
		const u8 e = c == '\n' ? 'n' : c == '\r' ? 'r' : c == '\t' ? 't' : c == '\b' ? 'b' : c == '\f' ? 'f' : c >= 0x20 ? c : 0;
		sb_c(s, '\\');
		if (e) sb_c(s, e);
		else {
			sb_lit(s, "u00");
			sb_c(s, (u8)hex[c >> 4]);
			sb_c(s, (u8)hex[c & 15]);
		}
	}
	sb_put(s, v.p + from, v.n - from);
	sb_c(s, '"');
}
static void put_indent(SB *s, u32 depth) {
	sb_c(s, '\n');
	for (; depth; depth--) sb_lit(s, "  ");
}
/* JSON.stringify(value, null, 2), or JSON.stringify(value) when `pretty` is false. With `literal`, a "__proto__"
 * key becomes a computed key so that the result is safe as an object literal. */
static void put_json(SB *s, const J *j, bool pretty, bool literal, u32 depth) {
	if (j->k == J_STR) put_json_str(s, j->s);
	else if (j->k == J_RAW) sb_str(s, j->s);
	else if (j->k == J_BOOL) sb_str(s, j->b ? LIT("true") : LIT("false"));
	else {
		const bool obj = j->k == J_OBJ;
		sb_c(s, obj ? '{' : '[');
		for (const J *c = j->first; c; c = c->next) {
			if (pretty) put_indent(s, depth + 1);
			if (obj) {
				if (literal && str_eq(c->key, LIT("__proto__"))) sb_lit(s, "['__proto__']");
				else put_json_str(s, c->key);
				sb_c(s, ':');
				if (pretty) sb_c(s, ' ');
			}
			put_json(s, c, pretty, literal, depth + 1);
			if (c->next) sb_c(s, ',');
		}
		if (pretty && j->first) put_indent(s, depth);
		sb_c(s, obj ? '}' : ']');
	}
}

/* ---- NatSpec ---- */
struct DocInfo {
	bool any;    /* has at least one tag */
	bool notice; /* has a @notice tag */
	Str text;    /* concatenated @notice text */
	Path inherit;
};
/* Text of a doc comment with the comment decoration removed, as solc's scanner stores it. */
static Str doc_text(Engine *E, const File *f, u32 doc) {
	if (!doc) return (Str){NULL, 0};
	const Doc *d = &f->docs[doc - 1];
	const u8 *t = f->text;
	SB s = {&E->tmp, 0, 0, 0};
	u32 i = d->a;
	const u32 e = d->b;
	if (!d->block) {
		bool first = true;
		while (i < e) {
			i += 3; /* the three slashes */
			u32 b = i;
			while (b < e && t[b] != '\n' && t[b] != '\r') b++;
			if (b > i) { /* empty lines vanish, but one at the start still counts as a line */
				if (!first) sb_c(&s, '\n');
				sb_put(&s, t + i, b - i);
			}
			first = false;
			i = b;
			while (i < e && is_space(t[i])) i++;
		}
		return sb_done(&s);
	}
	bool added = false;
	while (i < e && (t[i] == ' ' || t[i] == '\t')) i++;
	while (i < e) {
		if (t[i] == '\n' || t[i] == '\r') {
			while (i < e && is_space(t[i])) i++;
			if (i >= e) break;
			if (t[i] == '*' && (i + 1 == e || t[i + 1] == '*')) { /* a line that starts with two stars keeps them */
				sb_c(&s, '*');
				i++;
				added = true;
				continue;
			}
			if (t[i] == '*') {
				i++;
				if (t[i] == '\n' || t[i] == '\r') continue;
			}
			if (added) sb_c(&s, '\n');
			continue;
		}
		sb_c(&s, t[i++]);
		added = true;
	}
	return sb_done(&s);
}
static u32 find_byte(Str t, u32 i, u8 c) {
	while (i < t.n && t.p[i] != c) i++;
	return i;
}
static DocInfo *parse_doc(Engine *E, const Decl *d) {
	DocInfo *r = arena_zalloc(&E->gen, sizeof(DocInfo));
	const Str t = doc_text(E, d->file, d->doc);
	SB notice = {&E->gen, 0, 0, 0}, sink = {&E->tmp, 0, 0, 0};
	SB *cur = NULL;
	u32 i = 0;
	while (i < t.n) {
		const u32 at = find_byte(t, i, '@'), nl = find_byte(t, i, '\n');
		u32 from;
		bool fresh = false;
		if (at < nl) {
			u32 e = at;
			while (e < t.n && t.p[e] != ' ' && t.p[e] != '\t' && t.p[e] != '\n') e++;
			const Str tag = {t.p + at + 1, e - at - 1};
			from = e < t.n ? e + 1 : e;
			fresh = true;
			r->any = true;
			if (str_eq(tag, LIT("notice"))) {
				r->notice = true;
				cur = &notice;
			} else {
				cur = &sink;
				if (str_eq(tag, LIT("param"))) {
					while (from < t.n && (t.p[from] == ' ' || t.p[from] == '\t')) from++;
					while (from < t.n && is_id(t.p[from])) from++;
				} else if (str_eq(tag, LIT("inheritdoc"))) {
					u32 a = from, n = 1;
					while (a < t.n && is_space(t.p[a])) a++;
					u32 b = a;
					while (b < t.n && (is_id(t.p[b]) || t.p[b] == '.')) n += t.p[b++] == '.';
					r->inherit = (Path){arena_alloc(&E->gen, sizeof(Sym) * n), 0};
					for (u32 k = a; k < b;) {
						u32 q = k;
						while (q < b && t.p[q] != '.') q++;
						r->inherit.s[r->inherit.n++] = intern(E, (Str){t.p + k, q - k});
						k = q + 1;
					}
				}
			}
		} else if (cur)
			from = i;
		else if (i == 0) {
			r->any = r->notice = fresh = true;
			cur = &notice;
			from = i;
		} else { /* a line before the first tag */
			i = nl < t.n ? nl + 1 : nl;
			continue;
		}
		const u32 end = find_byte(t, from, '\n');
		if (fresh)
			while (from < end && (t.p[from] == ' ' || t.p[from] == '\t')) from++;
		else if (from < t.n && t.p[from] != ' ' && t.p[from] != '\t')
			sb_c(cur, ' ');
		sb_put(cur, t.p + from, end - from);
		i = end < t.n ? end + 1 : end;
	}
	r->text = sb_done(&notice);
	return r;
}

/* What `d` overrides, as solc sees it: the nearest definition along every path upwards. */
static Cand *nearest_defs(Engine *E, Decl *c, Sym sig, Sym name, Cand *into, u32 stamp) {
	if (c->passed == stamp) return into; /* many paths can lead to one contract */
	c->passed = stamp;
	enter(E);
	for (u32 i = 0; i < c->nbases; i++) {
		Decl *b = resolve_base(E, c, c->bases[i].path), *own = NULL;
		for (Decl *x = member_first(b, name); x && !own; x = member_next(b, x))
			if (((x->kind == D_FUNC && x->sub == F_PLAIN) || (x->kind == D_VAR && x->vis == VIS_PUBLIC)) && external_sig(E, x) == sig) own = x;
		into = own ? cand_add(E, into, own) : nearest_defs(E, b, sig, name, into, stamp);
	}
	leave(E);
	return into;
}
static Cand *overridden(Engine *E, Decl *d) { return nearest_defs(E, d->contract, external_sig(E, d), d->name, NULL, ++E->stamp); }
static Decl *base_in_contract(Engine *E, Decl *d, const Decl *want) {
	Cand *all = overridden(E, d); /* grows while it is walked */
	for (Cand *k = all; k; k = k->next) {
		if (k->d->contract == want) return k->d;
		for (const Cand *q = overridden(E, k->d); q; q = q->next) all = cand_add(E, all, q->d);
	}
	return NULL;
}
static DocInfo *doc_of(Engine *E, Decl *d) {
	if (d->docGen == E->generation) return d->docInfo;
	enter(E);
	DocInfo *r = parse_doc(E, d);
	const bool callable = d->contract && ((d->kind == D_FUNC && d->sub == F_PLAIN) || d->kind == D_VAR);
	if (callable && (r->inherit.n || !r->any)) {
		Decl *from = NULL;
		if (r->inherit.n) {
			Decl *want = one_of_kind(lookup_path(E, d->file, d->contract, r->inherit), D_CONTRACT);
			from = want ? base_in_contract(E, d, want) : NULL;
			if (!from) decline(E, "unresolved @inheritdoc on", d->name, d->contract->name);
		} else {
			const Cand *k = overridden(E, d);
			if (k && !k->next && k->d->kind == D_FUNC) from = k->d;
			bool same = from;
			if (same && d->kind == D_FUNC)
				for (u32 i = 0; i < d->nps; i++) same &= d->ps[i].name == from->ps[i].name;
			if (!same) from = NULL;
		}
		if (from) {
			const DocInfo *b = doc_of(E, from);
			if (b->any) r->any = true;
			if (!r->notice && b->notice) {
				r->notice = true;
				r->text = b->text;
			}
		}
	}
	leave(E);
	d->docInfo = r;
	d->docGen = E->generation;
	return r;
}

/* ---- ABI ---- */
typedef struct Item {
	u8 kind; /* rank of the ABI item type in alphabetical order */
	Str name;
	u32 selector;
	J *json;
	Str human;
	Decl *d;
} Item;
enum { I_CTOR, I_ERROR, I_EVENT, I_FALLBACK, I_FUNCTION, I_RECEIVE };
typedef struct Items {
	Item *v;
	u32 n, cap;
	bool anonymous;
} Items;

static void put_abi_type(Engine *E, SB *s, const RT *r, bool lib) {
	const RT *base = r;
	while (base->k == R_ARRAY) base = base->a;
	if (base->k == R_STRUCT) {
		if (r->k == R_ARRAY) {
			put_abi_type(E, s, r->a, lib);
			put_length(s, r);
		} else
			sb_lit(s, "tuple");
		return;
	}
	put_sig_type(E, s, r, lib);
}
/* One parameter as JSON and as the human-readable text viem and abitype use. */
static J *param_json(Engine *E, SB *h, const RT *r, Sym name, bool lib, int indexed) {
	enter(E);
	J *o = jnew(E, J_OBJ);
	const RT *base = r;
	while (base->k == R_ARRAY) base = base->a;
	SB ty = {&E->tmp, 0, 0, 0}, in = {&E->tmp, 0, 0, 0};
	put_abi_type(E, &ty, r, lib);
	put_internal(E, &in, r);
	if (base->k == R_STRUCT) {
		J *c = jset(o, LIT("components"), jnew(E, J_ARR));
		sb_c(h, '(');
		for (u32 i = 0; i < base->d->nps; i++) {
			if (i) sb_lit(h, ", ");
			jadd(c, param_json(E, h, param_type(E, base->d, i), base->d->ps[i].name, lib, -1));
		}
		sb_c(h, ')');
		sb_put(h, ty.p + 5, ty.n - 5); /* array suffix after "tuple" */
	} else
		sb_put(h, ty.p, ty.n);
	if (indexed >= 0) jset(o, LIT("indexed"), jbool(E, indexed));
	if (indexed > 0) sb_lit(h, " indexed");
	jset(o, LIT("internalType"), jstr(E, sb_done(&in)));
	jset(o, LIT("name"), jstr(E, name ? sym_str(E, name) : (Str){(const u8 *)"", 0}));
	jset(o, LIT("type"), jstr(E, sb_done(&ty)));
	if (name) {
		sb_c(h, ' ');
		sb_str(h, sym_str(E, name));
	}
	leave(E);
	return o;
}
static J *params_json(Engine *E, SB *h, const Decl *d, const Param *ps, u32 n, bool event) {
	J *a = jnew(E, J_ARR);
	const bool lib = d->kind == D_FUNC && in_library(d);
	for (u32 i = 0; i < n; i++) {
		const RT *r = resolve_type(E, d->file, d->contract, ps[i].t);
		if (i) sb_lit(h, ", ");
		jadd(a, param_json(E, h, r, ps[i].name, lib, event ? ps[i].indexed : -1));
	}
	return a;
}
/* A library function that changes state or takes storage references can only be reached by delegatecall, so solc
 * documents it but leaves it out of the ABI. */
static bool only_delegated(Engine *E, const Decl *d) {
	if (!in_library(d)) return false;
	if (d->mut != MUT_VIEW && d->mut != MUT_PURE) return true;
	for (u32 i = 0; i < d->nps + d->nrs; i++) {
		const Param *p = i < d->nps ? &d->ps[i] : &d->rs[i - d->nps];
		if (storage_param(resolve_type(E, d->file, d->contract, p->t), p)) return true;
	}
	return false;
}
static Item *push_item(Engine *E, Items *v, u8 kind, Decl *d) {
	if (v->n == v->cap) {
		const u32 cap = v->cap ? v->cap * 2 : 32;
		Item *g = arena_alloc(&E->tmp, sizeof(Item) * cap);
		if (v->n) memcpy(g, v->v, sizeof(Item) * v->n);
		v->v = g;
		v->cap = cap;
	}
	Item *it = &v->v[v->n++];
	*it = (Item){kind, d->name && kind != I_CTOR ? sym_str(E, d->name) : (Str){NULL, 0}, 0, jnew(E, J_OBJ), {NULL, 0}, d};
	return it;
}
static Str mut_str(Engine *E, u8 mut) {
	SB s = {&E->tmp, 0, 0, 0};
	put_mut(&s, mut);
	return sb_done(&s);
}
static void add_function(Engine *E, Items *v, Decl *d) {
	Item *it = push_item(E, v, I_FUNCTION, d);
	SB h = {&E->tmp, 0, 0, 0};
	sb_lit(&h, "function ");
	sb_str(&h, it->name);
	sb_c(&h, '(');
	J *in, *out;
	u8 mut = d->mut;
	SB o = {&E->tmp, 0, 0, 0};
	if (d->kind == D_VAR) {
		Getter g;
		getter_of(E, d, &g);
		in = jnew(E, J_ARR);
		out = jnew(E, J_ARR);
		for (u32 i = 0; i < g.nkeys; i++) {
			if (i) sb_lit(&h, ", ");
			jadd(in, param_json(E, &h, g.keys[i], g.keyNames[i], false, -1));
		}
		if (g.value->k == R_STRUCT) {
			for (u32 i = 0; i < g.value->d->nps; i++) {
				const RT *f = param_type(E, g.value->d, i);
				if (f->k == R_MAP || f->k == R_ARRAY) continue; /* getters omit mappings and arrays */
				if (out->first) sb_lit(&o, ", ");
				jadd(out, param_json(E, &o, f, g.value->d->ps[i].name, false, -1));
			}
		} else
			jadd(out, param_json(E, &o, g.value, g.valueName, false, -1));
		mut = MUT_VIEW;
	} else {
		in = params_json(E, &h, d, d->ps, d->nps, false);
		out = params_json(E, &o, d, d->rs, d->nrs, false);
	}
	it = &v->v[v->n - 1];
	jset(it->json, LIT("inputs"), in);
	jset(it->json, LIT("name"), jstr(E, it->name));
	jset(it->json, LIT("outputs"), out);
	jset(it->json, LIT("stateMutability"), jstr(E, mut_str(E, mut)));
	jset(it->json, LIT("type"), jstr(E, LIT("function")));
	sb_c(&h, ')');
	if (mut != MUT_NONPAYABLE) {
		sb_c(&h, ' ');
		put_mut(&h, mut);
	}
	if (out->first) {
		sb_lit(&h, " returns (");
		sb_put(&h, o.p, o.n);
		sb_c(&h, ')');
	}
	it->human = sb_done(&h);
}
static void add_event_or_error(Engine *E, Items *v, Decl *d) {
	const bool event = d->kind == D_EVENT;
	Item *it = push_item(E, v, event ? I_EVENT : I_ERROR, d);
	SB h = {&E->tmp, 0, 0, 0};
	sb_str(&h, event ? LIT("event ") : LIT("error "));
	sb_str(&h, it->name);
	sb_c(&h, '(');
	if (event) jset(it->json, LIT("anonymous"), jbool(E, d->anonymous));
	jset(it->json, LIT("inputs"), params_json(E, &h, d, d->ps, d->nps, event));
	jset(it->json, LIT("name"), jstr(E, it->name));
	jset(it->json, LIT("type"), jstr(E, event ? LIT("event") : LIT("error")));
	sb_c(&h, ')');
	it->human = sb_done(&h);
	v->anonymous |= event && d->anonymous;
}
static void add_special(Engine *E, Items *v, Decl *d) {
	const u8 kind = d->sub == F_CTOR ? I_CTOR : d->sub == F_FALLBACK ? I_FALLBACK : I_RECEIVE;
	Item *it = push_item(E, v, kind, d);
	SB h = {&E->tmp, 0, 0, 0};
	if (kind == I_CTOR) {
		sb_lit(&h, "constructor(");
		jset(it->json, LIT("inputs"), params_json(E, &h, d, d->ps, d->nps, false));
		sb_c(&h, ')');
	} else
		sb_str(&h, kind == I_FALLBACK ? LIT("fallback() external") : LIT("receive() external"));
	if (d->mut == MUT_PAYABLE || kind == I_RECEIVE) sb_lit(&h, " payable");
	jset(it->json, LIT("stateMutability"), jstr(E, mut_str(E, d->mut)));
	jset(it->json, LIT("type"), jstr(E, kind == I_CTOR ? LIT("constructor") : kind == I_FALLBACK ? LIT("fallback") : LIT("receive")));
	it->human = sb_done(&h);
}
static int decl_order(Engine *E, const Decl *a, const Decl *b) { /* solc numbers nodes in path order, then source order */
	const int c = str_cmp(sym_str(E, a->file->id), sym_str(E, b->file->id));
	return c ? c : a->pos < b->pos ? -1 : a->pos > b->pos;
}

/* solc orders items by type and name, overloads by selector, events and errors of one name by declaration. */
static int item_order(Engine *E, const Item *a, const Item *b) {
	int o = (int)a->kind - (int)b->kind;
	if (!o) o = str_cmp(a->name, b->name);
	if (o) return o;
	if (a->kind != I_FUNCTION) return decl_order(E, a->d, b->d);
	if (a->selector != b->selector) return a->selector > b->selector ? 1 : -1;
	return str_cmp(sym_str(E, external_sig(E, a->d)), sym_str(E, external_sig(E, b->d)));
}
static void sort_items(Engine *E, Items *v) {
	Item *from = v->v, *to = arena_alloc(&E->tmp, sizeof(Item) * (v->n + 1));
	for (u32 pass = 0; pass < 2; pass++) {
		for (u32 w = 1; w < v->n; w *= 2) { /* bottom-up merge sort */
			for (u32 lo = 0; lo < v->n; lo += 2 * w) {
				const u32 mid = lo + w < v->n ? lo + w : v->n, hi = lo + 2 * w < v->n ? lo + 2 * w : v->n;
				for (u32 a = lo, b = mid, k = lo; k < hi; k++) to[k] = b == hi || (a < mid && item_order(E, &from[a], &from[b]) <= 0) ? from[a++] : from[b++];
			}
			Item *t = from;
			from = to;
			to = t;
		}
		bool overloads = false; /* now adjacent: ask for their selectors and sort once more */
		for (u32 i = 1; i < v->n && !pass; i++)
			for (u32 k = i - 1; k <= i; k++) {
				if (from[i].kind != I_FUNCTION || from[i - 1].kind != I_FUNCTION || !str_eq(from[i].name, from[i - 1].name)) break;
				overloads = true;
				if (!E->selector) decline(E, "ordering overloads needs a selector function for", from[i].d->name, 0);
				if (!from[k].selector && !E->selector(E->selectorArg, sym_str(E, external_sig(E, from[k].d)), &from[k].selector)) fail(E, FAIL_USAGE);
			}
		if (!overloads) break;
	}
	v->v = from;
}

typedef struct Contract {
	Decl *d;
	Str name;
	Items items;
	J *abi, *userdoc, *artifact;
	Str notice;
	J *methods;
	Str binding; /* module-level name that holds the contract */
	bool aliased;
	Str config, nameLocal, abiLocal;
} Contract;

static void sorted_insert_doc(Engine *E, J *obj, Str key, Str notice, bool list) {
	J *n = jnew(E, J_OBJ);
	jset(n, LIT("notice"), jstr(E, notice));
	J **at = &obj->first;
	while (*at && str_cmp((*at)->key, key) < 0) at = &(*at)->next;
	if (*at && str_eq((*at)->key, key)) {
		if (list) jadd(*at, n);
		return;
	}
	J *entry = n;
	if (list) {
		entry = jnew(E, J_ARR);
		jadd(entry, n);
	}
	entry->key = key;
	entry->next = *at;
	*at = entry;
}

static void build_contract(Engine *E, Decl *c, Contract *out) {
	linearize(E, c);
	out->d = c;
	out->name = sym_str(E, c->name);
	Items *v = &out->items;
	J *methods = jnew(E, J_OBJ), *events = jnew(E, J_OBJ), *errors = jnew(E, J_OBJ);
	Decl *special[F_RECEIVE + 1] = {NULL};
	const u32 stamp = ++E->stamp;

	/* functions: the most derived definition of each external signature */
	for (u32 i = 0; i < c->nlin; i++)
		for (u32 k = 0; k < c->lin[i]->nmembers; k++) {
			Decl *d = c->lin[i]->members[k];
			if (d->kind == D_FUNC && d->sub != F_PLAIN) {
				if (!special[d->sub] && (d->sub != F_CTOR || i == 0)) special[d->sub] = d;
				continue;
			}
			if (!is_exposed(d)) continue;
			const Sym sig = external_sig(E, d);
			if (E->syms[sig].mark == stamp) continue;
			E->syms[sig].mark = stamp;
			if (d->kind == D_VAR || !only_delegated(E, d)) add_function(E, v, d);
			const DocInfo *doc = doc_of(E, d);
			if (doc->text.n) sorted_insert_doc(E, methods, sym_str(E, sig), doc->text, false);
		}
	if (special[F_CTOR]) {
		if (!c->abstract) add_special(E, v, special[F_CTOR]);
		const DocInfo *doc = doc_of(E, special[F_CTOR]);
		if (doc->text.n) sorted_insert_doc(E, methods, LIT("constructor"), doc->text, false);
	}
	if (special[F_FALLBACK]) add_special(E, v, special[F_FALLBACK]);
	if (special[F_RECEIVE]) add_special(E, v, special[F_RECEIVE]);

	/* events and errors: defined in the hierarchy first, then the ones used from elsewhere */
	Uses uses = {0};
	for (u32 i = 0; i < c->nlin; i++)
		for (u32 k = 0; k < c->lin[i]->nmembers; k++) {
			Decl *d = c->lin[i]->members[k];
			if (d->kind == D_ERROR) add_use(E, &uses, d, true);
			else if (d->kind == D_EVENT) {
				bool seen = false; /* an event redeclared in a base appears once */
				for (u32 q = 0; q < uses.n && !seen; q++) seen = uses.v[q].d->kind == D_EVENT && external_sig(E, uses.v[q].d) == external_sig(E, d);
				if (!seen) add_use(E, &uses, d, true);
			}
		}
	const u32 defined = uses.n;
	collect_uses(E, c, &uses);
	for (u32 i = 0; i < uses.n; i++) {
		Decl *d = uses.v[i].d;
		if (!uses.v[i].certain) decline(E, d->kind == D_ERROR ? "cannot tell whether an ambiguous call reaches error" : "cannot tell whether an ambiguous call emits event", d->name, c->name);
	}
	for (u32 i = 0; i < uses.n; i++) {
		Decl *d = uses.v[i].d;
		add_event_or_error(E, v, d);
		bool documented = true; /* an event from elsewhere is documented only when nothing else shares its signature */
		if (i >= defined && d->kind == D_EVENT)
			for (u32 q = 0; q < uses.n; q++) documented &= q == i || uses.v[q].d->kind != D_EVENT || external_sig(E, uses.v[q].d) != external_sig(E, d);
		const DocInfo *doc = doc_of(E, d);
		if (documented && doc->text.n) sorted_insert_doc(E, d->kind == D_ERROR ? errors : events, sym_str(E, external_sig(E, d)), doc->text, d->kind == D_ERROR);
	}

	sort_items(E, v);
	out->abi = jnew(E, J_ARR);
	for (u32 i = 0; i < v->n; i++) jadd(out->abi, v->v[i].json);

	const DocInfo *own = doc_of(E, c);
	out->notice = own->text;
	out->methods = methods;
	J *u = out->userdoc = jnew(E, J_OBJ);
	if (errors->first) jset(u, LIT("errors"), errors);
	if (events->first) jset(u, LIT("events"), events);
	jset(u, LIT("kind"), jstr(E, LIT("user")));
	jset(u, LIT("methods"), methods);
	if (own->text.n) jset(u, LIT("notice"), jstr(E, own->text));
	J *version = jset(u, LIT("version"), jnew(E, J_RAW));
	version->s = LIT("1");
	J *a = out->artifact = jnew(E, J_OBJ);
	jset(a, LIT("contractName"), jstr(E, out->name));
	jset(a, LIT("abi"), out->abi);
	jset(a, LIT("userdoc"), out->userdoc);
}
#endif
