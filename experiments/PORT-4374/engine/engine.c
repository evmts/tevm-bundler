/* Node-API surface. Built as one translation unit into a shared object that needs no library at all. */
#include "module.h"

/* The part of the stable Node-API ABI used here. node exports these symbols; nothing else is undefined. */
typedef struct napi_env__ *napi_env;
typedef struct napi_value__ *napi_value;
typedef struct napi_info__ *napi_cbinfo;
typedef int napi_status;
typedef napi_value (*napi_callback)(napi_env, napi_cbinfo);
typedef void (*napi_finalize)(napi_env, void *, void *);
extern napi_status napi_get_cb_info(napi_env, napi_cbinfo, size_t *, napi_value *, napi_value *, void **);
extern napi_status napi_create_object(napi_env, napi_value *);
extern napi_status napi_add_finalizer(napi_env, napi_value, void *, napi_finalize, void *, void *);
extern napi_status napi_get_value_string_utf8(napi_env, napi_value, char *, size_t, size_t *);
extern napi_status napi_create_string_utf8(napi_env, const char *, size_t, napi_value *);
extern napi_status napi_create_array_with_length(napi_env, size_t, napi_value *);
extern napi_status napi_set_element(napi_env, napi_value, u32, napi_value);
extern napi_status napi_get_element(napi_env, napi_value, u32, napi_value *);
extern napi_status napi_get_array_length(napi_env, napi_value, u32 *);
extern napi_status napi_create_function(napi_env, const char *, size_t, napi_callback, void *, napi_value *);
extern napi_status napi_set_named_property(napi_env, napi_value, const char *, napi_value);
extern napi_status napi_call_function(napi_env, napi_value, napi_value, size_t, const napi_value *, napi_value *);
extern napi_status napi_get_value_uint32(napi_env, napi_value, u32 *);
extern napi_status napi_create_double(napi_env, double, napi_value *);
extern napi_status napi_get_undefined(napi_env, napi_value *);
extern napi_status napi_typeof(napi_env, napi_value, int *);
extern napi_status napi_throw_error(napi_env, const char *, const char *);
extern napi_status napi_is_exception_pending(napi_env, bool *);
enum { NAPI_FUNCTION = 7 };

typedef struct Call {
	napi_env env;
	napi_value argv[4];
	size_t argc;
	Engine *E;
} Call;

static void begin(napi_env env, napi_cbinfo info, Call *c) {
	c->env = env;
	c->argc = COUNT(c->argv);
	void *data = NULL;
	napi_get_cb_info(env, info, &c->argc, c->argv, NULL, &data);
	c->E = data;
	c->E->depth = 0;
	c->E->failKind = FAIL_NONE;
	c->E->selector = NULL;
	arena_reset(&c->E->tmp);
}
static napi_value throw_failure(Call *c) {
	bool pending = false;
	napi_is_exception_pending(c->env, &pending);
	if (!pending) {
		const int k = c->E->failKind;
		napi_throw_error(c->env,
		                 k == FAIL_SYNTAX     ? "TEVM_SYNTAX"
		                 : k == FAIL_DECLINED ? "TEVM_DECLINED"
		                                      : "TEVM_USAGE",
		                 c->E->failMsg);
	}
	return NULL;
}
static NORETURN void usage(Engine *E, const char *why) {
	size_t n = 0;
	msg_put(E, &n, cstr(why));
	fail(E, FAIL_USAGE);
}
static Str arg_str(Call *c, u32 i, Arena *a) {
	size_t n = 0;
	if (i >= c->argc || napi_get_value_string_utf8(c->env, c->argv[i], NULL, 0, &n)) usage(c->E, "expected a string argument");
	if (n >> 28) usage(c->E, "source is larger than 256 MiB");
	u8 *p = arena_alloc(a, n + 1);
	napi_get_value_string_utf8(c->env, c->argv[i], (char *)p, n + 1, &n);
	return (Str){p, (u32)n};
}
static napi_value make_str(Call *c, Str s) {
	napi_value v = NULL;
	if (napi_create_string_utf8(c->env, (const char *)s.p, s.n, &v)) usage(c->E, "result is too large");
	return v;
}
static void new_generation(Engine *E) {
	E->generation++;
	arena_reset(&E->gen);
}

/* setSource(id, text) -> import specifiers in source order */
static napi_value set_source(napi_env env, napi_cbinfo info) {
	Call c;
	begin(env, info, &c);
	Engine *E = c.E;
	if (__builtin_setjmp(E->jb)) return throw_failure(&c);
	const Sym id = intern(E, arg_str(&c, 0, &E->tmp));
	File *f = find_file(E, id);
	if (!f) {
		f = arena_zalloc(&E->perm, sizeof(File));
		f->id = id;
		put_file(E, f);
	}
	Arena old = f->a;
	*f = (File){0};
	f->id = id;
	f->a = (Arena){NULL, 0, 0, on_oom, E};
	arena_free(&old);
	new_generation(E);
	size_t n = 0;
	napi_get_value_string_utf8(env, c.argv[1], NULL, 0, &n);
	f->a.first = n * 6 + 8192 < 16384 ? 16384 : (n * 6 + 8192 + 4095) & ~(size_t)4095;
	const Str text = arg_str(&c, 1, &f->a);
	f->text = (u8 *)text.p;
	f->len = text.n;
	parse_file(E, f);
	napi_value out;
	napi_create_array_with_length(env, f->nimports, &out);
	for (u32 i = 0; i < f->nimports; i++) napi_set_element(env, out, i, make_str(&c, f->imports[i].spec));
	return out;
}

/* link(id, resolvedIds) binds each import to a source id */
static napi_value link_source(napi_env env, napi_cbinfo info) {
	Call c;
	begin(env, info, &c);
	Engine *E = c.E;
	if (__builtin_setjmp(E->jb)) return throw_failure(&c);
	File *f = find_file(E, intern(E, arg_str(&c, 0, &E->tmp)));
	u32 n = 0;
	if (!f || c.argc < 2 || napi_get_array_length(env, c.argv[1], &n) || n != f->nimports) usage(E, "link expects one id per import");
	for (u32 i = 0; i < n; i++) {
		napi_value v;
		napi_get_element(env, c.argv[1], i, &v);
		c.argv[2] = v;
		c.argc = 3;
		f->imports[i].target = find_file(E, intern(E, arg_str(&c, 2, &E->tmp)));
	}
	new_generation(E);
	return NULL;
}

typedef struct SelectorCall {
	napi_env env;
	napi_value fn;
} SelectorCall;
static bool call_selector(void *arg, Str sig, u32 *out) {
	const SelectorCall *s = arg;
	napi_value self, v, r;
	return !napi_get_undefined(s->env, &self) && !napi_create_string_utf8(s->env, (const char *)sig.p, sig.n, &v) &&
	       !napi_call_function(s->env, self, s->fn, 1, &v, &r) && !napi_get_value_uint32(s->env, r, out);
}
/* generate(id, format, package, selector?) -> module text. Formats: mjs cjs ts dts artifacts */
static napi_value generate_module(napi_env env, napi_cbinfo info) {
	Call c;
	begin(env, info, &c);
	Engine *E = c.E;
	SelectorCall sel;
	if (__builtin_setjmp(E->jb)) return throw_failure(&c);
	const Str id = arg_str(&c, 0, &E->tmp), fmt = arg_str(&c, 1, &E->tmp), pkg = arg_str(&c, 2, &E->tmp);
	File *f = find_file(E, intern(E, id));
	if (!f) usage(E, "unknown source");
	if (!f->ok) usage(E, "source has a syntax error");
	const int m = str_eq(fmt, LIT("mjs"))         ? M_MJS
	              : str_eq(fmt, LIT("cjs"))       ? M_CJS
	              : str_eq(fmt, LIT("ts"))        ? M_TS
	              : str_eq(fmt, LIT("dts"))       ? M_DTS
	              : str_eq(fmt, LIT("artifacts")) ? M_ARTIFACTS
	                                              : -1;
	if (m < 0) usage(E, "unknown module format");
	if (!str_eq(pkg, LIT("@tevm/contract")) && !str_eq(pkg, LIT("tevm/contract"))) usage(E, "unknown contract package");
	int type = 0;
	if (c.argc > 3 && !napi_typeof(env, c.argv[3], &type) && type == NAPI_FUNCTION) {
		sel = (SelectorCall){env, c.argv[3]};
		E->selector = call_selector;
		E->selectorArg = &sel;
	}
	return make_str(&c, generate(E, f, m, pkg));
}

/* memory() -> bytes mapped by this instance */
static napi_value memory_used(napi_env env, napi_cbinfo info) {
	Call c;
	begin(env, info, &c);
	size_t n = c.E->perm.mapped + c.E->gen.mapped + c.E->tmp.mapped;
	for (u32 i = 0; i <= c.E->fileMask; i++)
		if (c.E->files[i]) n += c.E->files[i]->a.mapped;
	napi_value v;
	napi_create_double(env, (double)n, &v);
	return v;
}

static void free_engine(napi_env env, void *data, void *hint) {
	(void)env;
	(void)hint;
	Engine *E = data;
	if (--E->refs) return; /* another method can still be called */
	for (u32 i = 0; i <= E->fileMask && E->files; i++)
		if (E->files[i]) arena_free(&E->files[i]->a);
	arena_free(&E->gen);
	arena_free(&E->tmp);
	arena_free(&E->perm);
	unmap_pages(E, sizeof(Engine));
}

static void init_symbols(Engine *E) {
	E->symCap = 4096;
	E->syms = arena_alloc(&E->perm, sizeof(SymEnt) * E->symCap);
	E->syms[0] = (SymEnt){{(const u8 *)"", 0}, 0, 0, 0, 0};
	E->nsyms = 1;
	E->symMask = 8191;
	E->symTab = arena_zalloc(&E->perm, sizeof(u32) * 8192);
#define X(n) intern(E, LIT(#n));
	KEYWORDS(X)
#undef X
	static const char *const plain[] = {"address", "bool", "string", "bytes"};
	for (u32 i = 0; i < COUNT(plain); i++) {
		const Sym s = intern(E, cstr(plain[i]));
		E->syms[s].elem = s;
	}
	for (u32 i = 1; i <= 32; i++)
		for (u32 k = 0; k < 3; k++) {
			SB s = {&E->perm, 0, 0, 0};
			sb_str(&s, k == 0 ? LIT("uint") : k == 1 ? LIT("int") : LIT("bytes"));
			sb_u64(&s, k == 2 ? i : i * 8);
			const Sym y = intern(E, sb_done(&s));
			E->syms[y].elem = y;
		}
	E->syms[intern(E, LIT("uint"))].elem = intern(E, LIT("uint256"));
	E->syms[intern(E, LIT("int"))].elem = intern(E, LIT("int256"));
	E->syms[KW_byte].elem = intern(E, LIT("bytes1"));
}

__attribute__((visibility("default"))) int32_t node_api_module_get_api_version_v1(void) { return 8; }
/* create() -> an engine of its own: { setSource, link, generate, memory }. It lives as long as one of its methods. */
static napi_value create_engine(napi_env env, napi_cbinfo info) {
	(void)info;
	static const struct {
		const char *name;
		napi_callback fn;
	} api[] = {{"setSource", set_source}, {"link", link_source}, {"generate", generate_module}, {"memory", memory_used}};
	Engine *E = map_pages(sizeof(Engine));
	napi_value object = NULL;
	if (!E || napi_create_object(env, &object)) {
		napi_throw_error(env, "TEVM_DECLINED", "out of memory");
		return NULL;
	}
	E->refs = 1; /* held by this function until every method has its own */
	E->perm = (Arena){NULL, 1 << 18, 0, on_oom, E};
	E->gen = (Arena){NULL, 1 << 18, 0, on_oom, E};
	E->tmp = (Arena){NULL, 1 << 18, 0, on_oom, E};
	if (__builtin_setjmp(E->jb)) {
		napi_throw_error(env, "TEVM_DECLINED", E->failMsg);
		free_engine(env, E, NULL);
		return NULL;
	}
	E->generation = 1;
	E->fileMask = 255;
	E->files = arena_zalloc(&E->perm, sizeof(File *) * 256);
	init_symbols(E);
	for (u32 i = 0; i < COUNT(api); i++) {
		napi_value fn;
		if (napi_create_function(env, api[i].name, (size_t)-1, api[i].fn, E, &fn)) continue;
		E->refs++;
		napi_add_finalizer(env, fn, E, free_engine, NULL, NULL);
		napi_set_named_property(env, object, api[i].name, fn);
	}
	free_engine(env, E, NULL);
	return object;
}
__attribute__((visibility("default"))) napi_value napi_register_module_v1(napi_env env, napi_value exports) {
	napi_value fn;
	if (!napi_create_function(env, "create", (size_t)-1, create_engine, NULL, &fn)) napi_set_named_property(env, exports, "create", fn);
	return exports;
}
