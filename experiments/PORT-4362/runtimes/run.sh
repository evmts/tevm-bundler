#!/usr/bin/env bash
# Runs Node in one of the runtimes that fetch.py made, in a private mount namespace (needs root).
#
#   run.sh <directory>/<arm64-musl | arm64-gnu | x64-musl> <directory to show as /w> <arguments for node>...
#
# arm64 runtimes run under qemu-user. QEMU_ARGS=-strace prints every system call.
# NOEXEC=1 mounts /w without the permission to run or map code.
set -euo pipefail
root=$1 shared=$2
shift 2
case $root in
*arm64-musl) start="/usr/bin/qemu-aarch64-static ${QEMU_ARGS:-} /lib/ld-musl-aarch64.so.1" ;;
*arm64-gnu) start="/usr/bin/qemu-aarch64-static ${QEMU_ARGS:-} /lib/ld-linux-aarch64.so.1" ;;
*x64-musl) start="/lib/ld-musl-x86_64.so.1" ;;
*) echo "unknown runtime $root" >&2 && exit 2 ;;
esac
# The caller's TMPDIR does not exist inside the runtime.
export root shared start NOEXEC=${NOEXEC:-} TMPDIR=/tmp
exec unshare --mount --propagation private bash -c '
	mount --bind "$shared" "$root/w"
	[ -z "$NOEXEC" ] || mount -o remount,bind,noexec "$root/w"
	mount -t proc proc "$root/proc"
	mount --bind /dev "$root/dev"
	exec "$(command -v chroot || echo /usr/sbin/chroot)" "$root" $start /usr/local/bin/node "$@"
' run "$@"
