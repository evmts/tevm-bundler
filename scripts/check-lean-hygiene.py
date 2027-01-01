#!/usr/bin/env python3
"""Comment- and string-aware Lean 4 proof hygiene linter for verify/lean/.

    python3 scripts/check-lean-hygiene.py
    python3 scripts/check-lean-hygiene.py --stats
    python3 scripts/check-lean-hygiene.py --self-test

Blocks every proof-soundness bypass in tracked Lean modules: `sorry`, `admit`, `axiom`,
`native_decide`, `implemented_by`, `unsafe`, and `partial` definitions inside the verified
library (`partial` is allowed only in the oracle executable's I/O loop).

Also fails when a headline theorem count drops to zero or a module has no theorem and no
`#guard`, so an emptied proof file cannot pass silently.
"""

from __future__ import annotations

import argparse
import json
import pathlib
import re
import sys
import unittest

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
LEAN_ROOT = REPO_ROOT / "verify" / "lean"
LIBRARY = "TevmBundlerVerify"
# Modules that hold definitions or tooling only.
NO_THEOREM_REQUIRED = {"TevmBundlerVerify.lean", "TevmBundlerVerify/Audit.lean", "TevmBundlerVerify/AxiomAudit.lean", "Oracle/Main.lean"}

RULES = (
    ("sorry", re.compile(r"\bsorry\b"), "close the proof; `sorry` is forbidden"),
    ("admit", re.compile(r"\badmit\b"), "close the proof; `admit` is forbidden"),
    ("axiom", re.compile(r"^\s*(?:private\s+|protected\s+)?axiom\b"), "prove the claim instead of declaring an `axiom`"),
    ("native_decide", re.compile(r"\bnative_decide\b"), "use kernel-checked `decide`"),
    ("implemented_by", re.compile(r"\bimplemented_by\b"), "remove the `@[implemented_by]` override"),
    ("unsafe", re.compile(r"^\s*(?:private\s+)?unsafe\b"), "`unsafe` definitions are forbidden"),
)
LIBRARY_ONLY_RULES = (
    ("partial", re.compile(r"^\s*(?:private\s+)?partial\s+def\b"), "verified modules must use total definitions"),
)
THEOREM = re.compile(r"^\s*(?:private\s+|protected\s+)?(?:theorem|lemma)\s+")
GUARD = re.compile(r"^\s*#guard\b")
AUDIT = re.compile(r"^\s*#audit_proof\b(.*)$")
# A character literal such as `'"'`, `'\\n'`, `'\\x41'`, or `'\\u03bb'`.
LEAN_CHAR_LITERAL = re.compile(r"'(?:\\(?:x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|.)|[^'\\\n])'")


def strip_lean(src: str) -> str:
    """Blanks nested block comments, line comments, and string and character contents. Keeps line numbers."""
    out: list[str] = []
    depth = 0
    in_string = False
    i = 0
    n = len(src)
    while i < n:
        ch = src[i]
        nxt = src[i + 1] if i + 1 < n else ""
        if in_string:
            if ch == "\\":
                out.append("  ")
                i += 2
                continue
            if ch == '"':
                in_string = False
                out.append(ch)
            else:
                out.append("\n" if ch == "\n" else " ")
            i += 1
            continue
        if ch == "/" and nxt == "-":
            depth += 1
            out.append("  ")
            i += 2
            continue
        if depth > 0:
            if ch == "-" and nxt == "/":
                depth -= 1
                out.append("  ")
                i += 2
                continue
            out.append("\n" if ch == "\n" else " ")
            i += 1
            continue
        if ch == "-" and nxt == "-":
            end = src.find("\n", i)
            end = n if end == -1 else end
            out.append(" " * (end - i))
            i = end
            continue
        # A `'` after an identifier character is part of the name, as in `h'`.
        in_name = i > 0 and (src[i - 1].isalnum() or src[i - 1] in "_'!?")
        char_literal = LEAN_CHAR_LITERAL.match(src, i) if ch == "'" and not in_name else None
        if char_literal:
            out.append("'" + " " * (char_literal.end() - i - 2) + "'")
            i = char_literal.end()
            continue
        if ch == '"':
            in_string = True
        out.append(ch)
        i += 1
    return "".join(out)


def check_file(rel: str, src: str) -> tuple[list[str], dict[str, int]]:
    errors: list[str] = []
    counts = {"theorems": 0, "guards": 0, "audited": 0}
    rules = RULES + (LIBRARY_ONLY_RULES if rel.startswith(LIBRARY) else ())
    for number, line in enumerate(strip_lean(src).splitlines(), start=1):
        for name, pattern, advice in rules:
            if pattern.search(line):
                errors.append(f"{rel}:{number}: {name}: {advice}")
        counts["theorems"] += bool(THEOREM.match(line))
        counts["guards"] += bool(GUARD.match(line))
        audit = AUDIT.match(line)
        if audit:
            counts["audited"] += len(audit.group(1).split())
    if rel not in NO_THEOREM_REQUIRED and counts["theorems"] == 0 and counts["guards"] == 0:
        errors.append(f"{rel}: module has no theorem and no #guard")
    return errors, counts


def check_tree(root: pathlib.Path) -> tuple[list[str], dict[str, object]]:
    errors: list[str] = []
    per_file: dict[str, dict[str, int]] = {}
    for path in sorted(root.rglob("*.lean")):
        if ".lake" in path.parts:
            continue
        rel = path.relative_to(root).as_posix()
        file_errors, counts = check_file(rel, path.read_text(encoding="utf-8"))
        errors += file_errors
        per_file[rel] = counts
    proof_modules = [rel for rel in per_file if rel.startswith(f"{LIBRARY}/") and rel not in NO_THEOREM_REQUIRED]
    totals = {
        "lean_files": len(per_file),
        "proof_modules": len(proof_modules),
        "theorems": sum(c["theorems"] for c in per_file.values()),
        "guards": sum(c["guards"] for c in per_file.values()),
        "axiom_audited_theorems": sum(c["audited"] for c in per_file.values()),
    }
    if totals["theorems"] == 0:
        errors.append("verify/lean contains no theorem")
    if totals["axiom_audited_theorems"] == 0:
        errors.append("verify/lean audits no theorem with #audit_proof")
    return errors, {"totals": totals, "files": per_file}


class SelfTest(unittest.TestCase):
    def test_comments_and_strings_are_ignored(self) -> None:
        src = '/- sorry /- nested admit -/ axiom -/\n-- native_decide\ndef s := "sorry"\ntheorem t : True := trivial\n'
        errors, counts = check_file("TevmBundlerVerify/X.lean", src)
        self.assertEqual(errors, [])
        self.assertEqual(counts["theorems"], 1)

    def test_char_literals_do_not_open_strings(self) -> None:
        for literal in ("'\"'", r"'\"'", r"'\\'"):
            src = f"theorem ok' : True := trivial\ndef q : Char := {literal}\ntheorem bad : False := by sorry\n"
            errors, counts = check_file("TevmBundlerVerify/X.lean", src)
            self.assertEqual(len(errors), 1, literal)
            self.assertIn("sorry", errors[0])
            self.assertEqual(counts["theorems"], 2)

    def test_primed_names_are_not_char_literals(self) -> None:
        src = "theorem t : g h'\"'sorry\" := trivial\n"
        self.assertEqual(check_file("TevmBundlerVerify/X.lean", src)[0], [])

    def test_bypasses_are_reported(self) -> None:
        for bad in ("theorem t : False := by sorry", "axiom a : False", "theorem t : 1 = 1 := by native_decide",
                    "partial def f : Nat := f", "theorem t : True := by admit"):
            errors, _ = check_file("TevmBundlerVerify/X.lean", bad + "\n#guard true\n")
            self.assertEqual(len(errors), 1, bad)

    def test_partial_is_allowed_in_the_oracle_only(self) -> None:
        self.assertEqual(check_file("Oracle/Main.lean", "partial def loop : IO Unit := loop\n")[0], [])

    def test_empty_module_is_reported(self) -> None:
        errors, _ = check_file("TevmBundlerVerify/X.lean", "def x := 1\n")
        self.assertEqual(len(errors), 1)

    def test_audit_count(self) -> None:
        _, counts = check_file("TevmBundlerVerify/AxiomAudit.lean", "#audit_proof a b c\n#audit_proof d\n")
        self.assertEqual(counts["audited"], 4)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--stats", action="store_true", help="print module, theorem, and #guard counts as JSON")
    parser.add_argument("--self-test", action="store_true", help="run embedded regression tests")
    args = parser.parse_args()
    if args.self_test:
        suite = unittest.defaultTestLoader.loadTestsFromTestCase(SelfTest)
        return 0 if unittest.TextTestRunner(verbosity=1).run(suite).wasSuccessful() else 1
    errors, stats = check_tree(LEAN_ROOT)
    if args.stats:
        print(json.dumps(stats, indent=2))
    for error in errors:
        print(f"FAIL: {error}", file=sys.stderr)
    if errors:
        return 1
    totals = stats["totals"]
    print(
        f"lean hygiene: 0 violations; {totals['proof_modules']} proof modules, {totals['theorems']} theorems, "
        f"{totals['guards']} #guard checks, {totals['axiom_audited_theorems']} axiom-audited theorems"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
