/*
 * solgraph: a whole-project Solidity import graph for x86-64 Linux, as one Node-API addon.
 *
 * The addon links against nothing. It has no DT_NEEDED entry and no GLIBC_x.y version reference: the
 * kernel is reached through raw system calls, worker threads are borrowed from the host's own pool with
 * napi_create_async_work, and SHA-256 is the OpenSSL symbol that Node exports to addons. The build
 * machine's libc therefore cannot decide which Linux distributions can load the file.
 *
 * refresh() is a level-synchronous walk over the import graph. Reading, hashing, and scanning files is
 * independent per file and runs in parallel. Resolution and digests run on the calling thread, so the
 * result never depends on scheduling. The semantics are mirrored by src/reference.mjs, and the two are
 * compared byte for byte in the tests.
 */
typedef unsigned char u8;
typedef unsigned int u32;
typedef unsigned long u64;
typedef long i64;
#include <emmintrin.h>

/* ------------------------------------------------------------------ Node-API, declared by hand */
typedef struct napi_env__ *napi_env;
typedef struct napi_value__ *napi_value;
typedef struct napi_cbinfo__ *napi_cbinfo;
typedef struct napi_work__ *napi_work;
typedef napi_value (*napi_cb)(napi_env, napi_cbinfo);
extern int napi_create_function(napi_env, const char *, u64, napi_cb, void *, napi_value *);
extern int napi_set_named_property(napi_env, napi_value, const char *, napi_value);
extern int napi_get_cb_info(napi_env, napi_cbinfo, u64 *, napi_value *, napi_value *, void **);
extern int napi_get_typedarray_info(napi_env, napi_value, int *, u64 *, void **, napi_value *, u64 *);
extern int napi_create_arraybuffer(napi_env, u64, void **, napi_value *);
extern int napi_create_external(napi_env, void *, void (*)(napi_env, void *, void *), void *, napi_value *);
extern int napi_get_value_external(napi_env, napi_value, void **);
extern int napi_create_string_utf8(napi_env, const char *, u64, napi_value *);
extern int napi_create_async_work(napi_env, napi_value, napi_value, void (*)(napi_env, void *),
	void (*)(napi_env, int, void *), void *, napi_work *);
extern int napi_queue_async_work(napi_env, napi_work);
extern int napi_delete_async_work(napi_env, napi_work);
extern int napi_throw_error(napi_env, const char *, const char *);
/* OpenSSL's one-shot digest. Weak: hosts that do not export it get the JavaScript engine instead. */
extern u8 *SHA256(const u8 *, u64, u8 *) __attribute__((weak));

/* ------------------------------------------------------------------ kernel */
enum { SYS_read = 0, SYS_write = 1, SYS_close = 3, SYS_fstat = 5, SYS_mmap = 9, SYS_munmap = 11, SYS_sched_yield = 24, SYS_getpid = 39,
	SYS_kill = 62, SYS_readlink = 89, SYS_futex = 202, SYS_getdents64 = 217, SYS_clock_gettime = 228, SYS_openat = 257,
	SYS_newfstatat = 262 };
enum { ENOENT = 2, EINTR = 4, ENOTDIR = 20, EISDIR = 21, EINVAL = 22, EFBIG = 27, ENAMETOOLONG = 36, ELOOP = 40 };
enum { MAX_FILE = 0x7fffffff };
enum { AT_FDCWD = -100, O_NONBLOCK = 04000, O_NOCTTY = 0400, O_DIRECTORY = 0200000, O_CLOEXEC = 02000000 };
enum { S_IFMT = 0170000, S_IFDIR = 0040000, S_IFREG = 0100000 };
enum { DT_UNKNOWN = 0, DT_DIR = 4, DT_REG = 8, DT_LNK = 10 };
typedef struct { u64 dev, ino, nlink; u32 mode, uid, gid, pad; u64 rdev; i64 size, blksize, blocks;
	i64 atime, atimens, mtime, mtimens, ctime, ctimens, unused[3]; } KStat;

static inline i64 sys(i64 n, i64 a, i64 b, i64 c, i64 d, i64 e, i64 f)
{
	register i64 r10 __asm__("r10") = d;
	register i64 r8 __asm__("r8") = e;
	register i64 r9 __asm__("r9") = f;
	i64 ret;
	__asm__ volatile("syscall" : "=a"(ret) : "a"(n), "D"(a), "S"(b), "d"(c), "r"(r10), "r"(r8), "r"(r9)
		: "rcx", "r11", "memory");
	return ret;
}
#define SYS(n, a, b, c) sys(SYS_##n, (i64)(a), (i64)(b), (i64)(c), 0, 0, 0)

/* GCC and Clang may emit calls to these even in freestanding code. */
__attribute__((visibility("hidden"))) void *memcpy(void *restrict d, const void *restrict s, u64 n)
{
	void *ret = d;
	if (n >= 16 && n <= 1024) {
		__m128i_u *to = d;
		const __m128i_u *at = s;
		u64 blocks = (n - 1) / 16;
		__m128i tail = _mm_loadu_si128((const __m128i_u *)((const u8 *)s + n - 16));
		for (u64 i = 0; i < blocks; i++) _mm_storeu_si128(to + i, _mm_loadu_si128(at + i));
		_mm_storeu_si128((__m128i_u *)((u8 *)d + n - 16), tail);
		return ret;
	}
	__asm__ volatile("rep movsb" : "+D"(d), "+S"(s), "+c"(n) : : "memory");
	return ret;
}
__attribute__((visibility("hidden"))) void *memset(void *d, int c, u64 n)
{
	void *ret = d;
	__asm__ volatile("rep stosb" : "+D"(d), "+c"(n) : "a"(c) : "memory");
	return ret;
}
static int cmp(const u8 *a, const u8 *b, u64 n)
{
	for (u64 i = 0; i < n; i++)
		if (a[i] != b[i]) return a[i] < b[i] ? -1 : 1;
	return 0;
}

static int equal(const u8 *a, const u8 *b, u64 n)
{
	u64 x, y;
	for (; n >= 8; a += 8, b += 8, n -= 8) {
		__builtin_memcpy(&x, a, 8), __builtin_memcpy(&y, b, 8);
		if (x != y) return 0;
	}
	while (n--) if (*a++ != *b++) return 0;
	return 1;
}

/* ------------------------------------------------------------------ memory */
typedef struct Chunk { struct Chunk *next; u64 size; } Chunk;
typedef struct { Chunk *chunks; u8 *at, *end; u64 total; } Arena;

/* Like V8, the addon treats a failed mmap as fatal: there is no state left to report it with. */
static void *map(u64 size)
{
	i64 p = sys(SYS_mmap, 0, (i64)size, 3, 0x22, -1, 0);
	if (p < 0 && p > -4096) {
		SYS(write, 2, "solgraph: out of memory\n", 24);
		SYS(kill, SYS(getpid, 0, 0, 0), 6, 0);
	}
	return (void *)p;
}
static void *alloc(Arena *a, u64 n)
{
	n = (n + 7) & ~7ul;
#ifdef SOLGRAPH_GUARD
	/* Test build: every allocation ends at an unmapped page, so an overrun faults at once. */
	u64 pages = (n + 4095) & ~4095ul;
	u8 *guarded = map(pages + 4096 + 4096);
	SYS(munmap, guarded + 4096 + pages, 4096, 0);
	Chunk *own = (Chunk *)guarded;
	own->next = a->chunks, own->size = pages + 4096, a->chunks = own, a->total += n;
	return guarded + 4096 + pages - n;
#endif
	if (!a->at || (u64)(a->end - a->at) < n) {
		u64 size = n + sizeof(Chunk) > 1 << 20 ? n + sizeof(Chunk) : 1 << 20;
		size = (size + 4095) & ~4095ul;
		Chunk *c = map(size);
		c->next = a->chunks, c->size = size, a->chunks = c;
		a->at = (u8 *)(c + 1), a->end = (u8 *)c + size;
	}
	void *p = a->at;
	a->at += n, a->total += n;
	return p;
}
static void release(Arena *a)
{
	for (Chunk *c = a->chunks, *next; c; c = next) next = c->next, SYS(munmap, c, c->size, 0);
	*a = (Arena){0};
}
/* Growable array of T in an arena. Growth leaves the old copy behind until the arena is released. */
#define PUSH(arena, v, n, cap, item) do { \
	if ((n) == (cap)) { \
		u32 grown_ = (cap) ? (cap) * 2 : 64; \
		void *new_ = alloc(arena, (u64)grown_ * sizeof *(v)); \
		if (n) memcpy(new_, v, (u64)(n) * sizeof *(v)); \
		(v) = new_, (cap) = grown_; \
	} \
	(v)[(n)++] = (item); \
} while (0)

/* ------------------------------------------------------------------ strings and paths */
typedef struct { const u8 *p; u32 n; } Str;
#define LIT(s) ((Str){(const u8 *)(s), sizeof(s) - 1})
enum { PATH_CAP = 4096 };
/* A path under construction. `n` past the capacity marks an overlong path, which fails closed. */
typedef struct { u8 b[PATH_CAP + 1]; u32 n; } Path;

static int same(Str a, Str b) { return a.n == b.n && equal(a.p, b.p, a.n); }
static int starts(Str s, Str prefix) { return s.n >= prefix.n && equal(s.p, prefix.p, prefix.n); }
static Str from(Str s, u32 i) { return (Str){s.p + i, s.n - i}; }
static Str dup(Arena *a, Str s)
{
	u8 *p = alloc(a, s.n + 1);
	memcpy(p, s.p, s.n);
	p[s.n] = 0;
	return (Str){p, s.n};
}
static u64 hash(Str s)
{
	u64 h = 0x9e3779b97f4a7c15ul ^ s.n;
	u32 i = 0;
	for (; i + 8 <= s.n; i += 8) {
		u64 w;
		__builtin_memcpy(&w, s.p + i, 8);
		h = (h ^ w) * 0xff51afd7ed558ccdul, h ^= h >> 32;
	}
	for (; i < s.n; i++) h = (h ^ s.p[i]) * 0x100000001b3ul;
	return h ^ h >> 29;
}
static void add(Path *p, Str s)
{
	if (p->n + (u64)s.n > PATH_CAP) { p->n = PATH_CAP + 1; return; }
	memcpy(p->b + p->n, s.p, s.n);
	p->n += s.n;
}
static Str str(const Path *p) { return (Str){p->b, p->n}; }
static int fits(Path *p) { return p->n <= PATH_CAP ? (p->b[p->n] = 0, 1) : 0; }
static Str parent(Str s)
{
	while (s.n && s.p[s.n - 1] != '/') s.n--;
	if (s.n > 1) s.n--;
	return s;
}
/* Appends the components of `rel` to the normalized absolute path `out`. `..` above "/" stays at "/". */
static void join(Path *out, Str rel, int slashes)
{
	for (u32 i = 0; i < rel.n;) {
		u32 j = i;
		while (j < rel.n && rel.p[j] != '/' && !(slashes && rel.p[j] == '\\')) j++;
		Str part = {rel.p + i, j - i};
		i = j + 1;
		if (!part.n || same(part, LIT("."))) continue;
		if (same(part, LIT(".."))) {
			if (out->n <= PATH_CAP) out->n = parent(str(out)).n;
			continue;
		}
		if (out->n > 1) add(out, LIT("/"));
		add(out, part);
	}
}
static void normalize(Path *out, Str absolute, int slashes)
{
	out->n = 0;
	add(out, LIT("/"));
	join(out, absolute, slashes);
}
static int inside(Str path, Str root)
{
	return same(path, root) || root.n == 1 || (starts(path, root) && path.p[root.n] == '/');
}

/* ------------------------------------------------------------------ graph */
enum { FACT_UNKNOWN, FACT_FILE, FACT_DIR, FACT_NONE };
/* What the filesystem said about a path during the current refresh. */
typedef struct { Str key, real; u64 hash; u32 gen; u8 type; int err; } Fact;
typedef struct { u32 at; Str spec; u8 bad; } Import;
typedef struct { u64 dev, ino; i64 size, mtime, ctime; } Sig;
typedef struct {
	Str path;
	u64 hash;
	Sig sig;
	Import *imports;
	u32 *targets; /* per import: a file index, or FAILED | reason */
	u32 count, order, low, scc;
	u32 gen, changed, sealed; /* refresh numbers: last visit, last change of content or targets, last digest */
	int err; /* errno of the last attempt to read the file, 0 if it is loaded */
	u8 loaded, racy, reread, on_stack, complete, lexical;
	u8 content[32], digest[32];
} File;
typedef struct { Str prefix, target; } Remap;
#define FAILED 0x80000000u
enum { BAD_NONE, BAD_UNRESOLVED, BAD_UNREADABLE, BAD_ESCAPE, BAD_STATEMENT, BAD_SPECIFIER, BAD_ENTRY };
enum { MODE_RUST, MODE_JS };
enum { MAX_WORKERS = 8, FAN_OUT = 24 };
typedef struct { Arena keep; u8 *buf; u64 cap; u64 bytes; u32 reads; } Worker;
typedef struct Graph {
	Arena keep, temp; /* `keep` lives as long as the handle, `temp` as long as one refresh */
	Str root;
	int mode;
	u32 threads;
	Remap *remaps;
	Str *libs;
	u32 nremaps, nlibs, gen;
	File **files;
	u32 nfiles, cfiles;
	u32 *slots, nslots;
	Fact **facts, **fact_slots;
	u32 nfacts, cfacts, nfact_slots;
	i64 now;
	Worker workers[MAX_WORKERS];
	struct Job *job;
	u8 *pre; /* digest preimage */
	u64 npre, cpre;
} Graph;

static File *intern(Graph *g, Str path)
{
	u64 h = hash(path);
	if (g->nfiles * 2 >= g->nslots) {
		u32 grown = g->nslots ? g->nslots * 2 : 1024;
		u32 *slots = alloc(&g->keep, grown * 4ul);
		memset(slots, 0, grown * 4ul);
		for (u32 i = 0; i < g->nfiles; i++) {
			u32 s = (u32)g->files[i]->hash & (grown - 1);
			while (slots[s]) s = (s + 1) & (grown - 1);
			slots[s] = i + 1;
		}
		g->slots = slots, g->nslots = grown;
	}
	u32 s = (u32)h & (g->nslots - 1);
	for (; g->slots[s]; s = (s + 1) & (g->nslots - 1)) {
		File *f = g->files[g->slots[s] - 1];
		if (f->hash == h && same(f->path, path)) return f;
	}
	File *f = alloc(&g->keep, sizeof *f);
	memset(f, 0, sizeof *f);
	f->path = dup(&g->keep, path), f->hash = h;
	PUSH(&g->keep, g->files, g->nfiles, g->cfiles, f);
	g->slots[s] = g->nfiles;
	f->order = g->nfiles - 1;
	return f;
}

static Fact *fact(Graph *g, Str key)
{
	u64 h = hash(key);
	if (g->nfacts * 2 >= g->nfact_slots) {
		u32 grown = g->nfact_slots ? g->nfact_slots * 2 : 1024;
		Fact **slots = alloc(&g->keep, grown * 8ul);
		memset(slots, 0, grown * 8ul);
		for (u32 i = 0; i < g->nfacts; i++) {
			u32 s = (u32)g->facts[i]->hash & (grown - 1);
			while (slots[s]) s = (s + 1) & (grown - 1);
			slots[s] = g->facts[i];
		}
		g->fact_slots = slots, g->nfact_slots = grown;
	}
	u32 s = (u32)h & (g->nfact_slots - 1);
	for (; g->fact_slots[s]; s = (s + 1) & (g->nfact_slots - 1)) {
		Fact *f = g->fact_slots[s];
		if (f->hash != h || !same(f->key, key)) continue;
		/* A new refresh forgets every answer, because any path may have appeared or vanished. */
		if (f->gen != g->gen) f->gen = g->gen, f->type = FACT_UNKNOWN, f->real = (Str){0}, f->err = 0;
		return f;
	}
	Fact *f = alloc(&g->keep, sizeof *f);
	memset(f, 0, sizeof *f);
	f->key = dup(&g->keep, key), f->hash = h, f->gen = g->gen;
	PUSH(&g->keep, g->facts, g->nfacts, g->cfacts, f);
	g->fact_slots[s] = f;
	return f;
}

/* ------------------------------------------------------------------ Solidity import scanner */
typedef struct { Arena *arena; Import *v; u32 n, cap; } Imports;

static int is_word(u8 c)
{
	return (u8)((c | 32) - 'a') < 26 || (u8)(c - '0') < 10 || c == '_' || c == '$';
}
/* Returns the offset past a comment or string starting at `i`, or `i` if neither starts there. */
static u64 skip(const u8 *s, u64 n, u64 i)
{
	u8 c = s[i];
	if (c == '"' || c == '\'') {
		for (i++; i < n; i++) {
			if (s[i] == '\\') i += i + 2 < n && s[i + 1] == '\r' && s[i + 2] == '\n' ? 2 : 1;
			else if (s[i] == c) return i + 1;
			else if (s[i] == '\n' || s[i] == '\r') return i;
		}
		return n;
	}
	if (c != '/' || i + 1 >= n || (s[i + 1] != '/' && s[i + 1] != '*')) return i;
	int block = s[i + 1] == '*';
	for (i += 2; i < n;) {
		if (i + 16 <= n) {
			__m128i v = _mm_loadu_si128((const __m128i *)(s + i));
			__m128i hit = block ? _mm_cmpeq_epi8(v, _mm_set1_epi8('*'))
				: _mm_or_si128(_mm_cmpeq_epi8(v, _mm_set1_epi8('\n')), _mm_cmpeq_epi8(v, _mm_set1_epi8('\r')));
			u32 mask = (u32)_mm_movemask_epi8(hit);
			if (!mask) { i += 16; continue; }
			i += (u32)__builtin_ctz(mask);
		}
		if (block ? s[i] == '*' && i + 1 < n && s[i + 1] == '/' : s[i] == '\n' || s[i] == '\r') return block ? i + 2 : i;
		i++;
	}
	return n;
}
static int hex(u8 c) { return (u8)(c - '0') < 10 ? c - '0' : (u8)((c | 32) - 'a') < 6 ? (c | 32) - 'a' + 10 : -1; }
/* Decodes a Solidity string literal body. Returns 0 for an escape that solc rejects. */
static int decode(Arena *a, Str raw, Str *out)
{
	u8 *d = alloc(a, raw.n + 1ul);
	u32 n = 0;
	for (u32 i = 0; i < raw.n;) {
		if (raw.p[i] != '\\') { d[n++] = raw.p[i++]; continue; }
		if (i + 1 >= raw.n) return 0;
		u8 c = raw.p[i + 1];
		i += 2;
		if (c == '\n') continue;
		if (c == '\r') { i += i < raw.n && raw.p[i] == '\n'; continue; }
		if (c == 'x' || c == 'u') {
			u32 digits = c == 'x' ? 2 : 4, code = 0;
			if (raw.n - i < digits) return 0;
			for (u32 k = 0; k < digits; k++, i++) {
				int h = hex(raw.p[i]);
				if (h < 0) return 0;
				code = code << 4 | (u32)h;
			}
			if (c == 'x' || code < 0x80) d[n++] = (u8)code;
			else if (code < 0x800) d[n++] = (u8)(0xc0 | code >> 6), d[n++] = (u8)(0x80 | (code & 63));
			else d[n++] = (u8)(0xe0 | code >> 12), d[n++] = (u8)(0x80 | (code >> 6 & 63)), d[n++] = (u8)(0x80 | (code & 63));
			continue;
		}
		if (c == 'n') c = '\n';
		else if (c == 'r') c = '\r';
		else if (c == 't') c = '\t';
		else if (c != '\\' && c != '\'' && c != '"') return 0;
		d[n++] = c;
	}
	*out = (Str){d, n};
	return 1;
}
/* Parses one import statement. `i` is past the keyword. The first string literal is the path. */
static u64 statement(Imports *out, const u8 *s, u64 n, u64 i, u64 keyword)
{
	Import found = {(u32)keyword, {0}, BAD_STATEMENT};
	while (i < n && s[i] != ';') {
		if (s[i] != '"' && s[i] != '\'') {
			u64 next = skip(s, n, i);
			i = next == i ? i + 1 : next;
			continue;
		}
		u64 end = skip(s, n, i);
		found.at = (u32)i;
		if (end - i >= 2 && s[end - 1] == s[i]) {
			Str raw = {s + i + 1, (u32)(end - i - 2)};
			found.bad = decode(out->arena, raw, &found.spec) ? BAD_NONE : BAD_SPECIFIER;
			for (u32 k = 0; k < found.spec.n; k++) if (!found.spec.p[k]) found.bad = BAD_SPECIFIER;
			if (!found.spec.n || found.spec.n > PATH_CAP) found.bad = BAD_SPECIFIER;
		}
		i = end;
		break;
	}
	PUSH(out->arena, out->v, out->n, out->cap, found);
	return i;
}
/*
 * `import` is a statement only outside braces. Inside a body the word can still occur as a Yul
 * identifier. Bodies are most of every file, and there only braces, quotes, and comments matter.
 */
static void scan(Imports *out, const u8 *s, u64 n)
{
	u64 i = 0;
	i64 depth = 0;
	const __m128i open = _mm_set1_epi8('{'), close = _mm_set1_epi8('}'), quote = _mm_set1_epi8('"'),
		apostrophe = _mm_set1_epi8('\''), slash = _mm_set1_epi8('/');
	while (i < n) {
		if (depth > 0 && i + 16 <= n) {
			__m128i v = _mm_loadu_si128((const __m128i *)(s + i));
			__m128i hit = _mm_or_si128(_mm_or_si128(_mm_cmpeq_epi8(v, open), _mm_cmpeq_epi8(v, close)),
				_mm_or_si128(_mm_or_si128(_mm_cmpeq_epi8(v, quote), _mm_cmpeq_epi8(v, apostrophe)), _mm_cmpeq_epi8(v, slash)));
			u32 mask = (u32)_mm_movemask_epi8(hit);
			if (!mask) { i += 16; continue; }
			i += (u32)__builtin_ctz(mask);
		}
		u8 c = s[i];
		if (c == '{') { depth++, i++; continue; }
		if (c == '}') { depth -= depth > 0, i++; continue; }
		u64 next = skip(s, n, i);
		if (next != i) { i = next; continue; }
		if (depth || !is_word(c)) { i++; continue; }
		u64 start = i;
		while (i < n && is_word(s[i])) i++;
		if (i - start == 6 && equal(s + start, (const u8 *)"import", 6)) i = statement(out, s, n, i, start);
	}
}

/* ------------------------------------------------------------------ loading files, in parallel */
static Sig sig_of(const KStat *st)
{
	return (Sig){st->dev, st->ino, st->size, st->mtime * 1000000000 + st->mtimens, st->ctime * 1000000000 + st->ctimens};
}
/*
 * A file that changed just before it was read may change again within the same timestamp tick, so its
 * signature proves nothing yet. ctime cannot be set from user space, which covers restored mtimes.
 */
static int is_racy(Graph *g, Sig s)
{
	i64 newest = s.mtime > s.ctime ? s.mtime : s.ctime;
	return g->now - newest < (s.ctime % 1000000000 ? 50000000 : 2000000000);
}
static void lose(Graph *g, File *f, i64 err)
{
	if (f->loaded || f->err != (int)-err || !f->changed) f->changed = g->gen;
	f->loaded = 0, f->err = (int)-err;
}
/* Reads to the end of the file into the worker's buffer. Returns the length or a negative errno. */
static i64 slurp(Worker *w, i64 fd, u64 expected)
{
	u64 n = 0, need = expected + 1;
	for (;;) {
		if (w->cap < need) {
			u64 cap = (need + need / 2 + 65535) & ~4095ul;
			u8 *buf = map(cap);
			memcpy(buf, w->buf, n);
			if (w->buf) SYS(munmap, w->buf, w->cap, 0);
			w->buf = buf, w->cap = cap;
		}
		i64 r = SYS(read, fd, w->buf + n, w->cap - n);
		if (r == -EINTR) continue;
		if (r <= 0) return r ? r : (i64)n;
		n += (u64)r;
		if (n > MAX_FILE) return -EFBIG;
		if (n == w->cap) need = n + 1;
	}
}
static void load(Graph *g, File *f, Worker *w)
{
	KStat st, after;
	f->reread = 0;
	if (f->loaded && !f->racy && !sys(SYS_newfstatat, AT_FDCWD, (i64)f->path.p, (i64)&st, 0, 0, 0)) {
		Sig now = sig_of(&st);
		if (equal((u8 *)&now, (u8 *)&f->sig, sizeof now)) return;
	}
	f->reread = 1;
	i64 fd = sys(SYS_openat, AT_FDCWD, (i64)f->path.p, O_NONBLOCK | O_NOCTTY | O_CLOEXEC, 0, 0, 0);
	if (fd < 0) { lose(g, f, fd); return; }
	i64 n = SYS(fstat, fd, &st, 0);
	u32 kind = st.mode & S_IFMT;
	if (!n && kind != S_IFREG) n = kind == S_IFDIR ? -EISDIR : -EINVAL;
	if (!n) n = (u64)st.size > MAX_FILE ? -EFBIG : slurp(w, fd, (u64)st.size);
	i64 again = n < 0 ? n : SYS(fstat, fd, &after, 0);
	SYS(close, fd, 0, 0);
	if (n < 0) { lose(g, f, n); return; }
	f->sig = sig_of(&st);
	Sig end = again ? (Sig){0} : sig_of(&after);
	f->racy = n != st.size || !equal((u8 *)&end, (u8 *)&f->sig, sizeof end) || is_racy(g, f->sig);
	w->bytes += (u64)n, w->reads++;
	u8 content[32];
	SHA256(w->buf, (u64)n, content);
	if (f->loaded && equal(content, f->content, 32)) return;
	Imports found = {&w->keep, 0, 0, 0};
	scan(&found, w->buf, (u64)n);
	memcpy(f->content, content, 32);
	f->imports = found.v, f->count = found.n, f->targets = 0;
	f->loaded = 1, f->err = 0, f->changed = g->gen;
}

/*
 * One job per refresh. Host pool threads that arrive while levels are being processed help; threads that
 * arrive late find `closed` set and leave, so a saturated pool only costs speed. `ticket` and `bound` both
 * carry the level number, which stops a slow helper from claiming an item of a level it has not seen.
 */
enum { FUTEX_WAIT_PRIVATE = 128, FUTEX_WAKE_PRIVATE = 129 };
typedef struct Job {
	Graph *g;
	File **list;
	u64 ticket, bound; /* level << 32 | index, level << 32 | count */
	u32 level, done, closed, active, joined, refs;
} Job;

static int claim(Job *j, u32 *index)
{
	u64 bound = __atomic_load_n(&j->bound, __ATOMIC_ACQUIRE);
	if ((u32)__atomic_load_n(&j->ticket, __ATOMIC_RELAXED) >= (u32)bound) return 0;
	u64 ticket = __atomic_fetch_add(&j->ticket, 1, __ATOMIC_ACQ_REL);
	bound = __atomic_load_n(&j->bound, __ATOMIC_ACQUIRE);
	*index = (u32)ticket;
	return ticket >> 32 == bound >> 32 && (u32)ticket < (u32)bound;
}
static void drain(Job *j, Worker *w)
{
	for (u32 i; claim(j, &i);) {
		load(j->g, j->list[i], w);
		if (__atomic_add_fetch(&j->done, 1, __ATOMIC_ACQ_REL) == (u32)__atomic_load_n(&j->bound, __ATOMIC_RELAXED))
			SYS(futex, &j->done, FUTEX_WAKE_PRIVATE, 1);
	}
}
static void help(Job *j)
{
	__atomic_add_fetch(&j->active, 1, __ATOMIC_SEQ_CST);
	if (!__atomic_load_n(&j->closed, __ATOMIC_SEQ_CST)) {
		Worker *w = &j->g->workers[1 + __atomic_fetch_add(&j->joined, 1, __ATOMIC_RELAXED)];
		while (!__atomic_load_n(&j->closed, __ATOMIC_ACQUIRE)) {
			u32 level = __atomic_load_n(&j->level, __ATOMIC_ACQUIRE);
			drain(j, w);
			for (u32 spin = 0; spin < 2000 && __atomic_load_n(&j->level, __ATOMIC_RELAXED) == level; spin++) _mm_pause();
			SYS(futex, &j->level, FUTEX_WAIT_PRIVATE, level);
		}
	}
	__atomic_sub_fetch(&j->active, 1, __ATOMIC_SEQ_CST);
}
static void load_all(Graph *g, File **list, u32 n)
{
	Job *j = g->job;
	if (!j || n < FAN_OUT) {
		for (u32 i = 0; i < n; i++) load(g, list[i], &g->workers[0]);
		return;
	}
	u64 level = (u64)j->level + 1;
	j->list = list;
	__atomic_store_n(&j->done, 0, __ATOMIC_RELAXED);
	__atomic_store_n(&j->bound, level << 32 | n, __ATOMIC_RELEASE);
	__atomic_store_n(&j->ticket, level << 32, __ATOMIC_RELEASE);
	__atomic_store_n(&j->level, (u32)level, __ATOMIC_RELEASE);
	SYS(futex, &j->level, FUTEX_WAKE_PRIVATE, MAX_WORKERS);
	drain(j, &g->workers[0]);
	for (u32 done, spin = 0; (done = __atomic_load_n(&j->done, __ATOMIC_ACQUIRE)) < n; spin++) {
		if (spin < 2000) _mm_pause();
		else SYS(futex, &j->done, FUTEX_WAIT_PRIVATE, done);
	}
}

/* ------------------------------------------------------------------ resolution, on the calling thread */
static u8 type_of(Graph *g, Str path)
{
	Fact *f = fact(g, path);
	if (f->type == FACT_UNKNOWN) {
		KStat st;
		i64 r = sys(SYS_newfstatat, AT_FDCWD, (i64)f->key.p, (i64)&st, 0, 0, 0);
		f->type = r ? FACT_NONE : (st.mode & S_IFMT) == S_IFREG ? FACT_FILE : (st.mode & S_IFMT) == S_IFDIR ? FACT_DIR : FACT_NONE;
	}
	return f->type;
}
/* realpath(3) with every intermediate answer remembered. Returns 0 or an errno. */
static int real(Graph *g, Str path, Path *out, u32 budget)
{
	out->n = 0;
	add(out, LIT("/"));
	for (u32 i = 0; i < path.n;) {
		u32 j = i;
		while (j < path.n && path.p[j] != '/') j++;
		Str part = {path.p + i, j - i};
		i = j + 1;
		if (!part.n || same(part, LIT("."))) continue;
		if (same(part, LIT(".."))) { out->n = parent(str(out)).n; continue; }
		if (out->n > 1) add(out, LIT("/"));
		add(out, part);
		if (!fits(out)) return ENAMETOOLONG;
		Fact *f = fact(g, str(out));
		if (!f->real.p && !f->err) {
			u8 link[PATH_CAP];
			i64 r = SYS(readlink, f->key.p, link, PATH_CAP);
			if (r == -EINVAL) f->real = f->key;
			else if (r < 0) f->err = (int)-r;
			else {
				Path joined, resolved;
				joined.n = 0;
				if (link[0] != '/') add(&joined, parent(str(out))), add(&joined, LIT("/"));
				add(&joined, (Str){link, (u32)r});
				f->err = !budget ? ELOOP : !fits(&joined) ? ENAMETOOLONG : real(g, str(&joined), &resolved, budget - 1);
				if (!f->err) f->real = dup(&g->keep, str(&resolved));
			}
		}
		if (f->err) return f->err;
		out->n = 0;
		add(out, f->real);
	}
	return fits(out) ? 0 : ENAMETOOLONG;
}
/* A remapped path may be missing, but its existing part must not leave the target through a symlink. */
static int escapes(Graph *g, Str root, Str path)
{
	Path base, at;
	int err = real(g, root, &base, 40);
	if (err) return err != ENOENT;
	for (; path.n > root.n; path = parent(path)) {
		err = real(g, path, &at, 40);
		if (!err) return !inside(str(&at), str(&base));
		/* A dangling link is not a missing file: creating its target later would escape. */
		u8 link[1];
		at.n = 0, add(&at, path);
		if (err != ENOENT || !fits(&at) || SYS(readlink, at.b, link, 1) >= 0) return 1;
	}
	return 0;
}
static int is_file(Graph *g, Path *p) { return fits(p) && type_of(g, str(p)) == FACT_FILE; }
static int in_node_modules(Graph *g, Str dir, Str spec, Path *out)
{
	for (;; dir = parent(dir)) {
		out->n = 0;
		if (dir.n > 1) add(out, dir);
		add(out, LIT("/node_modules"));
		if (fits(out) && type_of(g, str(out)) == FACT_DIR) {
			add(out, LIT("/")), add(out, spec);
			if (is_file(g, out)) return 1;
		}
		if (dir.n <= 1) return 0;
	}
}
static int relative(Str s)
{
	return s.p[0] == '.' && (s.n == 1 || s.p[1] == '/' || (s.p[1] == '.' && (s.n == 2 || s.p[2] == '/')));
}
/* Resolves one specifier to an absolute path. Returns a BAD_* reason. `pure` stays set if no probe was needed. */
static int resolve(Graph *g, Str importer, Str spec, Path *out, int *pure)
{
	int js = g->mode == MODE_JS;
	Str dir = parent(importer);
	if (!js && relative(spec)) goto local;
	for (u32 i = 0; i < g->nremaps; i++) { /* sorted longest prefix first, stable */
		Remap m = g->remaps[i];
		if (!starts(spec, m.prefix)) continue;
		Str rest = from(spec, m.prefix.n);
		Path base;
		normalize(&base, m.target, js);
		if (js) {
			Path whole;
			whole.n = 0;
			add(&whole, m.target), add(&whole, rest);
			if (!fits(&whole)) return BAD_SPECIFIER;
			normalize(out, str(&whole), 1);
			if (inside(str(out), str(&base))) return BAD_NONE;
			u8 last = m.target.p[m.target.n - 1];
			int directory = last == '/' || last == '\\' || (rest.n && (rest.p[0] == '/' || rest.p[0] == '\\'));
			return !directory && starts(str(out), str(&base)) ? BAD_NONE : BAD_ESCAPE;
		}
		while (rest.n && (rest.p[0] == '/' || rest.p[0] == '\\')) rest = from(rest, 1);
		*out = base;
		u32 floor = 0;
		for (u32 a = 0; a < rest.n;) {
			u32 b = a;
			while (b < rest.n && rest.p[b] != '/') b++;
			Str part = {rest.p + a, b - a};
			a = b + 1;
			if (!part.n || same(part, LIT("."))) continue;
			if (!same(part, LIT(".."))) floor++;
			else if (!floor--) return BAD_ESCAPE;
		}
		join(out, rest, 0);
		if (!fits(out)) return BAD_SPECIFIER;
		*pure = 0;
		return escapes(g, str(&base), str(out)) ? BAD_ESCAPE : BAD_NONE;
	}
	if (js && spec.p[0] == '.') {
	local:
		out->n = 0;
		add(out, dir), join(out, spec, js);
		return fits(out) ? BAD_NONE : BAD_SPECIFIER;
	}
	*pure = 0;
	Path found;
	if (spec.p[0] == '/') {
		found.n = 0, add(&found, spec);
		if (!is_file(g, &found)) return BAD_UNRESOLVED;
	} else if (!in_node_modules(g, dir, spec, &found)) {
		for (u32 i = 0;; i++) {
			if (i == g->nlibs) return BAD_UNRESOLVED;
			found.n = 0, add(&found, g->libs[i]), add(&found, LIT("/")), add(&found, spec);
			if (is_file(g, &found)) break;
			if (!js && in_node_modules(g, g->libs[i], spec, &found)) break;
		}
	}
	if (js) normalize(out, str(&found), 1);
	else if (real(g, str(&found), out, 40)) return BAD_UNRESOLVED;
	return fits(out) ? BAD_NONE : BAD_SPECIFIER;
}

/* ------------------------------------------------------------------ closure digests */
static void put(Graph *g, const void *p, u64 n)
{
	if (g->npre + n > g->cpre) {
		u64 cap = (g->npre + n) * 2 + 4096;
		u8 *grown = alloc(&g->temp, cap);
		if (g->npre) memcpy(grown, g->pre, g->npre);
		g->pre = grown, g->cpre = cap;
	}
	memcpy(g->pre + g->npre, p, n);
	g->npre += n;
}
static void put_str(Graph *g, Str s) { put(g, &s.n, 4), put(g, s.p, s.n); }
/* Paths enter a digest relative to the project root, so another checkout location gives the same digest. */
static void put_path(Graph *g, Str path)
{
	Str base = g->root;
	u32 up = 0;
	while (!inside(path, base)) base = parent(base), up++;
	Str rest = from(path, base.n + (base.n > 1 && path.n > base.n));
	u32 n = up * 3 + rest.n;
	put(g, &n, 4);
	while (up--) put(g, "../", 3);
	put(g, rest.p, rest.n);
}
static int before(File *a, File *b)
{
	u32 n = a->path.n < b->path.n ? a->path.n : b->path.n;
	int c = cmp(a->path.p, b->path.p, n);
	return c ? c < 0 : a->path.n < b->path.n;
}
static void sort(File **v, u32 n)
{
	for (u32 end = n, start = n / 2; end > 1;) { /* heapsort: no recursion and no quadratic case */
		if (start) start--;
		else { File *t = v[--end]; v[end] = v[0], v[0] = t; }
		for (u32 at = start, kid; (kid = at * 2 + 1) < end; at = kid) {
			if (kid + 1 < end && before(v[kid], v[kid + 1])) kid++;
			if (!before(v[at], v[kid])) break;
			File *t = v[at]; v[at] = v[kid], v[kid] = t;
		}
	}
}
/*
 * Hashes one strongly connected component. Everything it reaches outside itself is already hashed, so the
 * digest covers the exact closure of its members in one linear pass, and import cycles are ordinary input.
 */
static void seal(Graph *g, File **members, u32 n)
{
	u32 id = members[0]->low, ok = 1;
	for (u32 i = 0; i < n; i++) members[i]->scc = id;
	sort(members, n);
	g->npre = 0;
	put_str(g, LIT("solgraph closure v1"));
	put(g, &n, 4);
	for (u32 i = 0; i < n && ok; i++) {
		File *f = members[i];
		put_path(g, f->path), put(g, f->content, 32), put(g, &f->count, 4);
		ok = f->loaded;
		for (u32 k = 0; k < f->count && ok; k++) {
			if (f->targets[k] & FAILED) { ok = 0; break; }
			File *t = g->files[f->targets[k]];
			u8 external = t->scc != id;
			put(g, &external, 1), put_path(g, t->path);
			if (external) ok = t->complete, put(g, t->digest, 32);
		}
	}
	u8 whole[32];
	if (ok) SHA256(g->pre, g->npre, whole);
	for (u32 i = 0; i < n; i++) {
		File *f = members[i];
		f->complete = (u8)ok, f->sealed = g->gen;
		if (!ok) memset(f->digest, 0, 32);
		else if (n == 1) memcpy(f->digest, whole, 32);
		else g->npre = 0, put(g, whole, 32), put_path(g, f->path), SHA256(g->pre, g->npre, f->digest);
	}
}
/* Tarjan's algorithm with an explicit stack, because a chain of imports can be longer than the C stack. */
static void digest_all(Graph *g, File **seen, u32 n)
{
	typedef struct { File *f; u32 next; } Frame;
	Frame *frames = alloc(&g->temp, (n + 1ul) * sizeof *frames);
	File **stack = alloc(&g->temp, (n + 1ul) * sizeof *stack);
	u32 nstack = 0, clock = 0;
	for (u32 i = 0; i < n; i++) seen[i]->low = 0, seen[i]->scc = ~0u, seen[i]->on_stack = 0;
	u32 *entered = alloc(&g->temp, g->nfiles * 4ul);
	memset(entered, 0, g->nfiles * 4ul);
	for (u32 i = 0; i < n; i++) {
		if (entered[seen[i]->order]) continue;
		u32 depth = 0;
		frames[depth++] = (Frame){seen[i], 0};
		while (depth) {
			Frame *top = &frames[depth - 1];
			File *f = top->f;
			if (!entered[f->order]) f->low = entered[f->order] = ++clock, f->on_stack = 1, stack[nstack++] = f;
			File *down = 0;
			while (top->next < f->count && f->loaded) {
				u32 target = f->targets[top->next++];
				if (target & FAILED) continue;
				File *t = g->files[target];
				if (!entered[t->order]) { down = t; break; }
				if (t->on_stack && entered[t->order] < f->low) f->low = entered[t->order];
			}
			if (down) { frames[depth++] = (Frame){down, 0}; continue; }
			if (f->low == entered[f->order]) {
				u32 base = nstack;
				do stack[--base]->on_stack = 0; while (stack[base] != f);
				seal(g, stack + base, nstack - base);
				nstack = base;
			}
			if (--depth && f->low < frames[depth - 1].f->low) frames[depth - 1].f->low = f->low;
		}
	}
}

/* ------------------------------------------------------------------ refresh */
typedef struct { File **v; u32 n, cap; } Files;
static void visit(Graph *g, Files *level, File *f)
{
	if (f->gen == g->gen) return;
	f->gen = g->gen;
	PUSH(&g->temp, level->v, level->n, level->cap, f);
}
/* Adds every .sol file below a directory, except in node_modules, hidden, and linked directories. */
static void walk(Graph *g, Files *level, Files *entries, Str top)
{
	struct { Str *v; u32 n, cap; } dirs = {0};
	u8 *buf = alloc(&g->temp, 32768);
	PUSH(&g->temp, dirs.v, dirs.n, dirs.cap, top);
	while (dirs.n) {
		Str dir = dirs.v[--dirs.n];
		i64 n, fd = sys(SYS_openat, AT_FDCWD, (i64)dir.p, O_DIRECTORY | O_CLOEXEC, 0, 0, 0);
		if (fd < 0) continue;
		while ((n = SYS(getdents64, fd, buf, 32768)) > 0) {
			for (i64 at = 0; at < n;) {
				u8 *entry = buf + at, type = entry[18];
				at += *(unsigned short *)(entry + 16);
				Str name = {entry + 19, 0};
				while (name.p[name.n]) name.n++;
				int source = name.n > 4 && same(from(name, name.n - 4), LIT(".sol"));
				if (name.p[0] == '.' || (type == DT_REG && !source)) continue;
				Path p;
				p.n = 0;
				if (dir.n > 1) add(&p, dir);
				add(&p, LIT("/")), add(&p, name);
				if (!fits(&p)) continue;
				if (type == DT_UNKNOWN || (type == DT_LNK && source)) {
					u8 known = type_of(g, str(&p));
					type = known == FACT_FILE ? DT_REG : known == FACT_DIR && type == DT_UNKNOWN ? DT_DIR : DT_LNK;
				}
				if (type == DT_DIR && !same(name, LIT("node_modules")))
					PUSH(&g->temp, dirs.v, dirs.n, dirs.cap, dup(&g->temp, str(&p)));
				if (type != DT_REG || !source) continue;
				File *f = intern(g, str(&p));
				if (f->gen != g->gen) PUSH(&g->temp, entries->v, entries->n, entries->cap, f);
				visit(g, level, f);
			}
		}
		SYS(close, fd, 0, 0);
	}
}

typedef struct { u32 file, at, code, err, target; Str spec; } Problem;
typedef struct { const u8 *p; u64 n, at; int bad; } Input;
static u32 read_u32(Input *in)
{
	u32 v = 0;
	if (in->n - in->at < 4) { in->bad = 1; return 0; }
	__builtin_memcpy(&v, in->p + in->at, 4);
	in->at += 4;
	return v;
}
static Str read_str(Input *in)
{
	u32 n = read_u32(in);
	if (in->bad || in->n - in->at < n) { in->bad = 1; return (Str){0}; }
	Str s = {in->p + in->at, n};
	in->at += n;
	return s;
}
static napi_value fail(napi_env env, const char *message)
{
	napi_throw_error(env, "ERR_SOLGRAPH", message);
	return 0;
}

/* Result layout, all u32 unless noted. src/index.mjs decodes it. */
enum { H_GENERATION, H_FILES, H_ENTRIES, H_EDGES, H_PROBLEMS, H_READS, H_BYTES, H_FILES_AT, H_EDGES_AT, H_ENTRIES_AT,
	H_PROBLEMS_AT, H_DIGESTS_AT, H_STRINGS_AT, H_WORKERS, H_KIBIBYTES, H_CHANGED, H_COUNT = 16 };

static napi_value encode(napi_env env, Graph *g, Files *seen, Files *entries, Problem *problems, u32 nproblems,
	u32 changed)
{
	u64 edges = 0, strings = 0;
	for (u32 i = 0; i < seen->n; i++) {
		File *f = seen->v[i];
		f->scc = i; /* from here on: the output index */
		strings += f->path.n;
		if (f->loaded) edges += f->count;
	}
	for (u32 i = 0; i < nproblems; i++) strings += problems[i].spec.n;
	u64 files_at = H_COUNT * 4, edges_at = files_at + seen->n * 20ul, entries_at = edges_at + edges * 4;
	u64 problems_at = entries_at + entries->n * 4ul, digests_at = problems_at + nproblems * 28ul;
	u64 strings_at = digests_at + seen->n * 64ul, total = strings_at + strings;
	if (total > 0x7fffffff) return fail(env, "import graph is too large");
	u8 *out;
	napi_value buffer;
	if (napi_create_arraybuffer(env, total, (void **)&out, &buffer)) return 0;
	u32 *head = (u32 *)out, *file = (u32 *)(out + files_at), *edge = (u32 *)(out + edges_at), nedge = 0, at = 0, workers = 0;
	for (u32 i = 0; i < seen->n; i++, file += 5) {
		File *f = seen->v[i];
		file[0] = at, file[1] = f->path.n, file[2] = nedge, file[3] = f->loaded ? f->count : 0;
		file[4] = f->complete | (u32)(!f->loaded) << 1 | (u32)f->reread << 2;
		memcpy(out + strings_at + at, f->path.p, f->path.n), at += f->path.n;
		memcpy(out + digests_at + i * 64ul, f->digest, 32);
		if (f->loaded) memcpy(out + digests_at + i * 64ul + 32, f->content, 32);
		else memset(out + digests_at + i * 64ul + 32, 0, 32);
		for (u32 k = 0; f->loaded && k < f->count; k++)
			edge[nedge++] = f->targets[k] & FAILED ? FAILED : g->files[f->targets[k]]->scc;
	}
	for (u32 i = 0; i < entries->n; i++) ((u32 *)(out + entries_at))[i] = entries->v[i]->scc;
	for (u32 i = 0; i < nproblems; i++) {
		Problem p = problems[i];
		u32 *row = (u32 *)(out + problems_at) + i * 7;
		row[0] = g->files[p.file]->scc, row[1] = p.at, row[2] = p.code, row[3] = p.err;
		row[4] = p.target == ~0u ? ~0u : g->files[p.target]->scc, row[5] = at, row[6] = p.spec.n;
		memcpy(out + strings_at + at, p.spec.p, p.spec.n), at += p.spec.n;
	}
	u64 reads = 0, bytes = 0, held = g->keep.total;
	for (u32 i = 0; i < MAX_WORKERS; i++) {
		Worker *w = &g->workers[i];
		workers += w->reads > 0, reads += w->reads, bytes += w->bytes, held += w->keep.total, w->reads = 0, w->bytes = 0;
	}
	u32 values[H_COUNT] = {g->gen, seen->n, entries->n, nedge, nproblems, (u32)reads, (u32)bytes, (u32)files_at,
		(u32)edges_at, (u32)entries_at, (u32)problems_at, (u32)digests_at, (u32)strings_at, workers, (u32)(held >> 10), changed};
	memcpy(head, values, sizeof values);
	return buffer;
}

typedef struct { Job *job; napi_work work; } Ticket;
static void finish_job(napi_env env, int status, void *data)
{
	(void)status;
	Ticket *t = data;
	Job *j = t->job;
	napi_delete_async_work(env, t->work);
	if (!--j->refs) SYS(munmap, j, 4096, 0);
}
static void run_job(napi_env env, void *data) { (void)env, help(((Ticket *)data)->job); }
/* Asks the host pool for up to `threads - 1` helpers. Failing to get one is not an error. */
static void hire(napi_env env, Graph *g)
{
	Job *j = map(4096);
	Ticket *tickets = (Ticket *)(j + 1);
	napi_value name;
	j->g = g, j->refs = 1;
	if (napi_create_string_utf8(env, "solgraph", 8, &name)) name = 0;
	for (u32 i = 0; name && i + 1 < g->threads; i++) {
		tickets[i].job = j;
		if (napi_create_async_work(env, 0, name, run_job, finish_job, &tickets[i], &tickets[i].work)) break;
		if (napi_queue_async_work(env, tickets[i].work)) { napi_delete_async_work(env, tickets[i].work); break; }
		j->refs++;
	}
	g->job = j;
}
static void dismiss(Graph *g)
{
	Job *j = g->job;
	if (!j) return;
	g->job = 0;
	__atomic_store_n(&j->closed, 1, __ATOMIC_SEQ_CST);
	__atomic_add_fetch(&j->level, 1, __ATOMIC_SEQ_CST);
	SYS(futex, &j->level, FUTEX_WAKE_PRIVATE, MAX_WORKERS);
	/* No helper may touch the graph after this returns. Each one is at most one empty claim away from leaving. */
	while (__atomic_load_n(&j->active, __ATOMIC_SEQ_CST)) SYS(sched_yield, 0, 0, 0);
	if (!--j->refs) SYS(munmap, j, 4096, 0);
}

static napi_value refresh(napi_env env, napi_cbinfo info)
{
	napi_value argv[2];
	u64 argc = 2, bytes = 0;
	Graph *g = 0;
	Input in = {0};
	if (napi_get_cb_info(env, info, &argc, argv, 0, 0) || argc < 2 || napi_get_value_external(env, argv[0], (void **)&g)
		|| napi_get_typedarray_info(env, argv[1], 0, &bytes, (void **)&in.p, 0, 0)) return fail(env, "bad arguments");
	in.n = bytes;
	u32 count = read_u32(&in);
	struct { i64 s, ns; } clock;
	SYS(clock_gettime, 0, &clock, 0);
	g->now = clock.s * 1000000000 + clock.ns, g->gen++;
	Files level = {0}, entries = {0}, seen = {0};
	for (u32 i = 0; i < count; i++) {
		Str path = read_str(&in);
		if (in.bad || !path.n || path.p[0] != '/' || path.n > PATH_CAP) { release(&g->temp); return fail(env, "bad entry"); }
		Path p;
		normalize(&p, path, 0);
		fits(&p);
		if (type_of(g, str(&p)) == FACT_DIR) { walk(g, &level, &entries, dup(&g->temp, str(&p))); continue; }
		File *f = intern(g, str(&p));
		if (f->gen != g->gen) PUSH(&g->temp, entries.v, entries.n, entries.cap, f);
		visit(g, &level, f);
	}
	while (level.n) {
		if (!g->job && level.n >= FAN_OUT * 4 && g->threads > 1) hire(env, g);
		load_all(g, level.v, level.n);
		Files next = {0};
		for (u32 i = 0; i < level.n; i++) {
			File *f = level.v[i];
			PUSH(&g->temp, seen.v, seen.n, seen.cap, f);
			if (!f->loaded) continue;
			int cached = f->targets && f->lexical, pure = 1;
			if (!f->targets) f->targets = alloc(&g->keep, f->count * 4ul), f->changed = g->gen;
			for (u32 k = 0; k < f->count; k++) {
				Import *m = &f->imports[k];
				if (!cached) {
					Path to;
					int bad = m->bad ? m->bad : resolve(g, f->path, m->spec, &to, &pure);
					u32 target = bad ? FAILED | (u32)bad : intern(g, str(&to))->order;
					if (target != f->targets[k]) f->targets[k] = target, f->changed = g->gen;
				}
				if (!(f->targets[k] & FAILED)) visit(g, &next, g->files[f->targets[k]]);
			}
			f->lexical = (u8)pure;
		}
		level = next;
	}
	dismiss(g);
	/* Digests depend only on content and targets. Skip them if nothing in this closure changed since. */
	u32 changed = 0, sealed = ~0u;
	for (u32 i = 0; i < seen.n; i++) {
		File *f = seen.v[i];
		changed = f->changed > changed ? f->changed : changed, sealed = f->sealed < sealed ? f->sealed : sealed;
	}
	if (changed > sealed || !sealed) digest_all(g, seen.v, seen.n);

	Problem *problems = 0;
	u32 nproblems = 0, cproblems = 0;
	for (u32 i = 0; i < entries.n; i++) {
		File *f = entries.v[i];
		if (!f->loaded) PUSH(&g->temp, problems, nproblems, cproblems, ((Problem){f->order, 0, BAD_ENTRY, (u32)f->err, ~0u, {0}}));
	}
	for (u32 i = 0; i < seen.n; i++) {
		File *f = seen.v[i];
		for (u32 k = 0; f->loaded && k < f->count; k++) {
			u32 t = f->targets[k];
			Problem p = {f->order, f->imports[k].at, t & ~FAILED, 0, ~0u, f->imports[k].spec};
			if (!(t & FAILED)) {
				if (g->files[t]->loaded) continue;
				p.code = BAD_UNREADABLE, p.err = (u32)g->files[t]->err, p.target = t;
			}
			PUSH(&g->temp, problems, nproblems, cproblems, p);
		}
	}
	napi_value out = encode(env, g, &seen, &entries, problems, nproblems, changed);
	release(&g->temp);
	g->pre = 0, g->cpre = 0;
	return out;
}

static void destroy(napi_env env, void *data, void *hint)
{
	(void)env, (void)hint;
	Graph *g = data;
	for (u32 i = 0; i < MAX_WORKERS; i++) {
		release(&g->workers[i].keep);
		if (g->workers[i].buf) SYS(munmap, g->workers[i].buf, g->workers[i].cap, 0);
	}
	release(&g->temp), release(&g->keep);
	SYS(munmap, g, (sizeof *g + 4095) & ~4095ul, 0);
}
static napi_value open_graph(napi_env env, napi_cbinfo info)
{
	napi_value argv[1], out = 0;
	u64 argc = 1;
	Input in = {0};
	if (!SHA256) return fail(env, "this host does not export SHA256");
	if (napi_get_cb_info(env, info, &argc, argv, 0, 0) || argc < 1
		|| napi_get_typedarray_info(env, argv[0], 0, &in.n, (void **)&in.p, 0, 0)) return fail(env, "bad arguments");
	Graph *g = map((sizeof *g + 4095) & ~4095ul);
	g->mode = (int)read_u32(&in), g->threads = read_u32(&in);
	if (g->threads > MAX_WORKERS) g->threads = MAX_WORKERS;
	g->root = dup(&g->keep, read_str(&in));
	u32 n = read_u32(&in);
	in.bad |= n > in.n; /* every item takes at least four bytes */
	g->remaps = alloc(&g->keep, (in.bad ? 0 : n) * sizeof(Remap) + 1);
	for (u32 i = 0; i < n && !in.bad; i++) {
		Remap m = {read_str(&in), read_str(&in)};
		m.prefix = dup(&g->keep, m.prefix), m.target = dup(&g->keep, m.target);
		u32 at = g->nremaps++;
		for (; at && g->remaps[at - 1].prefix.n < m.prefix.n; at--) g->remaps[at] = g->remaps[at - 1];
		g->remaps[at] = m;
		in.bad |= m.target.p[0] != '/';
	}
	n = read_u32(&in);
	in.bad |= n > in.n;
	g->libs = alloc(&g->keep, (in.bad ? 0 : n) * sizeof(Str) + 1);
	for (u32 i = 0; i < n && !in.bad; i++) {
		g->libs[g->nlibs++] = dup(&g->keep, read_str(&in));
		in.bad |= g->libs[i].p[0] != '/';
	}
	if (in.bad || in.at != in.n || g->root.p[0] != '/') {
		destroy(env, g, 0);
		return fail(env, "bad configuration");
	}
	if (napi_create_external(env, g, destroy, 0, &out)) destroy(env, g, 0);
	return out;
}

__attribute__((visibility("default"))) int node_api_module_get_api_version_v1(void) { return 8; }
__attribute__((visibility("default"))) napi_value napi_register_module_v1(napi_env env, napi_value exports)
{
	static const struct { const char *name; napi_cb cb; } api[] = {{"open", open_graph}, {"refresh", refresh}};
	for (u32 i = 0; i < 2; i++) {
		napi_value fn;
		if (napi_create_function(env, api[i].name, ~0ul, api[i].cb, 0, &fn)
			|| napi_set_named_property(env, exports, api[i].name, fn)) return 0;
	}
	return exports;
}
