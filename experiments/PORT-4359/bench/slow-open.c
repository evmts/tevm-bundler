/* Adds a fixed delay to every open of a .sol file, as a slow disk or NFS would.
 *
 *   cc -shared -fPIC -o slow-open.so slow-open.c -ldl
 *   LD_PRELOAD=./slow-open.so SLOW_OPEN_US=1000 node bench/bench.mjs
 *
 * Linux only. It delays both implementations at the same libc entry points.
 */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <fcntl.h>
#include <stdarg.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

static void delay(const char *path) {
	const char *us = getenv("SLOW_OPEN_US");
	size_t length = strlen(path);
	if (us == NULL || length < 4 || strcmp(path + length - 4, ".sol") != 0) return;
	struct timespec wait = {0, atol(us) * 1000};
	nanosleep(&wait, NULL);
}

#define WRAP(name)                                              \
	int name(const char *path, int flags, ...) {                \
		static int (*real)(const char *, int, mode_t);          \
		va_list args;                                           \
		va_start(args, flags);                                  \
		mode_t mode = flags & O_CREAT ? va_arg(args, int) : 0;  \
		va_end(args);                                           \
		if (real == NULL) *(void **)&real = dlsym(RTLD_NEXT, #name); \
		delay(path);                                            \
		return real(path, flags, mode);                         \
	}

WRAP(open)
WRAP(open64)
