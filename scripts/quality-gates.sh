#!/usr/bin/env bash
# Runs every quality gate and prints one `GATE <name> PASS|FAIL` line per gate.
# Exits non-zero if any gate fails.
#
# Needs: node, pnpm, cargo, python3, z3, lake (Lean 4 from verify/lean/lean-toolchain).
#
#   scripts/quality-gates.sh
#   DIFF_RUNS=20000 BENCH_ROUNDS=30 scripts/quality-gates.sh
set -uo pipefail
cd "$(dirname "$0")/.."

logs="$(mktemp -d)"
failed=0
gate() {
	local name="$1"
	shift
	echo "=== $name"
	if "$@" >"$logs/$name.log" 2>&1; then
		echo "GATE $name PASS"
	else
		echo "GATE $name FAIL"
		failed=$((failed + 1))
	fi
	tail -n "${GATE_TAIL:-12}" "$logs/$name.log"
}

gate lint pnpm lint
gate build pnpm build
gate typecheck pnpm --recursive --if-present run typecheck
gate test pnpm test
gate fuzz pnpm test:fuzz
gate audit-self-test python3 scripts/check-safety-audit.py --self-test
gate safety-audit python3 scripts/check-safety-audit.py --stats
gate lean-hygiene python3 scripts/check-lean-hygiene.py
gate smt-check python3 verify/smt/run_smt_suite.py --check
gate smt python3 verify/smt/run_smt_suite.py
gate lean bash -c 'cd verify/lean && lake build --wfail'
gate differential node verify/differential/lean-ts-differential.mjs
gate bench node bench/run.mjs ${BENCH_OUT:+--out "$BENCH_OUT"}
gate fail-closed scripts/check-fail-closed.sh

echo "=== summary"
sed 's/\x1b\[[0-9;]*m//g' "$logs/test.log" | grep -E "Test Files +[0-9]+ passed|Tests +[0-9]+ passed|test result:" || true
grep -hE "^(parity gate|differential|smt|fail-closed|safety audit|lean hygiene):" "$logs"/*.log || true
if [[ "$failed" -eq 0 ]]; then
	echo "quality gates: all passed"
else
	echo "quality gates: $failed failed"
fi
exit "$failed"
