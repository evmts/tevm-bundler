#!/bin/sh
# no-node.sh <solc-output.json> <work-dir>
# Compiler output to a typed, bundled web app, with no JavaScript runtime involved.
#   MODGEN, TSC, ESBUILD: the three programs, each optionally behind an emulator
#   NODE_MODULES: a node_modules directory with @tevm/contract
set -eu
input=$1
work=$2
here=$(dirname "$0")
mkdir -p "$work"
cp "$here/app.ts" "$here/wrong.ts" "$work/"
[ -e "$work/node_modules" ] || ln -s "$NODE_MODULES" "$work/node_modules"
flags="--noEmit --strict --skipLibCheck --target es2022 --module esnext --moduleResolution bundler --types"

$MODGEN "$input" --out "$work/generated" --stats
# The two sources are checked apart, so the error count of the wrong one is exact.
$TSC $flags "" "$work/app.ts"
echo "app.ts: no type errors"
if errors=$($TSC $flags "" --pretty false "$work/wrong.ts"); then
	echo "wrong.ts: compiled, but must not" >&2
	exit 1
fi
echo "$errors"
$ESBUILD "$work/app.ts" --bundle --platform=browser --format=iife --outfile="$work/app.js" --log-level=warning
wc -c "$work/app.js"
