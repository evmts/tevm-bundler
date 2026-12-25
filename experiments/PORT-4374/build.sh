#!/bin/sh
# Builds engine.linux-x64.node: one file for every x86-64 Linux Node.js, glibc or musl. Needs only gcc or clang.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
out=${1:-$here/engine.linux-x64.node}
cc=${CC:-gcc}
flags="-std=gnu11 -O2 -fPIC -ffreestanding -fno-builtin -fno-stack-protector -fno-asynchronous-unwind-tables -fvisibility=hidden"
case $("$cc" --version) in *clang*) ;; *) flags="$flags -fno-tree-loop-distribute-patterns" ;; esac
# shellcheck disable=SC2086
"$cc" $flags ${CFLAGS:-} -Wall -Wextra -march=x86-64 -mtune=generic -shared -nostdlib \
	-Wl,-soname,engine.linux-x64.node -Wl,--hash-style=both -Wl,-z,now -Wl,-z,relro -Wl,-z,noexecstack -Wl,--build-id=none -Wl,-s \
	-o "$out" "$here/engine/engine.c"
echo "built $out ($(wc -c <"$out") bytes)"
# The whole point is that nothing but node's own Node-API symbols stays undefined and no library is needed.
if command -v nm >/dev/null && command -v readelf >/dev/null; then
	extra=$(nm -D --undefined-only "$out" | awk '$NF !~ /^napi_/ { print $NF }')
	needed=$(readelf -d "$out" | grep -c NEEDED || true)
	if [ -n "$extra" ] || [ "$needed" != 0 ]; then
		echo "not self-contained: undefined [$extra], $needed needed libraries" >&2
		exit 1
	fi
fi
