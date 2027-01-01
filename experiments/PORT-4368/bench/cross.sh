#!/bin/sh
# Builds the mapper for another target with the linker that ships with Rust, without rustup.
#   sh bench/cross.sh aarch64-apple-darwin <unpacked rust-std> <stubs>
#   sh bench/cross.sh wasm32-wasip1 <unpacked rust-std>
# <stubs> holds libSystem.tbd, also under the names libc.tbd and libm.tbd, as in Apple's SDK.
# On a Mac, `cargo build --release` is enough for the native binary.
set -eu
host=$(rustc -vV | sed -n 's/^host: //p')
flags="--sysroot $2 -C linker=$(rustc --print sysroot)/lib/rustlib/$host/bin/rust-lld"
case "$1" in
	aarch64-apple-darwin)
		export SDKROOT="$3" MACOSX_DEPLOYMENT_TARGET=13.0
		flags="$flags -C linker-flavor=ld64.lld -L native=$3"
		;;
	wasm32-wasip1) flags="$flags -C linker-flavor=wasm-ld" ;;
esac
RUSTFLAGS="$flags" exec cargo build --release --target "$1"
