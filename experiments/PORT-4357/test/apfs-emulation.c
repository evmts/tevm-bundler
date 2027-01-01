// Linux only. Makes one directory tree behave like a default APFS volume: a name that
// does not exist opens the file whose name differs only in ASCII case or in how é is
// composed. Preloaded into node, it covers both the JavaScript and the native resolver.
//
//   cc -shared -fPIC -O1 -o apfs.so apfs-emulation.c -ldl
//   APFS_ROOT=/path/to/tree LD_PRELOAD=./apfs.so node ...
#define _GNU_SOURCE
#include <ctype.h>
#include <dirent.h>
#include <dlfcn.h>
#include <fcntl.h>
#include <limits.h>
#include <stdarg.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/syscall.h>

#define REAL(name) ((__typeof__(&name))dlsym(RTLD_NEXT, #name))

typedef long (*syscall_fn)(long, ...);

static int exists(const char *path) {
	struct stat info;
	return REAL(lstat64)(path, (struct stat64 *)&info) == 0;
}

static void fold(const char *name, char *out, size_t size) {
	size_t n = 0;
	for (; *name && n + 4 < size; name++) {
		if (strncmp(name, "\xc3\xa9", 2) == 0) {
			memcpy(out + n, "e\xcc\x81", 3);
			n += 3;
			name++;
		} else {
			out[n++] = (char)tolower((unsigned char)*name);
		}
	}
	out[n] = 0;
}

// Appends the entry of `dir` that matches `name`, or `name` itself when none does.
static void append(char *dir, const char *name) {
	char wanted[NAME_MAX * 2], candidate[NAME_MAX * 2];
	size_t length = strlen(dir);
	if (length + strlen(name) + 2 > PATH_MAX) return;
	dir[length] = '/';
	strcpy(dir + length + 1, name);
	if (exists(dir)) return;
	dir[length] = 0;
	DIR *stream = opendir(length ? dir : "/");
	dir[length] = '/';
	if (!stream) return;
	fold(name, wanted, sizeof wanted);
	for (struct dirent *entry; (entry = readdir(stream));) {
		fold(entry->d_name, candidate, sizeof candidate);
		if (strcmp(wanted, candidate) == 0 && length + strlen(entry->d_name) + 2 <= PATH_MAX) {
			strcpy(dir + length + 1, entry->d_name);
			break;
		}
	}
	closedir(stream);
}

static const char *find(const char *path, char *out) {
	const char *root = getenv("APFS_ROOT");
	size_t length = root ? strlen(root) : 0;
	if (!path || !length || strlen(path) >= PATH_MAX || strncmp(path, root, length) || path[length] != '/') return path;
	if (exists(path)) return path;
	char rest[PATH_MAX], *cursor = NULL;
	strcpy(out, root);
	strcpy(rest, path + length);
	for (char *name = strtok_r(rest, "/", &cursor); name; name = strtok_r(NULL, "/", &cursor)) append(out, name);
	return out;
}

#define OPEN(name)                                             \
	int name(const char *path, int flags, ...) {                 \
		char found[PATH_MAX];                                      \
		va_list args;                                              \
		va_start(args, flags);                                     \
		mode_t mode = flags & O_CREAT ? va_arg(args, mode_t) : 0;  \
		va_end(args);                                              \
		return REAL(name)(find(path, found), flags, mode);         \
	}
OPEN(open)
OPEN(open64)

int stat64(const char *path, struct stat64 *info) {
	char found[PATH_MAX];
	return REAL(stat64)(find(path, found), info);
}

int lstat64(const char *path, struct stat64 *info) {
	char found[PATH_MAX];
	return REAL(lstat64)(find(path, found), info);
}

int statx(int dir, const char *path, int flags, unsigned mask, struct statx *info) {
	char found[PATH_MAX];
	return REAL(statx)(dir, find(path, found), flags, mask, info);
}

char *realpath(const char *path, char *out) {
	char found[PATH_MAX];
	return REAL(realpath)(find(path, found), out);
}

// libuv calls statx through syscall().
long syscall(long number, ...) {
	long a[6];
	char found[PATH_MAX];
	va_list args;
	va_start(args, number);
	for (int i = 0; i < 6; i++) a[i] = va_arg(args, long);
	va_end(args);
	if (number == SYS_statx) a[1] = (long)find((const char *)a[1], found);
	return ((syscall_fn)dlsym(RTLD_NEXT, "syscall"))(number, a[0], a[1], a[2], a[3], a[4], a[5]);
}
