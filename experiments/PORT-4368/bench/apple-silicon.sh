#!/bin/sh
# Every measurement of this experiment, for a native terminal on an Apple Silicon Mac.
#   sh bench/apple-silicon.sh <node_modules>
# It refuses to run elsewhere, so its output can only be a macOS arm64 result.
set -eu
modules=$1
if [ "$(uname -sm)" != "Darwin arm64" ]; then
	echo "Needs macOS on arm64; this is $(uname -sm). A Rosetta terminal also reports x86_64." >&2
	exit 1
fi
cd "$(dirname "$0")/.."
sw_vers
sysctl -n machdep.cpu.brand_string
cargo build --release
binary=${CARGO_TARGET_DIR:-target}/release/solmap
codesign --verify --verbose=2 "$binary"
node test/macho.mjs "$binary"
# The first start of a new binary includes the system's signature assessment.
cp "$binary" "$binary-first"
for run in first second third; do
	echo "$run start"
	/usr/bin/time "$binary-first" </dev/null
done
MODULES=$modules node --test test/typescript.test.mjs
node test/differential.mjs --modules "$modules" @openzeppelin/contracts
node bench/today.mjs --modules "$modules" --rounds 20
node bench/build.mjs --modules "$modules" --rounds 10
node bench/editor.mjs --modules "$modules" --rounds 100
node bench/keystrokes.mjs --modules "$modules"
