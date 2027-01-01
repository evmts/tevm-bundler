#!/usr/bin/env bash
# Fetches and builds everything the tests and the benchmark need, inside one directory:
#   bash setup.sh DIR && . DIR/env.sh
# Needs x64 Linux with curl, python3, dpkg, rustup, node and pnpm. Installs nothing on the system.
set -euo pipefail
dir=$(mkdir -p "$1" && cd "$1" && pwd)
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
mkdir -p "$dir"/{download,bin,musl,node,scratch,project,workspace}
export npm_config_cache="$dir/npm-cache"

echo '== official static solc 0.8.39'
build='solc-linux-amd64-v0.8.39+commit.ce47f2c8'
curl -fsS -o "$dir/download/solc" "https://raw.githubusercontent.com/ethereum/solc-bin/gh-pages/linux-amd64/${build/+/%2B}"
echo "b8b0642d46838575d3177628b685564b52f51f2aee546cb4dce781951d23c666  $dir/download/solc" | sha256sum -c
install -m 755 "$dir/download/solc" "$dir/bin/solc"

echo '== musl loader and a musl build of Node'
curl -fsS -o "$dir/download/musl.deb" http://archive.ubuntu.com/ubuntu/pool/universe/m/musl/musl_1.2.4-2_amd64.deb
echo "9f0883c20b4b746e05e947bafd99cb933f5494ffaaa6fcd360cbe1fbcf264883  $dir/download/musl.deb" | sha256sum -c
dpkg -x "$dir/download/musl.deb" "$dir/musl"
python3 -m venv "$dir/venv"
"$dir/venv/bin/pip" install -q --disable-pip-version-check patchelf==0.17.2.4
"$dir/venv/bin/pip" download -q --disable-pip-version-check --no-deps --only-binary=:all: \
	--platform musllinux_1_2_x86_64 -d "$dir/download" nodejs-wheel-binaries==24.19.0
python3 -I -m zipfile -e "$dir"/download/nodejs_wheel_binaries-*.whl "$dir/node"
# Point Node at the unpacked loader. It keeps finding its own libstdc++ through its relative RPATH.
"$dir/venv/bin/patchelf" --set-interpreter "$dir/musl/lib/ld-musl-x86_64.so.1" \
	--output "$dir/node/nodejs_wheel/bin/node-musl" "$dir/node/nodejs_wheel/bin/node"
# The host's /usr/bin/ldd names glibc. Answer reads of it as Alpine's file would.
cat > "$dir/alpine-ldd.cjs" <<'JS'
const fs = require('node:fs')
const real = fs.readFileSync
fs.readFileSync = function (path, ...rest) {
	return path === '/usr/bin/ldd' ? '#!/bin/sh\nexec /lib/ld-musl-x86_64.so.1 --list "$@"\n' : real.call(this, path, ...rest)
}
JS

echo '== tevmc'
(cd "$here/tevmc" && rustup target add x86_64-unknown-linux-musl && CARGO_TARGET_DIR="$dir/target" \
	cargo build --release --target x86_64-unknown-linux-musl)

echo '== the original packages, built from this checkout'
(cd "$repo" && tar cf - --exclude=./experiments --exclude=node_modules .) | tar xf - -C "$dir/workspace"
(cd "$dir/workspace" && pnpm install --frozen-lockfile --ignore-scripts --store-dir "$dir/pnpm-store" \
	--filter '@tevm/esbuild-plugin...' --filter '@tevm/ts-plugin...' && pnpm --workspace-concurrency=2 \
	--filter '@tevm/esbuild-plugin...' --filter '@tevm/ts-plugin...' run --if-present build:dist)

echo '== the test project'
cp -r "$here/fixture/." "$dir/project"
(cd "$dir/project" && npm install --ignore-scripts --no-audit --no-fund --no-package-lock)

cat > "$dir/env.sh" <<SH
export TEVMC=$dir/target/x86_64-unknown-linux-musl/release/tevmc TEVMC_SOLC=$dir/bin/solc
export PORT_PROJECT=$dir/project PORT_PACKAGES=$dir/workspace/packages PORT_SCRATCH=$dir/scratch
export PORT_NPM_CLI=$dir/node/nodejs_wheel/lib/node_modules/npm/bin/npm-cli.js
MUSL_NODE="$dir/node/nodejs_wheel/bin/node-musl --require $dir/alpine-ldd.cjs"
SH
echo "ready: . $dir/env.sh"
