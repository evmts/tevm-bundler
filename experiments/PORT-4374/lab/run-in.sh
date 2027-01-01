#!/bin/bash
# Runs an official Node.js build on another C library through that library's own loader. No container, no root.
#   LAB=<dir> bash lab/run-in.sh <system> <node dir | musl> <node arguments...>
# $LAB/<system> is a root with the files of one distribution's libc6, libgcc and libstdc++6 packages (see README.md).
set -eu
root=$LAB/$1 node=$2
shift 2
if [ "$node" = musl ]; then
	exec "$root/usr/lib/ld-musl-x86_64.so.1" --library-path "$root/usr/lib:$LAB/musl-node/nodejs_wheel_binaries.libs" \
		"$LAB/musl-node/nodejs_wheel/bin/node" "$@"
fi
for loader in "$root"/{lib,usr/lib}/x86_64-linux-gnu/{ld-linux-x86-64.so.2,ld-2.*.so}; do
	[ -f "$loader" ] && [ ! -L "$loader" ] && break
done
exec "$loader" --library-path "$root/lib/x86_64-linux-gnu:$root/usr/lib/x86_64-linux-gnu" "$LAB/nodes/$node/bin/node" "$@"
