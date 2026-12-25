// Freestanding Linux layer: no libc, no TLS, no threads, no symbol versions.
// The only undefined symbols in the finished object are N-API functions, which the
// node executable itself provides, so one file loads under any libc or glibc version.
#ifndef SG_PLATFORM_H
#define SG_PLATFORM_H
#include <stddef.h>
#include <stdint.h>

typedef uint8_t u8;
typedef uint32_t u32;
typedef uint64_t u64;
typedef int64_t i64;

#if defined(__aarch64__)
enum { SYS_openat = 56, SYS_close = 57, SYS_read = 63, SYS_newfstatat = 79, SYS_fstat = 80, SYS_clock_gettime = 113, SYS_munmap = 215, SYS_mmap = 222 };

static inline long sys6(long n, long a, long b, long c, long d, long e, long f) {
	register long x8 __asm__("x8") = n;
	register long x0 __asm__("x0") = a;
	register long x1 __asm__("x1") = b;
	register long x2 __asm__("x2") = c;
	register long x3 __asm__("x3") = d;
	register long x4 __asm__("x4") = e;
	register long x5 __asm__("x5") = f;
	__asm__ volatile("svc #0" : "+r"(x0) : "r"(x8), "r"(x1), "r"(x2), "r"(x3), "r"(x4), "r"(x5) : "memory", "cc");
	return x0;
}

// asm-generic/stat.h
struct kstat {
	u64 st_dev, st_ino;
	u32 st_mode, st_nlink, st_uid, st_gid;
	u64 st_rdev, pad1;
	i64 st_size;
	int32_t st_blksize, pad2;
	i64 st_blocks, st_atime_s, st_atime_ns, st_mtime_s, st_mtime_ns, st_ctime_s, st_ctime_ns;
	u32 unused[2];
};
#elif defined(__x86_64__)
// Reference CPU only: lets the same core be timed natively on an x86_64 host.
enum { SYS_openat = 257, SYS_close = 3, SYS_read = 0, SYS_newfstatat = 262, SYS_fstat = 5, SYS_clock_gettime = 228, SYS_munmap = 11, SYS_mmap = 9 };

static inline long sys6(long n, long a, long b, long c, long d, long e, long f) {
	long ret;
	register long r10 __asm__("r10") = d;
	register long r8 __asm__("r8") = e;
	register long r9 __asm__("r9") = f;
	__asm__ volatile("syscall" : "=a"(ret) : "a"(n), "D"(a), "S"(b), "d"(c), "r"(r10), "r"(r8), "r"(r9) : "rcx", "r11", "memory", "cc");
	return ret;
}

struct kstat {
	u64 st_dev, st_ino, st_nlink;
	u32 st_mode, st_uid, st_gid, pad0;
	u64 st_rdev;
	i64 st_size, st_blksize, st_blocks, st_atime_s, st_atime_ns, st_mtime_s, st_mtime_ns, st_ctime_s, st_ctime_ns, unused[3];
};
#else
#error "solgraph supports aarch64 and x86_64 Linux; every other target uses the JavaScript path"
#endif

enum { E_NOENT = 2, E_INTR = 4, E_NOTDIR = 20 };
enum { AT_CWD = -100, S_FMT = 0170000, S_REG = 0100000, S_DIR = 0040000 };

static inline long sys_open(const char *path) {
	return sys6(SYS_openat, AT_CWD, (long)path, 02000000 /* O_RDONLY | O_CLOEXEC */, 0, 0, 0);
}
static inline long sys_close(long fd) { return sys6(SYS_close, fd, 0, 0, 0, 0, 0); }
static inline long sys_read(long fd, void *to, size_t n) {
	long r;
	do r = sys6(SYS_read, fd, (long)to, (long)n, 0, 0, 0);
	while (r == -E_INTR);
	return r;
}
static inline long sys_stat(const char *path, struct kstat *st) {
	return sys6(SYS_newfstatat, AT_CWD, (long)path, (long)st, 0, 0, 0);
}
static inline long sys_fstat(long fd, struct kstat *st) { return sys6(SYS_fstat, fd, (long)st, 0, 0, 0, 0); }

// Kernel wall clock with the same coarse granularity that file timestamps use.
static inline i64 now_ns(void) {
	i64 ts[2] = {0, 0};
	sys6(SYS_clock_gettime, 5 /* CLOCK_REALTIME_COARSE */, (long)ts, 0, 0, 0, 0);
	return ts[0] * 1000000000 + ts[1];
}

// Lengths are multiples of 64 KiB, so 4K, 16K and 64K page kernels behave the same.
enum { MAP_UNIT = 65536 };
static inline size_t map_round(size_t n) { return (n + MAP_UNIT - 1) & ~(size_t)(MAP_UNIT - 1); }
static inline void *map_pages(size_t n) {
	long r = sys6(SYS_mmap, 0, (long)n, 3 /* PROT_READ | PROT_WRITE */, 0x22 /* MAP_PRIVATE | MAP_ANONYMOUS */, -1, 0);
	return r < 0 && r > -4096 ? NULL : (void *)r;
}
static inline void unmap_pages(void *p, size_t n) { sys6(SYS_munmap, (long)p, (long)n, 0, 0, 0, 0); }

// Clang may emit calls to these four. Hidden definitions keep the object self-contained.
#define SG_HIDDEN __attribute__((visibility("hidden"), used))
typedef u8 v16 __attribute__((vector_size(16), aligned(1)));

SG_HIDDEN __attribute__((no_builtin)) void *memcpy(void *restrict to, const void *restrict from, size_t n) {
	u8 *d = to;
	const u8 *s = from;
	for (; n >= 16; n -= 16, d += 16, s += 16) *(v16 *)d = *(const v16 *)s;
	for (; n; n--) *d++ = *s++;
	return to;
}
SG_HIDDEN __attribute__((no_builtin)) void *memmove(void *to, const void *from, size_t n) {
	u8 *d = to;
	const u8 *s = from;
	if (d <= s)
		for (; n; n--) *d++ = *s++;
	else
		while (n--) d[n] = s[n];
	return to;
}
SG_HIDDEN __attribute__((no_builtin)) void *memset(void *to, int c, size_t n) {
	u8 *d = to;
	for (; n; n--) *d++ = (u8)c;
	return to;
}
SG_HIDDEN __attribute__((no_builtin)) int memcmp(const void *a, const void *b, size_t n) {
	const u8 *x = a, *y = b;
	for (; n; n--, x++, y++)
		if (*x != *y) return *x - *y;
	return 0;
}
#endif
