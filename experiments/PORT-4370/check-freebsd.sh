#!/bin/sh
# Runs the claims of this experiment on a real FreeBSD x86_64 machine. Nothing is installed or changed.
#
#   npm install --ignore-scripts        (once, in this directory)
#   sh check-freebsd.sh [path to tevm_runtime_rs.freebsd-x64.node]
#
# Elsewhere it runs as a dry run and says so. The last line is PASS or FAIL.
set -u
cd "$(dirname "$0")" || exit 2
failed=0
step() { printf '\n== %s\n' "$1"; }
expect() { # name, expected, actual
	if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: expected $2, got $3"; failed=1; fi
}

step 'Machine'
system=$(uname -s) machine=$(uname -m)
if [ "$system" = FreeBSD ] && [ "$machine" = amd64 ]; then
	echo "FreeBSD $(freebsd-version -u) amd64"
else
	echo "DRY RUN on $system $machine. This is not a FreeBSD result."
fi
command -v node >/dev/null || { echo 'FAIL node is not installed'; exit 1; }
echo "node $(node -p 'process.version + " " + process.platform + "-" + process.arch') modules $(node -p process.versions.modules)"
expect 'node is at least 22.15' true "$(node -p 'const [a, b] = process.versions.node.split(".").map(Number); a > 22 || (a === 22 && b >= 15)')"

step "Today's platform package (information only)"
node -e '
const list = ["@tevm/runtime-rs", process.argv[1]].filter(Boolean)
for (const name of list) {
	try { console.log("loads:", name, Object.keys(require(name)).join(" ")) }
	catch (error) { console.log("does not load:", name, "-", error.message.split("\n")[0]) }
}' "${1:-}"

step 'Generated modules match the bytes recorded on Linux x64'
expect fixtures "$(sed -n 's/^fixtures //p' expected-hashes.txt)" "$(node bench/hash.mjs fixtures)"
if [ -d node_modules/@openzeppelin/contracts ]; then
	expect 'OpenZeppelin 5.6.1' "$(sed -n 's/^openzeppelin //p' expected-hashes.txt)" "$(node bench/hash.mjs node_modules/@openzeppelin/contracts)"
fi

step 'Tests, with solc as the oracle'
if node --test test/*.test.mjs >/dev/null 2>&1; then echo 'ok   node --test'; else echo 'FAIL node --test'; failed=1; fi

step 'Benchmark'
node bench/bench.mjs "${ROUNDS:-5}" "${EDITS:-10}" || failed=1

step 'Result'
if [ "$failed" -eq 0 ]; then echo PASS; else echo FAIL; fi
exit "$failed"
