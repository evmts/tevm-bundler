#!/bin/sh
# Builds solface.wasm. With `exe`, also static executables for 64-bit ARM and x86 Linux.
# Needs only Node and Rust 1.85 or later with the targets below: no C compiler, zig, Docker or sysroot.
#   rustup target add wasm32-unknown-unknown aarch64-unknown-linux-musl x86_64-unknown-linux-musl
set -eu
cd "$(dirname "$0")/core"
out=${CARGO_TARGET_DIR:-target}
cargo build --release --lib --target wasm32-unknown-unknown
node ../lower.mjs "$out/wasm32-unknown-unknown/release/solface.wasm" ../solface.wasm
if [ "${1:-}" = exe ]; then
	cargo build --release --bin solface --target aarch64-unknown-linux-musl --target x86_64-unknown-linux-musl
	for arch in aarch64 x86_64; do echo "$out/$arch-unknown-linux-musl/release/solface"; done
fi
