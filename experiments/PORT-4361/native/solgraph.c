// solgraph: the Solidity import graph as one libc-free N-API object.
//
// Contract with index.js: for every input this file either produces exactly what the
// reference `@tevm/resolutions` moduleFactory produces, or it returns a small integer
// "bail" code and the JavaScript path computes the answer (or the error) instead.
// Nothing here guesses.
#include "platform.h"
#include "napi_min.h"

enum Bail {
	OK = 0,
	BAIL_ENTRY = 1,     // entry path is not a normalized absolute POSIX path
	BAIL_TEXT = 2,      // source text is not well-formed UTF-8, or has replacement characters
	BAIL_LITERAL = 3,   // import literal has escapes, NUL, no text or no closing quote
	BAIL_SPECIFIER = 4, // package specifier outside the plain "<pkg>/<file>.sol" form
	BAIL_RESOLVE = 5,   // no candidate exists, or an unusual one does
	BAIL_READ = 6,      // file is missing, unreadable or not regular
	BAIL_PRAGMA = 7,    // no pragma found with ASCII white space
	BAIL_REMAP = 8,     // import leaves its remapping target
	BAIL_MEMORY = 9,
	BAIL_NAPI = 10,
};

enum { PATH_LIMIT = 4096, JOIN_LIMIT = 4 * PATH_LIMIT, MAX_TEXT = 0x1fffffe0 };
#define TRY(expr) do { int bail_ = (expr); if (bail_) return bail_; } while (0)
#define NAPI_TRY(expr) do { if (expr) return BAIL_NAPI; } while (0)

// ------------------------------------------------------------------- memory

typedef struct { u8 *p; size_t len, cap; } Buf;

static bool reserve(Buf *b, size_t need) {
	if (need <= b->cap) return true;
	size_t cap = map_round(need > b->cap * 2 ? need : b->cap * 2);
	u8 *p = map_pages(cap);
	if (!p) return false;
	if (b->p) {
		memcpy(p, b->p, b->len);
		unmap_pages(b->p, b->cap);
	}
	b->p = p;
	b->cap = cap;
	return true;
}
static bool append(Buf *b, const void *from, size_t n) {
	if (!reserve(b, b->len + n)) return false;
	memcpy(b->p + b->len, from, n);
	b->len += n;
	return true;
}
static bool push_u32(Buf *b, u32 v) { return append(b, &v, sizeof v); }

typedef struct Chunk { struct Chunk *next; size_t cap, used; } Chunk;

typedef struct { u8 *p; u32 len; } Str;

typedef struct { u64 dev, ino; i64 size, mtime_s, mtime_ns, ctime_s, ctime_ns; } Stamp;

typedef struct { u32 target, spec, spec_len; } Edge; // spec_len > 0: resolved through node_modules or libs

typedef struct {
	Str path;
	u32 dir_len, hash, next;
	u32 seen, ready, overlay, overlay_index; // call generations
	bool cached;                             // edges and JS strings match `stamp`
	Stamp stamp;
	Edge *edges; // followed by the bytes of package specifiers
	u32 edge_count, edge_cap;
} Module;

typedef struct { Str key, value, root; } Remap;

typedef struct { u32 start, end, target; bool package; } Literal;

typedef struct {
	Chunk *chunks;
	Buf text, code, literals, stack, order, modules, table;
	u32 module_count, table_mask, generation, entry, settle_ms;
	bool entry_on_disk, usable;
	Str cwd;
	Remap *remaps;
	Str *libs;
	u32 remap_count, lib_count, reads, stats;
	napi_ref cache; // JS array: [id, rawCode, code] per module
	u8 joined[JOIN_LIMIT], path[JOIN_LIMIT];
} Session;

static void *alloc(Session *s, size_t n) {
	n = (n + 7) & ~(size_t)7;
	Chunk *c = s->chunks;
	if (!c || c->cap - c->used < n) {
		size_t cap = map_round(n + sizeof(Chunk));
		c = map_pages(cap);
		if (!c) return NULL;
		*c = (Chunk){s->chunks, cap, sizeof(Chunk)};
		s->chunks = c;
	}
	void *p = (u8 *)c + c->used;
	c->used += n;
	return p;
}
static inline Module *module_at(Session *s, u32 i) { return (Module *)s->modules.p + i; }

// -------------------------------------------------------------------- paths

static bool starts_with(const u8 *p, size_t n, Str prefix) { return n >= prefix.len && !memcmp(p, prefix.p, prefix.len); }

// Lexical path.resolve for an absolute path. Returns the length written to `out`.
static size_t normalize(const u8 *in, size_t n, u8 *out) {
	size_t o = 0;
	for (size_t i = 0; i < n;) {
		while (i < n && in[i] == '/') i++;
		size_t start = i;
		while (i < n && in[i] != '/') i++;
		size_t len = i - start;
		if (len == 0 || (len == 1 && in[start] == '.')) continue;
		if (len == 2 && in[start] == '.' && in[start + 1] == '.') {
			while (o > 0 && out[--o] != '/') {}
			continue;
		}
		out[o++] = '/';
		memcpy(out + o, in + start, len);
		o += len;
	}
	if (o == 0) out[o++] = '/';
	return o;
}

// Normalizes a + separator + b into s->path, relative to the working directory unless absolute.
static size_t join(Session *s, Str a, const char *separator, Str b) {
	u8 *text = s->joined + s->cwd.len + 1, *end = text;
	memcpy(end, a.p, a.len);
	end += a.len;
	if (*separator) *end++ = (u8)*separator;
	memcpy(end, b.p, b.len);
	end += b.len;
	if (end > text && *text == '/') return normalize(text, (size_t)(end - text), s->path);
	memcpy(s->joined, s->cwd.p, s->cwd.len);
	text[-1] = '/';
	return normalize(s->joined, (size_t)(end - s->joined), s->path);
}

static int intern(Session *s, const u8 *path, size_t n, u32 *out) {
	if (n >= PATH_LIMIT) return BAIL_RESOLVE;
	u32 h = 2166136261u;
	for (size_t i = 0; i < n; i++) h = (h ^ path[i]) * 16777619u;
	u32 *table = (u32 *)s->table.p;
	if (table)
		for (u32 i = table[h & s->table_mask]; i; i = module_at(s, i - 1)->next) {
			Module *m = module_at(s, i - 1);
			if (m->hash == h && m->path.len == n && !memcmp(m->path.p, path, n)) return *out = i - 1, OK;
		}
	if (!table || s->module_count > s->table_mask) {
		Buf bigger = {0};
		size_t slots = table ? ((size_t)s->table_mask + 1) * 2 : 1024;
		if (!reserve(&bigger, slots * sizeof(u32))) return BAIL_MEMORY;
		if (table) unmap_pages(s->table.p, s->table.cap);
		s->table = bigger;
		s->table_mask = (u32)slots - 1;
		table = (u32 *)s->table.p;
		for (u32 i = 0; i < s->module_count; i++) {
			Module *m = module_at(s, i);
			m->next = table[m->hash & s->table_mask];
			table[m->hash & s->table_mask] = i + 1;
		}
	}
	u8 *copy = alloc(s, n + 1);
	if (!copy || !reserve(&s->modules, (s->module_count + 1) * sizeof(Module))) return BAIL_MEMORY;
	memcpy(copy, path, n);
	copy[n] = 0;
	size_t dir = n;
	while (dir > 0 && path[dir - 1] != '/') dir--;
	u32 index = s->module_count++;
	*module_at(s, index) = (Module){.path = {copy, (u32)n}, .dir_len = dir ? (u32)dir - 1 : 0, .hash = h, .next = table[h & s->table_mask]};
	s->modules.len = s->module_count * sizeof(Module);
	table[h & s->table_mask] = index + 1;
	*out = index;
	return OK;
}

static long stat_path(Session *s, u8 *path, size_t n, struct kstat *st) {
	path[n] = 0;
	s->stats++;
	return sys_stat((const char *)path, st);
}

// One step of node resolution for a specifier that ends in ".sol". The candidate is in s->path.
// Returns OK when found, -1 to try the next directory, or a bail code.
static int probe(Session *s, size_t n) {
	struct kstat st;
	if (n >= PATH_LIMIT) return BAIL_RESOLVE;
	long r = stat_path(s, s->path, n, &st);
	if (r == 0) return (st.st_mode & S_FMT) == S_REG ? OK : BAIL_RESOLVE;
	if (r == -E_NOTDIR) return -1;
	if (r != -E_NOENT) return BAIL_RESOLVE;
	// The reference tries extensions and package.json next if the parent directory exists.
	while (n > 1 && s->path[n - 1] != '/') n--;
	r = stat_path(s, s->path, n > 1 ? n - 1 : 1, &st);
	if (r == 0) return (st.st_mode & S_FMT) == S_DIR ? BAIL_RESOLVE : -1;
	return r == -E_NOENT || r == -E_NOTDIR ? -1 : BAIL_RESOLVE;
}

static int resolve_package(Session *s, Str dir, const u8 *spec, size_t n, size_t *out) {
	static const u8 modules[] = "/node_modules/";
	if (n < 5 || memcmp(spec + n - 4, ".sol", 4) || spec[0] == '/' || spec[1] == ':') return BAIL_SPECIFIER;
	u8 *j = s->joined;
	for (size_t end = dir.len;;) {
		memcpy(j, dir.p, end);
		memcpy(j + end, modules, sizeof modules - 1);
		memcpy(j + end + sizeof modules - 1, spec, n);
		*out = normalize(j, end + sizeof modules - 1 + n, s->path);
		int r = probe(s, *out);
		if (r >= 0) return r;
		if (end == 0) break;
		while (end > 0 && dir.p[end - 1] != '/') end--;
		if (end > 0) end--;
	}
	for (u32 i = 0; i < s->lib_count; i++) {
		if (s->libs[i].len == 0 || s->libs[i].p[0] != '/') return BAIL_RESOLVE;
		*out = join(s, s->libs[i], "/", (Str){(u8 *)spec, (u32)n});
		int r = probe(s, *out);
		if (r >= 0) return r;
	}
	return BAIL_RESOLVE;
}

// Same order as the reference: longest remapping, then "." imports, then node resolution.
static int resolve_spec(Session *s, Str dir, const u8 *spec, size_t n, size_t *out, bool *package) {
	*package = false;
	if (n >= PATH_LIMIT || dir.len >= PATH_LIMIT) return BAIL_RESOLVE;
	for (u32 i = 0; i < s->remap_count; i++) {
		Remap *m = &s->remaps[i];
		if (!starts_with(spec, n, m->key)) continue;
		Str rest = {(u8 *)spec + m->key.len, (u32)n - m->key.len};
		size_t len = *out = join(s, m->value, "", rest);
		if (!starts_with(s->path, len, m->root)) return BAIL_REMAP;
		if (len == m->root.len || m->root.p[m->root.len - 1] == '/' || s->path[m->root.len] == '/') return OK;
		bool directory = (m->value.len && m->value.p[m->value.len - 1] == '/') || (rest.len && rest.p[0] == '/');
		return directory ? BAIL_REMAP : OK;
	}
	if (spec[0] == '.') {
		*out = join(s, dir, "/", (Str){(u8 *)spec, (u32)n});
		return OK;
	}
	*package = true;
	return resolve_package(s, dir, spec, n, out);
}

// --------------------------------------------------------------------- text

static inline bool is_ident(u8 c) { return (u8)((c | 32) - 'a') < 26 || (u8)(c - '0') < 10 || c == '_' || c == '$'; }
static inline bool is_space(u8 c) { return c == ' ' || (u8)(c - 9) < 5; }

static bool is_ascii(const u8 *t, size_t n) {
	u8 any = 0;
	for (size_t i = 0; i < n; i++) any |= t[i];
	return any < 0x80;
}

// Well-formed UTF-8 (Unicode table 3-7). `strict` also refuses U+FFFD, which is what a lone
// surrogate in a caller's JS string turns into on its way here.
static bool is_clean_utf8(const u8 *t, size_t n, bool strict) {
	for (size_t i = 0; i < n;) {
		u8 c = t[i];
		if (c < 0x80) { i++; continue; }
		u32 more = c >= 0xc2 && c <= 0xdf ? 1 : c >= 0xe0 && c <= 0xef ? 2 : c >= 0xf0 && c <= 0xf4 ? 3 : 0;
		if (!more || n - i <= more) return false;
		u8 low = c == 0xe0 ? 0xa0 : c == 0xf0 ? 0x90 : 0x80, high = c == 0xed ? 0x9f : c == 0xf4 ? 0x8f : 0xbf;
		if (t[i + 1] < low || t[i + 1] > high) return false;
		for (u32 k = 2; k <= more; k++)
			if ((t[i + k] & 0xc0) != 0x80) return false;
		if (strict && c == 0xef && t[i + 1] == 0xbf && t[i + 2] == 0xbd) return false;
		i += more + 1;
	}
	return true;
}

// Offset just past the last `import` token, or 0. Only the text before it needs a lexical scan:
// comments and strings after the last candidate cannot change what an import is. The search
// skips up to six bytes per step, so files without imports cost almost nothing.
static size_t last_import(const u8 *t, size_t n) {
	for (size_t i = n < 6 ? 0 : n - 5; i-- > 0;) {
		u32 skip;
		switch (t[i]) {
			case 'm': skip = 1; break;
			case 'p': skip = 2; break;
			case 'o': skip = 3; break;
			case 'r': skip = 4; break;
			case 't': skip = 5; break;
			case 'i':
				if (!memcmp(t + i, "import", 6) && !is_ident(t[i + 6]) && (i == 0 || !is_ident(t[i - 1]))) return i + 6;
				__attribute__((fallthrough));
			default: skip = 6;
		}
		if (i < skip) return 0;
		i -= skip - 1;
	}
	return 0;
}

static size_t skip_comment(const u8 *t, size_t n, size_t i) {
	if (t[i] != '/') return i;
	if (t[i + 1] == '/') {
		for (i += 2; i < n && t[i] != '\n' && t[i] != '\r'; i++) {}
		return i < n ? i : n;
	}
	if (t[i + 1] != '*') return i;
	for (i += 2; i + 1 < n; i++)
		if (t[i] == '*' && t[i + 1] == '/') return i + 2;
	return n;
}
static size_t skip_string(const u8 *t, size_t n, size_t i) {
	u8 quote = t[i++];
	while (i < n) {
		if (t[i] == '\\') i += t[i + 1] == '\r' && t[i + 2] == '\n' ? 3 : 2;
		else if (t[i] == quote) return i + 1;
		else if (t[i] == '\n' || t[i] == '\r') return i;
		else i++;
	}
	return n;
}

// Fills s->literals. `t` has at least two NUL bytes of padding after `n`.
static int scan_imports(Session *s, const u8 *t, size_t n) {
	s->literals.len = 0;
	size_t limit = last_import(t, n);
	for (size_t i = 0; i < limit;) {
		size_t after = skip_comment(t, n, i);
		if (after != i) { i = after; continue; }
		if (t[i] == '"' || t[i] == '\'') { i = skip_string(t, n, i); continue; }
		if (!is_ident(t[i])) { i++; continue; }
		size_t start = i;
		while (is_ident(t[i])) i++;
		if (i - start != 6 || memcmp(t + start, "import", 6)) continue;
		while (i < n) {
			after = skip_comment(t, n, i);
			if (after != i) { i = after; continue; }
			if (t[i] == ';') { i++; break; }
			if (t[i] != '"' && t[i] != '\'') { i++; continue; }
			size_t end = skip_string(t, n, i);
			if (end < i + 3 || t[end - 1] != t[i]) return BAIL_LITERAL;
			for (size_t k = i + 1; k < end - 1; k++)
				if (t[k] == '\\' || t[k] == 0) return BAIL_LITERAL;
			Literal literal = {(u32)i + 1, (u32)end - 1, 0, false};
			if (!append(&s->literals, &literal, sizeof literal)) return BAIL_MEMORY;
			i = end;
			break;
		}
	}
	return OK;
}

static size_t skip_spaces(const u8 *t, size_t i) {
	while (is_space(t[i])) i++;
	return i;
}
static size_t version(const u8 *t, size_t i) { // digits.digits.digits, or 0
	for (int part = 0; part < 3; part++) {
		if (part && t[i++] != '.') return 0;
		if ((u8)(t[i] - '0') > 9) return 0;
		while ((u8)(t[i] - '0') <= 9) i++;
	}
	return i;
}
// The two pragma shapes the reference accepts, limited to ASCII white space.
static bool has_pragma(const u8 *t, size_t n) {
	for (size_t i = 0; i + 6 <= n; i++) {
		if (t[i] != 'p' || memcmp(t + i, "pragma", 6)) continue;
		size_t a = skip_spaces(t, i + 6);
		if (a == i + 6 || a + 8 > n || memcmp(t + a, "solidity", 8)) continue;
		size_t b = skip_spaces(t, a + 8);
		if (b == a + 8) continue;
		size_t op = t[b] == '^' || t[b] == '~' ? 1 : t[b] == '>' || t[b] == '<' ? 1 + (t[b + 1] == '=') : 0;
		size_t end = version(t, skip_spaces(t, b + op));
		if (end && t[skip_spaces(t, end)] == ';') return true;
		if (t[b] != '>' || !(end = version(t, b + op))) continue;
		end = skip_spaces(t, end);
		if (t[end] != '<') continue;
		end = version(t, skip_spaces(t, end + 1));
		if (end && t[skip_spaces(t, end)] == ';') return true;
	}
	return false;
}

// Writes a path into a Solidity string literal the way the reference escapes it.
static bool emit_path(Buf *out, Str path, u8 quote) {
	static const u8 hex[] = "0123456789abcdef";
	if (!reserve(out, out->len + (size_t)path.len * 6)) return false;
	u8 *o = out->p + out->len;
	for (u32 i = 0; i < path.len;) {
		u8 c = path.p[i];
		if (c >= 0xf0) {
			for (int k = 0; k < 4; k++, i++) {
				*o++ = '\\', *o++ = 'x';
				*o++ = hex[path.p[i] >> 4], *o++ = hex[path.p[i] & 15];
			}
		} else if (c < 0x20 || c > 0x7e) {
			u32 cp = c;
			if (c >= 0xe0) cp = (u32)(c & 15) << 12 | (u32)(path.p[i + 1] & 63) << 6 | (path.p[i + 2] & 63), i += 3;
			else if (c >= 0xc0) cp = (u32)(c & 31) << 6 | (path.p[i + 1] & 63), i += 2;
			else i++;
			*o++ = '\\', *o++ = 'u';
			for (int shift = 12; shift >= 0; shift -= 4) *o++ = hex[cp >> shift & 15];
		} else {
			if (c == quote || c == '\\') *o++ = '\\';
			*o++ = c, i++;
		}
	}
	out->len = (size_t)(o - out->p);
	return true;
}

// ------------------------------------------------------------------ modules

// Scans s->text, resolves every import and leaves literals and rewritten code in the session.
static int analyze(Session *s, Str dir, bool from_js, bool *ascii) {
	size_t n = s->text.len;
	if (n > MAX_TEXT) return BAIL_TEXT;
	if (!reserve(&s->text, n + 8)) return BAIL_MEMORY;
	u8 *t = s->text.p;
	memset(t + n, 0, 8);
	*ascii = is_ascii(t, n);
	if (!*ascii && !is_clean_utf8(t, n, from_js)) return BAIL_TEXT;
	TRY(scan_imports(s, t, n));
	Literal *literals = (Literal *)s->literals.p;
	size_t count = s->literals.len / sizeof(Literal), cursor = 0;
	s->code.len = 0;
	for (size_t i = 0; i < count; i++) {
		Literal *l = &literals[i];
		size_t len;
		TRY(resolve_spec(s, dir, t + l->start, l->end - l->start, &len, &l->package));
		TRY(intern(s, s->path, len, &l->target));
		if (!append(&s->code, t + cursor, l->start - cursor) || !emit_path(&s->code, module_at(s, l->target)->path, t[l->start - 1])) return BAIL_MEMORY;
		cursor = l->end;
	}
	if (count) {
		if (!append(&s->code, t + cursor, n - cursor) || !reserve(&s->code, s->code.len + 8)) return BAIL_MEMORY;
		memset(s->code.p + s->code.len, 0, 8);
		return has_pragma(s->code.p, s->code.len) ? OK : BAIL_PRAGMA;
	}
	return has_pragma(t, n) ? OK : BAIL_PRAGMA;
}

static int make_string(napi_env env, const u8 *p, size_t n, bool ascii, napi_value *out) {
	NAPI_TRY(ascii ? napi_create_string_latin1(env, (const char *)p, n, out) : napi_create_string_utf8(env, (const char *)p, n, out));
	return OK;
}

static int store_strings(Session *s, napi_env env, napi_value cache, u32 index, napi_value raw, bool ascii) {
	Str path = module_at(s, index)->path;
	napi_value id, code;
	TRY(make_string(env, path.p, path.len, is_ascii(path.p, path.len), &id));
	if (!raw) TRY(make_string(env, s->text.p, s->text.len, ascii, &raw));
	code = raw;
	if (s->literals.len) TRY(make_string(env, s->code.p, s->code.len, ascii, &code));
	NAPI_TRY(napi_set_element(env, cache, index * 3, id));
	NAPI_TRY(napi_set_element(env, cache, index * 3 + 1, raw));
	NAPI_TRY(napi_set_element(env, cache, index * 3 + 2, code));
	return OK;
}

// Analyzes s->text as module `index` and stores its edges and JS strings.
static int load_text(Session *s, napi_env env, napi_value cache, u32 index, napi_value raw) {
	bool ascii;
	Module *m = module_at(s, index);
	m->cached = false;
	TRY(analyze(s, (Str){m->path.p, m->dir_len}, raw != NULL, &ascii));
	m = module_at(s, index); // interning may have moved the array
	Literal *literals = (Literal *)s->literals.p;
	u32 count = (u32)(s->literals.len / sizeof(Literal)), bytes = count * (u32)sizeof(Edge);
	for (u32 i = 0; i < count; i++)
		if (literals[i].package) bytes += literals[i].end - literals[i].start;
	if (bytes > m->edge_cap) {
		// Capacity at least doubles, so a file edited all day wastes less than its final size.
		u32 cap = bytes > m->edge_cap * 2 ? bytes : m->edge_cap * 2;
		if (!(m->edges = alloc(s, cap))) return m->edge_cap = 0, BAIL_MEMORY;
		m->edge_cap = cap;
	}
	m->edge_count = count;
	u32 at = count * (u32)sizeof(Edge);
	for (u32 i = 0; i < count; i++) {
		u32 len = literals[i].package ? literals[i].end - literals[i].start : 0;
		m->edges[i] = (Edge){literals[i].target, at, len};
		memcpy((u8 *)m->edges + at, s->text.p + literals[i].start, len);
		at += len;
	}
	napi_handle_scope scope;
	NAPI_TRY(napi_open_handle_scope(env, &scope));
	int bail = store_strings(s, env, cache, index, raw, ascii);
	NAPI_TRY(napi_close_handle_scope(env, scope)); // Node aborts if a scope stays open
	return bail;
}

static int take_js_text(Session *s, napi_env env, napi_value value) {
	size_t n;
	NAPI_TRY(napi_get_value_string_utf8(env, value, NULL, 0, &n));
	if (n > MAX_TEXT) return BAIL_TEXT;
	s->text.len = 0;
	if (!reserve(&s->text, n + 8)) return BAIL_MEMORY;
	NAPI_TRY(napi_get_value_string_utf8(env, value, (char *)s->text.p, n + 1, &s->text.len));
	return OK;
}

static Stamp stamp_of(const struct kstat *st) {
	return (Stamp){st->st_dev, st->st_ino, st->st_size, st->st_mtime_s, st->st_mtime_ns, st->st_ctime_s, st->st_ctime_ns};
}
static bool same_stamp(const Stamp *a, const Stamp *b) {
	return a->dev == b->dev && a->ino == b->ino && a->size == b->size && a->mtime_s == b->mtime_s && a->mtime_ns == b->mtime_ns && a->ctime_s == b->ctime_s && a->ctime_ns == b->ctime_ns;
}

static int read_file(Session *s, const u8 *path, struct kstat *st) {
	long fd = sys_open((const char *)path);
	if (fd < 0) return BAIL_READ;
	int bail = OK;
	s->text.len = 0;
	if (sys_fstat(fd, st) || (st->st_mode & S_FMT) != S_REG) bail = BAIL_READ;
	else if (st->st_size > MAX_TEXT) bail = BAIL_TEXT;
	else if (!reserve(&s->text, (size_t)st->st_size + 16)) bail = BAIL_MEMORY;
	while (!bail) {
		if (s->text.cap - s->text.len < 16 && !reserve(&s->text, s->text.cap * 2)) { bail = BAIL_MEMORY; break; }
		long r = sys_read(fd, s->text.p + s->text.len, s->text.cap - s->text.len - 8);
		if (r < 0) bail = BAIL_READ;
		if (r <= 0) break;
		if ((s->text.len += (size_t)r) > MAX_TEXT) bail = BAIL_TEXT;
	}
	sys_close(fd);
	s->reads++;
	return bail;
}

// A package import can move without its importer changing, for example when a nearer
// node_modules directory appears. Check those edges again on every call.
static int packages_moved(Session *s, u32 index, bool *moved) {
	*moved = false;
	for (u32 i = 0; i < module_at(s, index)->edge_count; i++) {
		Module *m = module_at(s, index);
		Edge e = m->edges[i];
		if (!e.spec_len) continue;
		size_t len;
		TRY(resolve_package(s, (Str){m->path.p, m->dir_len}, (u8 *)m->edges + e.spec, e.spec_len, &len));
		Str was = module_at(s, e.target)->path;
		if (was.len != len || memcmp(was.p, s->path, len)) return *moved = true, OK;
	}
	return OK;
}

// Makes module `index` valid for the current call, reading its file only if needed.
static int ensure_ready(Session *s, napi_env env, napi_value cache, napi_value overlay_texts, u32 index) {
	Module *m = module_at(s, index);
	struct kstat st;
	if (m->ready == s->generation && (index != s->entry || s->entry_on_disk)) return OK;
	if (m->overlay == s->generation) {
		napi_value text;
		NAPI_TRY(napi_get_element(env, overlay_texts, m->overlay_index, &text));
		TRY(take_js_text(s, env, text));
		TRY(load_text(s, env, cache, index, text));
		module_at(s, index)->ready = s->generation;
		return OK;
	}
	s->stats++;
	if (sys_stat((const char *)m->path.p, &st) || (st.st_mode & S_FMT) != S_REG) return BAIL_READ;
	if (index == s->entry) return s->entry_on_disk = true, OK; // caller supplied the text
	Stamp stamp = stamp_of(&st);
	if (m->cached && same_stamp(&stamp, &m->stamp)) {
		bool moved;
		TRY(packages_moved(s, index, &moved));
		if (!moved) return module_at(s, index)->ready = s->generation, OK;
	}
	i64 started = now_ns();
	TRY(read_file(s, module_at(s, index)->path.p, &st));
	TRY(load_text(s, env, cache, index, NULL));
	m = module_at(s, index);
	m->stamp = stamp_of(&st);
	// A second edit in the same timestamp tick would be invisible, so a file that changed moments
	// before the read is not trusted yet and is read again next time.
	m->cached = started - (st.st_ctime_s * 1000000000 + st.st_ctime_ns) >= (i64)s->settle_ms * 1000000;
	m->ready = s->generation;
	return OK;
}

static bool is_plain_path(Session *s, const u8 *p, size_t n) {
	if (n < 1 || n >= PATH_LIMIT || p[0] != '/') return false;
	for (size_t i = 0; i < n; i++)
		if (p[i] == '\\' || p[i] == 0) return false;
	return normalize(p, n, s->path) == n && !memcmp(p, s->path, n) && is_clean_utf8(p, n, true);
}

static int js_path(Session *s, napi_env env, napi_value value, u32 *index) {
	size_t n;
	NAPI_TRY(napi_get_value_string_utf8(env, value, (char *)s->joined, PATH_LIMIT + 1, &n));
	if (!is_plain_path(s, s->joined, n)) return BAIL_ENTRY;
	return intern(s, s->path, n, index);
}

// Writes id, rawCode, code and importedIds of one module at out[at..at + 4).
static int emit_module(Session *s, napi_env env, napi_value cache, u32 index, napi_value out, u32 at) {
	Module *m = module_at(s, index);
	napi_value value, imports;
	for (u32 k = 0; k < 3; k++) {
		NAPI_TRY(napi_get_element(env, cache, index * 3 + k, &value));
		NAPI_TRY(napi_set_element(env, out, at + k, value));
	}
	NAPI_TRY(napi_create_array_with_length(env, m->edge_count, &imports));
	for (u32 k = 0; k < m->edge_count; k++) {
		NAPI_TRY(napi_get_element(env, cache, m->edges[k].target * 3, &value));
		NAPI_TRY(napi_set_element(env, imports, k, value));
	}
	NAPI_TRY(napi_set_element(env, out, at + 3, imports));
	return OK;
}

static int build_graph(Session *s, napi_env env, napi_value *argv, napi_value *out) {
	napi_value cache;
	u32 overlays, entry;
	if (!s->usable) return BAIL_ENTRY;
	NAPI_TRY(napi_get_reference_value(env, s->cache, &cache));
	s->generation++;
	TRY(js_path(s, env, argv[1], &entry));
	NAPI_TRY(napi_get_array_length(env, argv[3], &overlays));
	for (u32 i = 0; i < overlays; i++) {
		napi_value path;
		u32 index;
		NAPI_TRY(napi_get_element(env, argv[3], i, &path));
		TRY(js_path(s, env, path, &index));
		module_at(s, index)->overlay = s->generation;
		module_at(s, index)->overlay_index = i;
	}
	s->entry = entry;
	s->entry_on_disk = module_at(s, entry)->overlay == s->generation;
	TRY(take_js_text(s, env, argv[2]));
	TRY(load_text(s, env, cache, entry, argv[2]));
	module_at(s, entry)->ready = s->generation;

	s->stack.len = s->order.len = 0;
	if (!push_u32(&s->stack, entry)) return BAIL_MEMORY;
	while (s->stack.len) {
		s->stack.len -= sizeof(u32);
		u32 index = *(u32 *)(s->stack.p + s->stack.len);
		if (module_at(s, index)->seen == s->generation) continue;
		module_at(s, index)->seen = s->generation;
		if (!push_u32(&s->order, index)) return BAIL_MEMORY;
		for (u32 i = 0; i < module_at(s, index)->edge_count; i++) {
			u32 target = module_at(s, index)->edges[i].target;
			TRY(ensure_ready(s, env, cache, argv[4], target));
			if (!push_u32(&s->stack, target)) return BAIL_MEMORY;
		}
	}

	u32 count = (u32)(s->order.len / sizeof(u32));
	NAPI_TRY(napi_create_array_with_length(env, (size_t)count * 4, out));
	for (u32 i = 0; i < count; i++) {
		napi_handle_scope scope;
		NAPI_TRY(napi_open_handle_scope(env, &scope));
		int bail = emit_module(s, env, cache, ((u32 *)s->order.p)[i], *out, i * 4);
		NAPI_TRY(napi_close_handle_scope(env, scope));
		TRY(bail);
	}
	return OK;
}

static int list_imports(Session *s, napi_env env, napi_value *argv, napi_value *out) {
	u32 index;
	bool ascii;
	if (!s->usable) return BAIL_ENTRY;
	TRY(js_path(s, env, argv[1], &index));
	TRY(take_js_text(s, env, argv[2]));
	Module *m = module_at(s, index);
	int bail = analyze(s, (Str){m->path.p, m->dir_len}, true, &ascii);
	if (bail && bail != BAIL_PRAGMA) return bail; // resolving imports does not require a pragma
	Literal *l = (Literal *)s->literals.p;
	u32 count = (u32)(s->literals.len / sizeof(Literal));
	NAPI_TRY(napi_create_array_with_length(env, (size_t)count * 2, out));
	for (u32 i = 0; i < count; i++) {
		napi_value value;
		Str path = module_at(s, l[i].target)->path;
		TRY(make_string(env, s->text.p + l[i].start, l[i].end - l[i].start, false, &value));
		NAPI_TRY(napi_set_element(env, *out, i * 2, value));
		TRY(make_string(env, path.p, path.len, false, &value));
		NAPI_TRY(napi_set_element(env, *out, i * 2 + 1, value));
	}
	return OK;
}

// ---------------------------------------------------------------- N-API glue

static void close_session(napi_env env, void *data, void *hint) {
	(void)hint;
	Session *s = data;
	Buf *bufs[] = {&s->text, &s->code, &s->literals, &s->stack, &s->order, &s->modules, &s->table};
	if (s->cache) napi_delete_reference(env, s->cache);
	for (size_t i = 0; i < sizeof bufs / sizeof *bufs; i++)
		if (bufs[i]->p) unmap_pages(bufs[i]->p, bufs[i]->cap);
	for (Chunk *c = s->chunks, *next; c; c = next) {
		next = c->next;
		unmap_pages(c, c->cap);
	}
	unmap_pages(s, map_round(sizeof *s));
}

// Copies a JS string into the session with `\` converted to `/`.
static bool copy_js(Session *s, napi_env env, napi_value value, bool slashes, Str *out) {
	size_t n;
	if (napi_get_value_string_utf8(env, value, NULL, 0, &n) || n >= PATH_LIMIT) return false;
	if (!(out->p = alloc(s, n + 1)) || napi_get_value_string_utf8(env, value, (char *)out->p, n + 1, &n)) return false;
	out->len = (u32)n;
	for (size_t i = 0; i < n; i++) {
		if (out->p[i] == 0) return false;
		if (slashes && out->p[i] == '\\') out->p[i] = '/';
	}
	return is_clean_utf8(out->p, n, true);
}

static bool fill_session(Session *s, napi_env env, napi_value *argv) {
	napi_value value;
	if (napi_create_array_with_length(env, 0, &value) || napi_create_reference(env, value, 1, &s->cache)) return false;
	if (napi_get_array_length(env, argv[0], &s->remap_count) || napi_get_array_length(env, argv[2], &s->lib_count)) return false;
	s->remaps = alloc(s, (size_t)s->remap_count * sizeof(Remap));
	s->libs = alloc(s, (size_t)s->lib_count * sizeof(Str));
	if (!s->remaps || !s->libs || !copy_js(s, env, argv[3], false, &s->cwd) || !is_plain_path(s, s->cwd.p, s->cwd.len)) return false;
	for (u32 i = 0; i < s->remap_count; i++) {
		Remap *m = &s->remaps[i];
		if (napi_get_element(env, argv[0], i, &value) || !copy_js(s, env, value, false, &m->key)) return false;
		if (napi_get_element(env, argv[1], i, &value) || !copy_js(s, env, value, true, &m->value)) return false;
		size_t n = join(s, m->value, "", (Str){m->value.p, 0});
		if (!(m->root.p = alloc(s, n))) return false;
		memcpy(m->root.p, s->path, m->root.len = (u32)n);
	}
	for (u32 i = 0; i < s->lib_count; i++)
		if (napi_get_element(env, argv[2], i, &value) || !copy_js(s, env, value, false, &s->libs[i])) return false;
	for (u32 i = 0; i < s->lib_count; i++)
		for (u32 k = 0; k < s->libs[i].len; k++)
			if (s->libs[i].p[k] == '\\') return false;
	return true;
}

static napi_value js_open(napi_env env, napi_callback_info info) {
	napi_value argv[5], out = NULL;
	size_t argc = 5;
	Session *s = map_pages(map_round(sizeof *s));
	if (!s) return NULL;
	if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) || napi_create_external(env, s, close_session, NULL, &out)) {
		unmap_pages(s, map_round(sizeof *s));
		return NULL;
	}
	s->usable = argc == 5 && !napi_get_value_uint32(env, argv[4], &s->settle_ms) && fill_session(s, env, argv);
	return out;
}

static napi_value finish(napi_env env, int bail, napi_value value) {
	if (bail && napi_create_uint32(env, (u32)bail, &value)) return NULL;
	return value;
}

static napi_value js_graph(napi_env env, napi_callback_info info) {
	napi_value argv[5], out = NULL;
	size_t argc = 5;
	void *s;
	if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) || argc != 5 || napi_get_value_external(env, argv[0], &s)) return finish(env, BAIL_NAPI, NULL);
	return finish(env, build_graph(s, env, argv, &out), out);
}

static napi_value js_imports(napi_env env, napi_callback_info info) {
	napi_value argv[3], out = NULL;
	size_t argc = 3;
	void *s;
	if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) || argc != 3 || napi_get_value_external(env, argv[0], &s)) return finish(env, BAIL_NAPI, NULL);
	return finish(env, list_imports(s, env, argv, &out), out);
}

// [known modules, files read so far, stat calls so far, KiB mapped]
static napi_value js_stats(napi_env env, napi_callback_info info) {
	napi_value arg, out, value;
	size_t argc = 1;
	void *data;
	if (napi_get_cb_info(env, info, &argc, &arg, NULL, NULL) || napi_get_value_external(env, arg, &data)) return NULL;
	Session *s = data;
	size_t mapped = map_round(sizeof *s) + s->text.cap + s->code.cap + s->literals.cap + s->stack.cap + s->order.cap + s->modules.cap + s->table.cap;
	for (Chunk *c = s->chunks; c; c = c->next) mapped += c->cap;
	u32 numbers[] = {s->module_count, s->reads, s->stats, (u32)(mapped >> 10)};
	if (napi_create_array_with_length(env, 4, &out)) return NULL;
	for (u32 i = 0; i < 4; i++)
		if (napi_create_uint32(env, numbers[i], &value) || napi_set_element(env, out, i, value)) return NULL;
	return out;
}

#define EXPORT __attribute__((visibility("default")))
EXPORT int32_t node_api_module_get_api_version_v1(void) { return 8; }
EXPORT napi_value napi_register_module_v1(napi_env env, napi_value exports) {
	static const struct { char name[8]; } names[] = {{"open"}, {"graph"}, {"imports"}, {"stats"}};
	napi_callback calls[] = {js_open, js_graph, js_imports, js_stats};
	for (u32 i = 0; i < 4; i++) {
		napi_value fn;
		if (napi_create_function(env, names[i].name, (size_t)-1, calls[i], NULL, &fn) || napi_set_named_property(env, exports, names[i].name, fn)) return NULL;
	}
	return exports;
}
