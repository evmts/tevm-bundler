/*
 * Adds a fixed delay to every open of a .sol file, for `LD_PRELOAD`. It stands in for a cold SD card:
 * both engines reach the disk through libc, so both pay the same latency for each file.
 * Opens on separate threads wait independently, which is the best case for an engine that reads in parallel.
 *
 *   cc -shared -fPIC -O2 -o slow-open.so slow-open.c -ldl
 *   SLOW_OPEN_US=2000 LD_PRELOAD=./slow-open.so node ...
 */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <fcntl.h>
#include <stdarg.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

static void pause_for(const char *path) {
	static long delay_us = -1;
	if (delay_us < 0) {
		const char *text = getenv("SLOW_OPEN_US");
		delay_us = text ? atol(text) : 0;
	}
	size_t length = path ? strlen(path) : 0;
	if (delay_us > 0 && length > 4 && strcmp(path + length - 4, ".sol") == 0) {
		struct timespec wait = {delay_us / 1000000, (delay_us % 1000000) * 1000};
		nanosleep(&wait, NULL);
	}
}

#define WRAP_OPEN(name)                                                                  \
	int name(const char *path, int flags, ...) {                                           \
		static int (*real)(const char *, int, ...);                                          \
		if (!real) real = (int (*)(const char *, int, ...))dlsym(RTLD_NEXT, #name);          \
		va_list args;                                                                        \
		va_start(args, flags);                                                               \
		int mode = (flags & O_CREAT) ? va_arg(args, int) : 0;                                \
		va_end(args);                                                                        \
		pause_for(path);                                                                     \
		return real(path, flags, mode);                                                      \
	}

WRAP_OPEN(open)
WRAP_OPEN(open64)
