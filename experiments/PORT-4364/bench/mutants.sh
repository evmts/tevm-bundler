#!/usr/bin/env bash
# Negative control: seeds one defect at a time into a copy of the candidate and requires the
# differential fuzz to notice it. Usage: mutants.sh <empty work dir> <today gnu .node>
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
work=$1 today=$2 missed=0

mutant() { # mutant <name> <file> <python replace arguments: old, new>
	local dir=$work/$1
	mkdir -p "$dir/pkg" "$dir/files"
	cp -r "$here/../solgraph/." "$dir/crate"
	python3 -I - "$dir/crate/src/$2" "$3" "$4" <<'PY' || exit 1
import sys
path, old, new = sys.argv[1:]
text = open(path).read()
assert text.count(old) == 1, f"{old!r} occurs {text.count(old)} times"
open(path, "w").write(text.replace(old, new))
PY
	(cd "$dir/crate" && CARGO_TARGET_DIR=$work/target cargo build --release --quiet) || exit 1
	cp "$here/../solgraph/index.js" "$dir/pkg/"
	cp "$work/target/release/libsolgraph.so" "$dir/pkg/solgraph.linux-x64.node"
	if node "$here/fuzz.cjs" "$today" "$dir/pkg" "$dir/files" 60 >"$dir/log"; then
		echo "MISSED  $1"
		missed=1
	else
		echo "caught  $1: $(tail -1 "$dir/log")"
	fi
}

mutant line-comment-ignores-cr scan.rs "Some(b'/') => Ok(find(src, i + 2, *b\"\\n\\r\"))" "Some(b'/') => Ok(find(src, i + 2, *b\"\\n\"))"
mutant import-inside-braces scan.rs 'i = if open.is_empty() {' 'i = if true {'
mutant string-escape-ignored scan.rs "Some(b'\\\\') => at += 2," "Some(b'\\\\') => at += 1,"
mutant last-equal-prefix-wins resolve.rs 'prefix.len() > len)' 'prefix.len() >= len)'
mutant symlink-escape-allowed resolve.rs 'Ok(_) => return Err(ResolveError::LeavesTarget),' 'Ok(_) => return Ok(()),'
mutant dotdot-escape-allowed resolve.rs 'if !pop(&mut suffix) {' 'if !pop(&mut suffix) && false {'
mutant links-left-in-package-paths resolve.rs 'if stat.is_symlink() {
            let (out, stat)' 'if false {
            let (out, stat)'
mutant pragma-not-skipped scan.rs 'if keyword(b"pragma") {' 'if false {'
mutant quote-not-escaped scan.rs "_ if b == quote => out.extend_from_slice(&[b'\\\\', b])," "_ if b == quote => out.push(b),"
exit $missed
