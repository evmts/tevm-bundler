/* Module text for each format of @tevm/runtime's generateRuntime (without bytecode). */
#ifndef MODULE_H
#define MODULE_H
#include "emit.h"

enum { M_MJS, M_CJS, M_TS, M_DTS, M_ARTIFACTS };

static bool cannot_declare(Str name) {
	static const char words[] =
	    " arguments await break case catch class const continue debugger default delete do else enum eval export extends "
	    "false finally for function if implements import in instanceof interface let new null package private protected "
	    "public return static super switch this throw true try typeof var void while with yield createContract Contract ";
	for (u32 i = 0; i + name.n + 1 < sizeof words; i++)
		if (words[i] == ' ' && words[i + 1 + name.n] == ' ' && memcmp(words + i + 1, name.p, name.n) == 0) return true;
	return false;
}
typedef struct Names {
	Str *v;
	u32 n;
} Names;
/* Returns `prefix + name` with as many leading underscores as it takes to be unique. */
static Str claim(Engine *E, Names *taken, Str prefix, Str name) {
	SB s = {&E->tmp, 0, 0, 0};
	sb_str(&s, prefix);
	sb_str(&s, name);
	Str c = sb_done(&s);
	for (u32 i = 0; i < taken->n; i++)
		if (str_eq(taken->v[i], c)) return claim(E, taken, LIT("_"), c);
	taken->v[taken->n++] = c;
	return c;
}

static void put_jsdoc(SB *s, Str v) {
	for (u32 i = 0; i < v.n; i++) {
		if (v.p[i] == '*' && i + 1 < v.n && v.p[i + 1] == '/') {
			sb_lit(s, "*\\/");
			i++;
		} else if (v.p[i] == '\n') sb_lit(s, "\n * ");
		else if (v.p[i] != '\r' || i + 1 == v.n || v.p[i + 1] != '\n') sb_c(s, v.p[i]);
	}
}
static void put_method_docs(SB *s, const Contract *c) {
	for (const J *m = c->methods->first; m; m = m->next) {
		sb_lit(s, " * @property ");
		put_jsdoc(s, m->key);
		sb_c(s, ' ');
		put_jsdoc(s, m->first->s);
		sb_c(s, '\n');
	}
}
#define SEE " * @see [contract docs](https://tevm.sh/learn/contracts/) for more documentation\n"

static J *human_json(Engine *E, const Contract *c) {
	J *a = jnew(E, J_ARR);
	for (u32 i = 0; i < c->items.n; i++) jadd(a, jstr(E, c->items.v[i].human));
	return a;
}

static Str generate(Engine *E, File *f, int fmt, Str package) {
	Contract *v = arena_zalloc(&E->tmp, sizeof(Contract) * (f->ndecls + 1));
	u32 n = 0;
	for (u32 i = 0; i < f->ndecls; i++) {
		if (f->decls[i]->kind != D_CONTRACT) continue;
		Contract c = {0};
		build_contract(E, f->decls[i], &c);
		u32 k = n++;
		for (; k && str_cmp(v[k - 1].name, c.name) > 0; k--) v[k] = v[k - 1];
		v[k] = c;
	}
	if (!n) decline(E, "no contracts in", f->id, 0);

	J *all = jnew(E, J_OBJ);
	for (u32 i = 0; i < n; i++) jset(all, v[i].name, v[i].artifact);
	SB s = {&E->tmp, 0, 0, 0};
	if (fmt == M_ARTIFACTS) {
		put_json(&s, all, false, false, 0);
		return sb_done(&s);
	}

	/* names: exports first, then the internal bindings, exactly like planContractBindings */
	bool exports_artifacts = true;
	for (u32 i = 0; i < n; i++) exports_artifacts &= !str_eq(v[i].name, LIT("artifacts"));
	Names taken = {arena_alloc(&E->tmp, sizeof(Str) * ((size_t)n * 4 + 3)), 0};
	taken.v[taken.n++] = LIT("createContract");
	taken.v[taken.n++] = LIT("Contract");
	if (exports_artifacts) taken.v[taken.n++] = LIT("artifacts");
	for (u32 i = 0; i < n; i++) {
		v[i].aliased = cannot_declare(v[i].name);
		if (!v[i].aliased) taken.v[taken.n++] = v[i].name;
	}
	for (u32 i = 0; i < n; i++) v[i].binding = v[i].aliased ? claim(E, &taken, LIT("_tevm_"), v[i].name) : v[i].name;
	for (u32 i = 0; i < n; i++) {
		if (fmt == M_DTS) {
			v[i].nameLocal = claim(E, &taken, LIT("_name"), v[i].name);
			v[i].abiLocal = claim(E, &taken, LIT("_abi"), v[i].name);
		} else
			v[i].config = claim(E, &taken, LIT("_"), v[i].name);
	}

	if (fmt == M_CJS) sb_lit(&s, "const { createContract } = require('");
	else if (fmt == M_DTS) sb_lit(&s, "import type { Contract } from '");
	else sb_lit(&s, "import { createContract } from '");
	sb_str(&s, package);
	sb_str(&s, fmt == M_CJS ? LIT("')\n") : LIT("'\n"));
	if (fmt == M_DTS) sb_lit(&s, "\n\t\t\t");

	for (u32 i = 0; i < n; i++) {
		const Contract *c = &v[i];
		if (fmt == M_DTS) {
			sb_lit(&s, "declare const ");
			sb_str(&s, c->abiLocal);
			sb_lit(&s, ": readonly ");
			put_json(&s, c->items.anonymous ? c->abi : human_json(E, c), false, false, 0);
			sb_lit(&s, ";\ndeclare const ");
			sb_str(&s, c->nameLocal);
			sb_lit(&s, ": ");
			put_json_str(&s, c->name);
			sb_lit(&s, ";\n/**\n * ");
			sb_str(&s, c->name);
			sb_lit(&s, " Contract (no bytecode)\n * change file name or add file that ends in '.s.sol' extension if you wish to compile the bytecode\n" SEE);
			if (c->notice.n) {
				sb_lit(&s, " * @notice ");
				put_jsdoc(&s, c->notice);
				sb_c(&s, '\n');
			}
			put_method_docs(&s, c);
			sb_lit(&s, " */\n");
			sb_str(&s, c->aliased ? LIT("declare const ") : LIT("export const "));
			sb_str(&s, c->binding);
			sb_lit(&s, ": Contract<typeof ");
			sb_str(&s, c->nameLocal);
			sb_lit(&s, ", typeof ");
			sb_str(&s, c->abiLocal);
			sb_lit(&s, ", undefined, undefined, undefined, undefined>;\n");
			if (c->aliased) {
				sb_lit(&s, "export { ");
				sb_str(&s, c->binding);
				sb_lit(&s, " as ");
				sb_str(&s, c->name);
				sb_lit(&s, " };\n");
			}
			continue;
		}
		J *cfg = jnew(E, J_OBJ);
		jset(cfg, LIT("name"), jstr(E, c->name));
		if (c->items.anonymous) { /* the ABI node already hangs in the artifact, so print it through a copy */
			J *copy = jnew(E, J_ARR);
			copy->first = c->abi->first;
			jset(cfg, LIT("abi"), copy);
		} else
			jset(cfg, LIT("humanReadableAbi"), human_json(E, c));
		sb_lit(&s, "const ");
		sb_str(&s, c->config);
		sb_lit(&s, " = ");
		put_json(&s, cfg, true, true, 0);
		sb_str(&s, fmt == M_TS ? LIT(" as const\n") : LIT(";\n"));
		sb_lit(&s, "/**\n");
		if (c->notice.n) {
			sb_lit(&s, " * ");
			put_jsdoc(&s, c->notice);
			sb_c(&s, '\n');
		}
		put_method_docs(&s, c);
		sb_lit(&s, SEE " */\n");
		if (fmt == M_CJS && str_eq(c->name, LIT("__proto__"))) {
			sb_lit(&s, "Object.defineProperty(module.exports, '__proto__', { value: createContract(");
			sb_str(&s, c->config);
			sb_lit(&s, "), enumerable: true, writable: true, configurable: true });\n");
		} else {
			sb_str(&s, fmt == M_CJS ? LIT("module.exports.") : c->aliased ? LIT("const ") : LIT("export const "));
			sb_str(&s, fmt == M_CJS ? c->name : c->binding);
			sb_lit(&s, " = createContract(");
			sb_str(&s, c->config);
			sb_lit(&s, ");\n");
			if (c->aliased && fmt != M_CJS) {
				sb_lit(&s, "export { ");
				sb_str(&s, c->binding);
				sb_lit(&s, " as ");
				sb_str(&s, c->name);
				sb_lit(&s, " };\n");
			}
		}
		if (i == 0 && exports_artifacts) {
			sb_str(&s, fmt == M_CJS ? LIT("module.exports.artifacts = ") : LIT("export const artifacts = "));
			put_json(&s, all, true, true, 0);
			sb_c(&s, ';');
		}
		if (i + 1 < n) sb_c(&s, '\n');
	}
	if (fmt == M_DTS && exports_artifacts) {
		sb_lit(&s, "// solc artifacts of compilation\nexport declare const artifacts: ");
		put_json(&s, all, true, false, 0);
		sb_lit(&s, ";\n");
	}
	return sb_done(&s);
}
#endif
