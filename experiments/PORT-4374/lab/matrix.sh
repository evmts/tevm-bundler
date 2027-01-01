#!/bin/bash
# Loads each binding on every C library in the lab and makes it do real work.
#   LAB=<dir> bash lab/matrix.sh <binding.node>...
here=$(cd "$(dirname "$0")" && pwd)
rows="g217:16.20.2 g217:14.21.3 g223:16.20.2 g227:16.20.2 g228:18.20.8 g228:22.24.0 g231:20.19.0 g231:22.24.0 g234:22.24.0 g235:24.12.0 g236:22.24.0 g239:22.24.0 g243:26.15.1 musl:musl"
for row in $rows; do
	node=${row#*:}
	[ "$node" = musl ] || node=node-v$node-linux-x64
	printf '%-14s' "$row"
	for binding in "$@"; do
		result=$(bash "$here/run-in.sh" "${row%%:*}" "$node" "$here/work.cjs" "$binding" 2>&1 | tail -1 | cut -c1-90)
		printf ' | %-44s' "${result:-no output}"
	done
	echo
done
