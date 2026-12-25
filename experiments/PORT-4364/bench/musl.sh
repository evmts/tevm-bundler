#!/usr/bin/env bash
# Runs a command natively inside a musl-only root, without privileges, on a glibc host: a user,
# mount and pid namespace, then chroot. Usage: musl.sh <root> [-b <host path>:<guest path>]... <command>...
# The host path `tmpfs` gives an empty in-memory directory that lasts as long as the command.
set -euo pipefail
export MUSL_ROOT=$1 MUSL_BINDS=''
shift
while [ "$1" = -b ]; do
	MUSL_BINDS+="$2 "
	shift 2
done
exec unshare -U -r -m -p -f bash -c '
	mount --rbind /dev "$MUSL_ROOT/dev" && mount -t proc proc "$MUSL_ROOT/proc" || exit 97
	for bind in $MUSL_BINDS; do
		guest=$MUSL_ROOT/${bind#*:} source=${bind%%:*}
		mkdir -p "$guest" || exit 97
		if [ "$source" = tmpfs ]; then mount -t tmpfs tmpfs "$guest"; else mount --bind "$source" "$guest"; fi || exit 97
	done
	chroot=$(command -v chroot)
	exec env -i HOME=/tmp PATH=/opt/node/nodejs_wheel/bin:/usr/bin:/bin "$chroot" "$MUSL_ROOT" "$@"' _ "$@"
