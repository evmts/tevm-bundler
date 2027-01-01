/* Freestanding runtime for a libc-free shared object.
 *
 * The engine must load in every x86-64 Linux Node.js: any glibc, musl, and images with nothing but Node.
 * So it names no library in DT_NEEDED and imports no versioned symbol. The only undefined symbols are the
 * Node-API functions that the node executable itself exports. Memory comes from mmap(2). */
#ifndef RT_H
#define RT_H
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

typedef uint8_t u8;
typedef uint16_t u16;
typedef uint32_t u32;
typedef uint64_t u64;
typedef __int128 i128;

#define HIDDEN __attribute__((visibility("hidden")))
#define NORETURN __attribute__((noreturn))
#define LIKELY(x) __builtin_expect(!!(x), 1)
#define COUNT(a) (sizeof(a) / sizeof((a)[0]))

/* The compiler may emit calls to these four even in freestanding code. */
HIDDEN void *memcpy(void *restrict d, const void *restrict s, size_t n) {
	void *r = d;
	__asm__ volatile("rep movsb" : "+D"(d), "+S"(s), "+c"(n) : : "memory");
	return r;
}
HIDDEN void *memset(void *d, int c, size_t n) {
	void *r = d;
	__asm__ volatile("rep stosb" : "+D"(d), "+c"(n) : "a"(c) : "memory");
	return r;
}
HIDDEN void *memmove(void *d, const void *s, size_t n) {
	u8 *a = d;
	const u8 *b = s;
	if (a <= b || a >= b + n) return memcpy(d, s, n);
	for (size_t i = n; i--;) a[i] = b[i]; /* built with -fno-tree-loop-distribute-patterns, so this stays a loop */
	return d;
}
HIDDEN int memcmp(const void *a, const void *b, size_t n) {
	const u8 *x = a, *y = b;
	for (size_t i = 0; i < n; i++)
		if (x[i] != y[i]) return x[i] < y[i] ? -1 : 1;
	return 0;
}

static long sys_call6(long n, long a, long b, long c, long d, long e, long f) {
	long ret;
	register long r10 __asm__("r10") = d;
	register long r8 __asm__("r8") = e;
	register long r9 __asm__("r9") = f;
	__asm__ volatile("syscall" : "=a"(ret) : "a"(n), "D"(a), "S"(b), "d"(c), "r"(r10), "r"(r8), "r"(r9) : "rcx", "r11", "memory");
	return ret;
}
static void *map_pages(size_t size) {
	long p = sys_call6(9 /* mmap */, 0, (long)size, 3 /* READ|WRITE */, 0x22 /* PRIVATE|ANONYMOUS */, -1, 0);
	return p < 0 && p > -4096 ? NULL : (void *)p;
}
static void unmap_pages(void *p, size_t size) { sys_call6(11 /* munmap */, (long)p, (long)size, 0, 0, 0, 0); }

/* Bump arena. `on_oom` is called when the kernel refuses memory and must not return. */
typedef struct Chunk {
	struct Chunk *next;
	size_t size, used;
} Chunk;
typedef struct Arena {
	Chunk *head;
	size_t first; /* size of the first chunk */
	size_t mapped;
	void (*on_oom)(void *);
	void *oom_arg;
} Arena;

enum { CHUNK_MAX = 8 << 20, ARENA_MAX = 512 << 20 };
static void *arena_alloc(Arena *a, size_t n) {
	n = (n + 7) & ~(size_t)7;
	Chunk *c = a->head;
	if (!LIKELY(c && c->used + n <= c->size)) {
		size_t want = c ? c->size * 2 : a->first;
		if (want > CHUNK_MAX) want = CHUNK_MAX;
		while (want < n + sizeof(Chunk)) want *= 2;
		c = a->mapped + want > ARENA_MAX ? NULL : map_pages(want);
		if (!c) a->on_oom(a->oom_arg);
		c->next = a->head;
		c->size = want;
		c->used = sizeof(Chunk);
		a->head = c;
		a->mapped += want;
	}
	void *p = (u8 *)c + c->used;
	c->used += n;
	return p;
}
/* Pages from mmap are zero, but a reset arena reuses them, so zero explicitly. */
static void *arena_zalloc(Arena *a, size_t n) { return memset(arena_alloc(a, n), 0, n); }
static void arena_free(Arena *a) {
	for (Chunk *c = a->head, *next; c; c = next) {
		next = c->next;
		unmap_pages(c, c->size);
	}
	a->head = NULL;
	a->mapped = 0;
}
/* Keeps the newest chunk so repeated calls do not go back to the kernel, unless one large request made it huge. */
static void arena_reset(Arena *a) {
	Chunk *c = a->head;
	if (!c) return;
	if (c->size > CHUNK_MAX) {
		arena_free(a);
		return;
	}
	for (Chunk *o = c->next, *next; o; o = next) {
		next = o->next;
		unmap_pages(o, o->size);
	}
	c->next = NULL;
	c->used = sizeof(Chunk);
	a->mapped = c->size;
}

typedef struct Str {
	const u8 *p;
	u32 n;
} Str;
static bool str_eq(Str a, Str b) { return a.n == b.n && memcmp(a.p, b.p, a.n) == 0; }
static int str_cmp(Str a, Str b) {
	u32 n = a.n < b.n ? a.n : b.n;
	int c = memcmp(a.p, b.p, n);
	return c ? c : a.n < b.n ? -1 : a.n > b.n;
}
#define LIT(s) ((Str){(const u8 *)(s), sizeof(s) - 1})

/* String builder. A chunk may move while it grows, so callers keep the SB, not pointers into it. */
typedef struct SB {
	Arena *a;
	u8 *p;
	size_t n, cap;
} SB;
static void sb_room(SB *s, size_t n) {
	if (LIKELY(s->n + n <= s->cap)) return;
	size_t cap = s->cap ? s->cap * 2 : 256;
	while (cap < s->n + n) cap *= 2;
	u8 *p = arena_alloc(s->a, cap);
	if (s->n) memcpy(p, s->p, s->n);
	s->p = p;
	s->cap = cap;
}
static void sb_put(SB *s, const void *p, size_t n) {
	sb_room(s, n);
	if (n < 16) {
		u8 *d = s->p + s->n;
		const u8 *b = p;
		for (size_t i = 0; i < n; i++) d[i] = b[i];
	} else
		memcpy(s->p + s->n, p, n);
	s->n += n;
}
static void sb_c(SB *s, u8 c) {
	sb_room(s, 1);
	s->p[s->n++] = c;
}
static void sb_str(SB *s, Str v) { sb_put(s, v.p, v.n); }
#define sb_lit(s, l) sb_put((s), (l), sizeof(l) - 1)
static void sb_u64(SB *s, u64 v) {
	u8 b[20];
	int i = 20;
	do b[--i] = (u8)('0' + v % 10);
	while (v /= 10);
	sb_put(s, b + i, (size_t)(20 - i));
}
static Str sb_done(SB *s) { return (Str){s->p, (u32)s->n}; }
#endif
