#!/usr/bin/env bash
# Install and load outcomes for one x86_64 machine: which design still works when the install
# and the run do not see the same libc? Uses the real npm client against a local registry.
# Usage: matrix.sh <empty work dir> <musl root> <today musl .node> <today gnu .node>
#                  <improved musl .node> <improved gnu .node> <solgraph package dir>
# The musl root must hold /opt/node/nodejs_wheel/bin/node (see README) and an empty /app.
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../../.." && pwd)
work=$1 root=$2
crate=$repo/packages/resolutions-rs
mkdir -p "$work/tgz" "$root/app" "$root/npm"

# pack <name> <source dir>: npm pack without scripts
pack() { (cd "$2" && npm pack --silent --ignore-scripts --cache "$work/cache" --pack-destination "$work/tgz" >/dev/null); }

# family <label> <musl binary> <gnu binary>: the parent and platform packages.
# `today` is what release.yml would publish. `improved` drops the libc selector and lets the
# loader try both packages. `bundled` puts both files in the parent, without platform packages.
family() {
	local label=$1 dir=$work/src/$1
	mkdir -p "$dir/parent"
	cp "$crate/index.js" "$crate/index.d.ts" "$dir/parent/"
	node - "$crate" "$dir" "$label" "$2" "$3" <<'JS'
const { copyFileSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const [crate, dir, label, musl, gnu] = process.argv.slice(2)
const read = (path) => JSON.parse(readFileSync(path, 'utf8'))
const rename = (name) => name.replace('@tevm/', `@${label}/`)
const optionalDependencies = {}
for (const [libc, binary] of [['musl', musl], ['gnu', gnu]]) {
	const manifest = read(`${crate}/npm/linux-x64-${libc}/package.json`)
	delete manifest.publishConfig
	if (label === 'improved') delete manifest.libc
	manifest.name = rename(manifest.name)
	mkdirSync(`${dir}/${libc}`, { recursive: true })
	copyFileSync(binary, `${dir}/${libc}/${manifest.main}`)
	writeFileSync(`${dir}/${libc}/package.json`, JSON.stringify(manifest))
	optionalDependencies[manifest.name] = manifest.version
}
const { devDependencies, publishConfig, scripts, files, ...parent } = read(`${crate}/package.json`)
parent.name = rename(parent.name)
parent.optionalDependencies = label === 'bundled' ? {} : optionalDependencies
writeFileSync(`${dir}/parent/package.json`, JSON.stringify(parent))
let loader = readFileSync(`${dir}/parent/index.js`, 'utf8').replaceAll('@tevm/', `@${label}/`)
if (label !== 'today') {
	const from = label === 'improved' ? '@improved/resolutions-rs-linux-x64-' : './'
	loader = `const load = () => {
	const failures = []
	for (const libc of ['musl', 'gnu']) {
		try {
			return require('${from}' + libc)
		} catch (error) {
			failures.push(error)
		}
	}
	throw new Error('Failed to load native binding', { cause: failures })
}
module.exports = load()
`
}
writeFileSync(`${dir}/parent/index.js`, loader)
if (label === 'bundled') {
	copyFileSync(musl, `${dir}/parent/musl.node`)
	copyFileSync(gnu, `${dir}/parent/gnu.node`)
}
JS
	pack "$label" "$dir/parent"
	pack "$label" "$dir/musl"
	pack "$label" "$dir/gnu"
}
family today "$3" "$4"
family improved "$5" "$6"
family bundled "$5" "$6"
pack solgraph "$7"

node "$here/registry.cjs" "$work/tgz" "$work/port" &
server=$!
trap 'kill $server' EXIT
until [ -s "$work/port" ]; do sleep 0.1; done
npm_flags=(--registry "http://127.0.0.1:$(cat "$work/port")" --ignore-scripts --no-audit --no-fund --loglevel error)

glibc_npm() { (cd "$1" && shift && npm "$@" "${npm_flags[@]}" --cache "$work/cache-glibc"); }
# Runs a command inside the musl root with $1 mounted at /app.
musl() {
	local app=$1
	shift
	unshare -U -r -m -p -f bash -c '
		mount --rbind /dev "$1/dev" && mount -t proc proc "$1/proc" && mount --bind "$2" "$1/app" || exit 97
		shell=$(command -v chroot); root=$1; shift 2
		exec env -i HOME=/tmp PATH=/opt/node/nodejs_wheel/bin:/usr/bin:/bin "$shell" "$root" "$@"' _ "$root" "$app" "$@"
}
musl_npm() {
	local app=$1
	shift
	musl "$app" /opt/node/nodejs_wheel/bin/node /opt/node/nodejs_wheel/lib/node_modules/npm/bin/npm-cli.js --prefix /app "$@" "${npm_flags[@]}" --cache /tmp/npm
}
probe='const m=require(process.argv[1]);const f=m.moduleFactoryJs??m.graphJs;Promise.resolve(m.moduleFactoryJs?m.moduleFactoryJs("/x/A.sol","contract A {}",[],[]):m.graphJs([],[],[],[])).then(()=>console.log("works"))'

printf '%-9s | %-44s | %-6s | %s\n' design scenario result 'installed KiB'
for label in today improved bundled solgraph; do
	name=@$label/resolutions-rs
	[ "$label" = solgraph ] && name=solgraph-experiment
	fresh() {
		mkdir -p "$1"
		printf '{"name":"app","private":true,"dependencies":{"%s":"*"}}' "$name" >"$1/package.json"
	}
	row() { # row <scenario> <app dir> <musl|glibc>
		local out
		if [ "$3" = musl ]; then out=$(musl "$2" /opt/node/nodejs_wheel/bin/node -e "$probe" "/app/node_modules/$name" 2>/dev/null); else out=$(node -e "$probe" "$2/node_modules/$name" 2>/dev/null); fi
		printf '%-9s | %-44s | %-6s | %s\n' "$label" "$1" "${out:-FAILS}" "$(du -sk --apparent-size "$2/node_modules" | cut -f1)"
	}
	d=$work/run/$label
	fresh "$d/musl" && musl_npm "$d/musl" install >/dev/null && row 'install on musl, run on musl' "$d/musl" musl
	fresh "$d/glibc" && glibc_npm "$d/glibc" install >/dev/null && row 'install on glibc, run on glibc' "$d/glibc" glibc
	row 'install on glibc, copy to musl stage' "$d/glibc" musl
	row 'install on musl, copy to glibc stage' "$d/musl" glibc
	if [ "$label" = solgraph ]; then
		printf 'contract A {}\n' >"$d/glibc/A.sol"
		out=$(musl "$d/glibc" /app/node_modules/.bin/solgraph affected -c /app/A.sol /app/A.sol 2>/dev/null)
		[ "$out" = /app/A.sol ] && out=works || out=FAILS
		printf '%-9s | %-44s | %-6s |\n' "$label" 'glibc install, npm bin command on musl' "$out"
	fi
	fresh "$d/lock" && cp "$d/glibc/package-lock.json" "$d/lock/" && musl_npm "$d/lock" ci >/dev/null && row 'lockfile from glibc, npm ci on musl' "$d/lock" musl
	fresh "$d/omit" && musl_npm "$d/omit" install --omit=optional >/dev/null && row 'install --omit=optional on musl' "$d/omit" musl
done
