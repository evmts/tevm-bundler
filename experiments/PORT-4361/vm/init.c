// PID 1 of the test machine: mounts the usual file systems, runs /test.mjs with node, powers off.
#include <stddef.h>

static long call(long n, long a, long b, long c, long d, long e) {
	register long x8 __asm__("x8") = n;
	register long x0 __asm__("x0") = a;
	register long x1 __asm__("x1") = b;
	register long x2 __asm__("x2") = c;
	register long x3 __asm__("x3") = d;
	register long x4 __asm__("x4") = e;
	__asm__ volatile("svc #0" : "+r"(x0) : "r"(x8), "r"(x1), "r"(x2), "r"(x3), "r"(x4) : "memory", "cc");
	return x0;
}
enum { SYS_mkdirat = 34, SYS_mount = 40, SYS_reboot = 142, SYS_clone = 220, SYS_execve = 221, SYS_wait4 = 260 };

static void mount(const char *type, const char *to) {
	call(SYS_mkdirat, -100, (long)to, 0755, 0, 0);
	call(SYS_mount, (long)type, (long)to, (long)type, 0, 0);
}

void _start(void) {
	mount("proc", "/proc");
	mount("sysfs", "/sys");
	mount("devtmpfs", "/dev");
	mount("tmpfs", "/tmp");
	long child = call(SYS_clone, 17 /* SIGCHLD */, 0, 0, 0, 0);
	if (child == 0) {
		const char *argv[] = {"/node", "/test.mjs", NULL};
		const char *envp[] = {"PATH=/usr/bin", "HOME=/tmp", "TMPDIR=/tmp", NULL};
		call(SYS_execve, (long)argv[0], (long)argv, (long)envp, 0, 0);
	}
	while (call(SYS_wait4, -1, 0, 0, 0, 0) != child) {}
	call(SYS_reboot, (long)0xfee1dead, 672274793, 0x4321fedc /* power off */, 0, 0);
	for (;;) {}
}
