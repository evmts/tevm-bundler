#!/bin/bash
# What an application gets under the npm install modes that CI and slim images use. Nothing is published: both designs
# are packed locally, and the original gets the platform package that the registry does not have.
#   bash lab/install.sh <packages/runtime-rs> <runtime-rs binary> <engine binary>
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
runtime=$(realpath "$1") binary=$(realpath "$2") engine=$(realpath "$3")
work=$(mktemp -d "${TMPDIR:-/tmp}/port-4374-install-XXXXXX")
export npm_config_audit=false npm_config_fund=false npm_config_ignore_scripts=true npm_config_offline=true npm_config_update_notifier=false
version=$(node -p "require('$runtime/package.json').version")

mkdir -p "$work"/{tarballs,platform,runtime,engine}
cp "$runtime/npm/linux-x64-gnu/package.json" "$binary" "$work/platform/"
cp "$runtime/index.js" "$work/runtime/"
node -e '
const fs = require("fs"), [from, to, tarball] = process.argv.slice(1)
const { name, version, main } = JSON.parse(fs.readFileSync(from))
fs.writeFileSync(to, JSON.stringify({ name, version, main, optionalDependencies: { "@tevm/runtime-rs-linux-x64-gnu": "file:" + tarball } }))
' "$runtime/package.json" "$work/runtime/package.json" "$work/tarballs/tevm-runtime-rs-linux-x64-gnu-$version.tgz"
cp -r "$here/js" "$here/package.json" "$work/engine/"
cp "$engine" "$work/engine/engine.linux-x64.node"
for p in platform runtime engine; do (cd "$work/$p" && npm pack --silent --pack-destination "$work/tarballs" >/dev/null); done

try() { # name, tarball, probe, install steps...
	local dir=$work/app-$1-$RANDOM result
	mkdir -p "$dir"
	cp -r "$here/test/fixtures" "$dir/fixtures"
	cd "$dir"
	echo "{\"private\":true,\"dependencies\":{\"$2\":\"file:$3\"}}" >package.json
	eval "$5" >install.log 2>&1 || { echo "install failed: $(grep -m1 -i error install.log)"; return; }
	result=$(node --input-type=module -e "$4" 2>&1 | grep -v '^ *at ' | grep -m1 -E 'ok|Error' | cut -c1-90)
	echo "${result:-no output}"
}
old='import { createRequire } from "node:module"; const m = createRequire(process.cwd() + "/x.js")("@tevm/runtime-rs"); console.log("ok", m.generateRuntimeJs("{\"C\":{\"abi\":[]}}", "mjs", false, "@tevm/contract").length > 50)'
new='import { createImporter } from "tevm-sol-engine-experiment"; console.log("ok", createImporter({ selector: () => 1 }).generate("fixtures/lib/Owned.sol").code.length > 50)'
while IFS='|' read -r label steps; do
	printf '%-58s | %-60s | %s\n' "$label" \
		"$(try original @tevm/runtime-rs "$work/tarballs/tevm-runtime-rs-$version.tgz" "$old" "$steps")" \
		"$(try engine tevm-sol-engine-experiment "$work/tarballs/tevm-sol-engine-experiment-0.0.0.tgz" "$new" "$steps")"
done <<'ROWS'
npm install|npm install
npm install --omit=optional|npm install --omit=optional
npm ci with --omit=optional, lockfile from a full install|npm install --package-lock-only && npm ci --omit=optional
npm install --libc=musl (image built for Alpine)|npm install --libc=musl
npm install --os=darwin --cpu=arm64 (modules copied from a Mac)|npm install --force --os=darwin --cpu=arm64
ROWS
ls -l "$work"/tarballs/*.tgz | awk '{ n = split($9, p, "/"); print $5, "bytes", p[n] }'
