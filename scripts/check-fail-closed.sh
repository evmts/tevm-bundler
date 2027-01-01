#!/usr/bin/env bash
# Proves every verification gate fails closed: each case mutates one file, runs the gate that
# must notice, requires a non-zero exit, and restores the file.
# Each gate must first pass unmutated, so a broken setup is an error and not a rejection.
#
#   scripts/check-fail-closed.sh                      # all cases
#   scripts/check-fail-closed.sh --only pins,safety   # cases that need only python3
#
# Cases and what they need:
#   pins          python3
#   safety        python3
#   hygiene       python3
#   lean          lake (verify/lean already built)
#   differential  node, installed dependencies, built Lean oracle
#   bench         node, installed dependencies, `pnpm build`
set -euo pipefail
cd "$(dirname "$0")/.."

suites="pins,safety,hygiene,lean,differential,bench"
only="$suites"
if [[ "${1:-}" == "--only" ]]; then only="${2:-}"; fi
IFS=',' read -r -a selected <<<"${only:-,}"
for name in "${selected[@]}"; do
	if [[ ",$suites," != *",$name,"* ]]; then
		echo "ERROR: unknown case '$name' in --only '$only'; expected a comma-separated list of: $suites" >&2
		exit 2
	fi
done
wants() { [[ ",$only," == *",$1,"* ]]; }

backup_dir="$(mktemp -d)"
mutated=""
restore() {
	if [[ -n "$mutated" ]]; then
		cp "$backup_dir/original" "$mutated"
		mutated=""
	fi
}
trap 'restore; rm -rf "$backup_dir"' EXIT

baselines=""
# require_baseline <gate command...>: exits unless the gate passes unmutated. Runs each gate once.
require_baseline() {
	case "$baselines" in *"|$*|"*) return 0 ;; esac
	if ! "$@" >"$backup_dir/output" 2>&1; then
		echo "ERROR: the gate fails without a mutation, so a rejection would prove nothing: $*" >&2
		tail -n 5 "$backup_dir/output" >&2
		exit 2
	fi
	baselines="$baselines|$*|"
}

passed=0
# expect_fail <label> <file> <python expression mapping source text `s` to mutated text> <gate command...>
expect_fail() {
	local label="$1" file="$2" mutation="$3"
	shift 3
	require_baseline "$@"
	cp "$file" "$backup_dir/original"
	mutated="$file"
	python3 - "$file" "$mutation" <<'PY'
import pathlib, sys
path = pathlib.Path(sys.argv[1])
s = path.read_text(encoding="utf-8")
mutated_text = eval(sys.argv[2], {"s": s})
if mutated_text == s:
    sys.exit(f"mutation did not change {path}")
path.write_text(mutated_text, encoding="utf-8")
PY
	if "$@" >"$backup_dir/output" 2>&1; then
		restore
		echo "FAIL: $label: the gate passed on a mutated $file"
		tail -n 5 "$backup_dir/output"
		exit 1
	fi
	restore
	passed=$((passed + 1))
	echo "ok   $label: gate rejected the mutation of $file"
}

if wants pins; then
	expect_fail "pin value edited" verify/smt/model_pins.json \
		"__import__('re').sub(r'\"[0-9a-f]{16}\"', '\"0000000000000000\"', s, count=1)" \
		python3 verify/smt/run_smt_suite.py --check
	expect_fail "pin removed" verify/smt/model_pins.json \
		"'\n'.join(line for line in s.split('\n') if 'isSolidity' not in line)" \
		python3 verify/smt/run_smt_suite.py --check
	expect_fail "modeled source edited (isWithinRemappingTarget)" packages/resolutions/src/utils/resolveImportPath.js \
		"s.replace('if (target === root) return true', 'if (target == root) return true')" \
		python3 verify/smt/run_smt_suite.py --check
	expect_fail "modeled source edited (hashText)" packages/lsp/src/hashText.ts \
		"s.replace('hash * 31', 'hash * 33')" \
		python3 verify/smt/run_smt_suite.py --check
	expect_fail "committed proof edited" verify/smt/proofs/remap_longest_prefix_unique.smt2 \
		"s.replace('(assert (not (= k1 k2)))', '(assert (not (= k1 k1)))')" \
		python3 verify/smt/run_smt_suite.py --check
fi

if wants safety; then
	expect_fail "new filesystem write in an audited file" packages/bundler-cache/src/createCache.js \
		"s + '\nexport const leak = (fs) => fs.writeFileSync(\"/tmp/x\", \"\")\n'" \
		python3 scripts/check-safety-audit.py
	expect_fail "new operation in an unaudited file" packages/resolutions/src/utils/formatPath.js \
		"s + '\nexport const cwd = () => process.cwd()\n'" \
		python3 scripts/check-safety-audit.py
	expect_fail "registry signature edited" SAFETY.md \
		"s.replace('\`fs-probe:4, fs-read:4, fs-write:8\`', '\`fs-probe:4, fs-read:4, fs-write:7\`')" \
		python3 scripts/check-safety-audit.py
	expect_fail "executive summary count edited" SAFETY.md \
		"__import__('re').sub(r'(Tracked safety-relevant operations \\| \\*\\*)\\d+', r'\\g<1>1', s)" \
		python3 scripts/check-safety-audit.py
fi

if wants hygiene; then
	expect_fail "sorry in a proof" verify/lean/TevmBundlerVerify/Lsp.lean \
		"s + '\ntheorem unproved : (1 : Nat) = 2 := by sorry\n'" \
		python3 scripts/check-lean-hygiene.py
fi

if wants lean; then
	expect_fail "false #guard" verify/lean/TevmBundlerVerify/Lsp.lean \
		"s.replace('#guard hashText \"a\".toList == 97', '#guard hashText \"a\".toList == 98')" \
		bash -c 'cd verify/lean && lake build --wfail'
	expect_fail "theorem hypothesis weakened until the claim is false" verify/lean/TevmBundlerVerify/Lsp.lean \
		"s.replace('(hh : h < 4294967296) (hu : unit < 65536)', '(hh : h < 4294967296000000) (hu : unit < 65536)')" \
		bash -c 'cd verify/lean && lake build --wfail'
	(cd verify/lean && lake build --wfail >/dev/null)
fi

if wants differential; then
	expect_fail "backslash confinement fix reverted" packages/resolutions/src/utils/resolveImportPath.js \
		"s.replace('formatPath(pathResolve(...segments.map(formatPath)))', 'formatPath(pathResolve(...segments))')" \
		node verify/differential/lean-ts-differential.mjs
	expect_fail "cache namespace escape removed" packages/bundler-cache/src/getCacheEntryDir.js \
		"s.replace(': escapeReservedFirstSegment(relativeEntryPath)', ': relativeEntryPath')" \
		node verify/differential/lean-ts-differential.mjs
	expect_fail "longest-prefix sort reversed" packages/resolutions/src/utils/resolveImportPath.js \
		"s.replace('b.length - a.length', 'a.length - b.length')" \
		node verify/differential/lean-ts-differential.mjs
	expect_fail "scanner consumes the character after a closing quote" packages/resolutions/src/utils/scanSolidityImports.js \
		"s.replace('end: i + 1, closed: true', 'end: i + 2, closed: true')" \
		node verify/differential/lean-ts-differential.mjs
fi

if wants bench; then
	expect_fail "metadata directory diverges from artifacts directory" packages/bundler-cache/src/getMetadataPath.js \
		"s.replace('const dir = getCacheEntryDir(entryModuleId, cwd, cacheDir)', 'const dir = getCacheEntryDir(entryModuleId, cwd, cacheDir) + \"-x\"')" \
		env BENCH_ROUNDS=5 BENCH_WARMUP=1 node bench/run.mjs
	expect_fail "remapping order changes the result" packages/resolutions/src/utils/resolveImportPath.js \
		"s.replace('if (remappingKeys.length > 1) remappingKeys.sort((a, b) => b.length - a.length)', '')" \
		env BENCH_ROUNDS=5 BENCH_WARMUP=1 node bench/run.mjs
fi

echo "fail-closed: $passed/$passed mutations rejected"
