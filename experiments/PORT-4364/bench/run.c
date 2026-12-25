// Measures one process started inside a root directory.
// Usage: run <root or -> <cpus> <stdout file> <program> [args...]
// Prints: exit-status wall-ns user-us sys-us max-rss-kib
// It is small and forks directly, so max RSS is the program's own and not the harness's.
#define _GNU_SOURCE
#include <fcntl.h>
#include <sched.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

int main(int argc, char **argv) {
	if (argc < 5) return 64;
	int cpus = atoi(argv[2]);
	int out = open(argv[3], O_WRONLY | O_CREAT | O_TRUNC, 0644);
	int root = strcmp(argv[1], "-") != 0;
	if (out < 0) return 65;
	struct timespec a, b;
	struct rusage use;
	int status;
	clock_gettime(CLOCK_MONOTONIC, &a);
	pid_t child = fork();
	if (child == 0) {
		cpu_set_t set;
		CPU_ZERO(&set);
		for (int i = 0; i < cpus; i++) CPU_SET(i, &set);
		if (sched_setaffinity(0, sizeof set, &set)) _exit(66);
		if (root && (chroot(argv[1]) || chdir("/"))) _exit(67);
		dup2(out, 1);
		char *env[] = {"HOME=/tmp", "PATH=/usr/bin:/bin", NULL};
		execve(argv[4], argv + 4, env);
		_exit(127);
	}
	wait4(child, &status, 0, &use);
	clock_gettime(CLOCK_MONOTONIC, &b);
	printf("%d %lld %ld %ld %ld\n", WIFEXITED(status) ? WEXITSTATUS(status) : 128 + WTERMSIG(status),
		(b.tv_sec - a.tv_sec) * 1000000000LL + (b.tv_nsec - a.tv_nsec),
		use.ru_utime.tv_sec * 1000000 + use.ru_utime.tv_usec, use.ru_stime.tv_sec * 1000000 + use.ru_stime.tv_usec,
		use.ru_maxrss);
	return 0;
}
