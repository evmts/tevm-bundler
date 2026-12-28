#!/usr/bin/env python3
"""Enforce complete, up-to-date safety audit coverage in SAFETY.md.

Run from anywhere:

    python3 scripts/check-safety-audit.py             # exit 0 or 1
    python3 scripts/check-safety-audit.py --stats     # coverage and proof-tier summary
    python3 scripts/check-safety-audit.py --dump-json # machine-readable scan output
    python3 scripts/check-safety-audit.py --self-test # run embedded regression tests

What this linter enforces
-------------------------
1. Every production source file under `packages/*/src` and `packages/*/bin` (JavaScript,
   TypeScript, Rust; tests, benchmarks, fixtures, and generated output excluded) is lexically
   scanned with comments and string contents blanked.
2. Every safety-relevant operation is extracted: filesystem writes, reads, and probes, process
   spawns, dynamic code loading, code evaluation, Node module-loader patching, environment and
   working-directory reads, process exits, network access, JSON parsing of external text, and in
   Rust `unsafe`, N-API exports, filesystem calls, process spawns, and panic sites.
3. Every file with at least one operation must appear in `SAFETY.md` between
   `<!-- SAFETY_AUDIT_REGISTRY_START -->` and `<!-- SAFETY_AUDIT_REGISTRY_END -->` with:
     - an exact matching operation signature such as `fs-read:2, fs-write:1`, so adding one
       new operation to an audited file fails CI,
     - no stale or duplicate entries,
     - at least one `[FV]`, `[FUZZ]`, or `[TEST]` proof artifact, each an existing path,
     - a substantive `[ARG]` safety argument of at least 40 characters.
4. The counts in the `SAFETY.md` executive summary, including the per-category line, must equal
   the scanned counts.
"""

from __future__ import annotations

import argparse
import collections
import json
import pathlib
import re
import sys
import unittest

REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
SAFETY_MD = REPO_ROOT / "SAFETY.md"

REGISTRY_START = "<!-- SAFETY_AUDIT_REGISTRY_START -->"
REGISTRY_END = "<!-- SAFETY_AUDIT_REGISTRY_END -->"

SCAN_GLOBS = ("packages/*/src", "packages/*/bin")
SOURCE_SUFFIXES = (".js", ".mjs", ".cjs", ".ts", ".rs")
EXCLUDED_DIRS = {
    "node_modules", "dist", "types", "docs", "fixtures", "target", "bench", "test",
    "__snapshots__", "coverage", "npm",
}
EXCLUDED_FILE = re.compile(
    r"(\.spec\.|\.test\.|\.bench\.|\.d\.ts$|-test\.ts$|^manual-coverage\.|^fuzz_proptest\.rs$|^testing-utils\.)"
)

CALL = r"\s*\("
BARE = r"(?<![.\w$])"
JS_PATTERNS = collections.OrderedDict(
    [
        ("fs-write", re.compile(rf"\b(?:writeFile|writeFileSync|mkdir|mkdirSync|rm|rmSync|unlink|unlinkSync|rename|renameSync|copyFile|copyFileSync){CALL}")),
        ("fs-read", re.compile(rf"\b(?:readFile|readFileSync|readdir|readdirSync|file){CALL}")),
        ("fs-probe", re.compile(rf"\b(?:exists|existsSync|stat|statSync|access|accessSync|realpath|realpathSync){CALL}")),
        ("process-spawn", re.compile(rf"\b(?:spawn|spawnSync|execSync|execFile|execFileSync){CALL}|{BARE}(?:exec|fork){CALL}|\b(?:child_?[pP]rocess|cp)\.(?:exec|fork){CALL}")),
        ("dynamic-load", re.compile(rf"\bcreateRequire{CALL}|{BARE}require{CALL}|\brequire\.resolve{CALL}|{BARE}import{CALL}")),
        ("code-eval", re.compile(rf"{BARE}eval{CALL}|\bnew\s+Function\b|\bvm\.\w+{CALL}")),
        ("loader-patch", re.compile(r"\brequire\.extensions\b|\bModule\._\w+|\b_compile\s*\(|\bonload\.fromText\s*\(")),
        ("env-read", re.compile(r"\bprocess\.env\b")),
        ("cwd-read", re.compile(rf"\bprocess\.cwd{CALL}")),
        ("process-exit", re.compile(rf"\bprocess\.exit{CALL}")),
        ("network", re.compile(rf"{BARE}fetch{CALL}|\bhttps?\.(?:get|request){CALL}|\bXMLHttpRequest\b|\bWebSocket\b")),
        ("json-parse", re.compile(rf"\bJSON\.parse{CALL}")),
    ]
)
RUST_PATTERNS = collections.OrderedDict(
    [
        ("unsafe", re.compile(r"\bunsafe\b")),
        ("napi-export", re.compile(r"#\[napi\b")),
        ("fs", re.compile(rf"\bfs::\w+{CALL}|\bFile::(?:open|create){CALL}|(?<![:\w])read_to_string{CALL}")),
        ("process-spawn", re.compile(rf"\bCommand::new{CALL}")),
        ("panic-site", re.compile(rf"\.unwrap{CALL}\)|\.expect{CALL}|\b(?:panic|unreachable|todo|unimplemented)!{CALL}")),
    ]
)

TIER_TAGS = ("[FV]", "[FUZZ]", "[TEST]", "[ARG]")
PLACEHOLDER = re.compile(r"\b(todo|tbd|fixme|placeholder|lorem)\b", re.IGNORECASE)
MIN_ARGUMENT_CHARS = 40

# A Rust character literal such as `'"'`, `'\\''`, or `'\\u{1F600}'`. A lifetime `'a` has no closing quote.
RUST_CHAR_LITERAL = re.compile(r"'(?:\\(?:u\{[0-9a-fA-F_]+\}|x[0-9a-fA-F]{2}|.)|[^'\\\n])'")

REGEX_PRECEDERS = set("(,=:[!&|?{};+-*%<>~^")
REGEX_KEYWORDS = ("return", "typeof", "case", "in", "of", "void", "throw")


def blank_js(src: str) -> str:
    """Blanks comments and the contents of string, template, and regex literals.

    Code inside `${...}` is kept. Newlines are preserved so offsets map to the same lines.
    """
    out: list[str] = []
    i = 0
    n = len(src)
    last_significant = ""
    last_word = ""
    template_depths: list[int] = []  # open braces inside each active `${...}`

    def blank(text: str) -> str:
        return "".join("\n" if ch == "\n" else " " for ch in text)

    def template_text(start: int) -> int:
        """Blanks template text through the closing backtick or next `${`. Returns the offset after it."""
        j = start
        while j < n:
            if src[j] == "\\":
                j += 2
            elif src[j] == "`":
                out.append(blank(src[start:j]) + "`")
                return j + 1
            elif src.startswith("${", j):
                out.append(blank(src[start:j]) + "${")
                template_depths.append(0)
                return j + 2
            else:
                j += 1
        out.append(blank(src[start:]))
        return n

    while i < n:
        ch = src[i]
        nxt = src[i + 1] if i + 1 < n else ""
        if ch == "/" and nxt == "/":
            end = src.find("\n", i)
            end = n if end == -1 else end
            out.append(blank(src[i:end]))
            i = end
            continue
        if ch == "/" and nxt == "*":
            end = src.find("*/", i + 2)
            end = n if end == -1 else end + 2
            out.append(blank(src[i:end]))
            i = end
            continue
        closes_interpolation = ch == "}" and template_depths[-1:] == [0]
        if ch == "`" or closes_interpolation:
            if closes_interpolation:
                template_depths.pop()
            out.append(ch)
            i = template_text(i + 1)
            last_significant, last_word = out[-1][-1:], ""
            continue
        if template_depths and ch in "{}":
            template_depths[-1] += 1 if ch == "{" else -1
        if ch in "'\"":
            j = i + 1
            while j < n and src[j] != ch:
                if src[j] == "\\":
                    j += 1
                elif src[j] == "\n":
                    break
                j += 1
            j = min(j, n - 1)
            out.append(ch + blank(src[i + 1 : j]) + (src[j] if src[j] == ch else blank(src[j])))
            i = j + 1
            last_significant, last_word = ch, ""
            continue
        if ch == "/" and (last_significant == "" or last_significant in REGEX_PRECEDERS or last_word in REGEX_KEYWORDS):
            j = i + 1
            in_class = False
            while j < n and src[j] != "\n":
                if src[j] == "\\":
                    j += 1
                elif src[j] == "[":
                    in_class = True
                elif src[j] == "]":
                    in_class = False
                elif src[j] == "/" and not in_class:
                    break
                j += 1
            if j < n and src[j] == "/":
                out.append("/" + blank(src[i + 1 : j]) + "/")
                i = j + 1
                last_significant, last_word = "/", ""
                continue
        out.append(ch)
        if not ch.isspace():
            if ch.isalnum() or ch in "_$":
                continues_word = last_word and (src[i - 1].isalnum() or src[i - 1] in "_$")
                last_word = last_word + ch if continues_word else ch
            else:
                last_word = ""
            last_significant = ch
        i += 1
    return "".join(out)


def blank_rust(src: str) -> str:
    """Blanks comments, string contents, and every `#[cfg(test)] mod` block."""
    out: list[str] = []
    i = 0
    n = len(src)

    def blank(text: str) -> str:
        return "".join("\n" if ch == "\n" else " " for ch in text)

    while i < n:
        ch = src[i]
        nxt = src[i + 1] if i + 1 < n else ""
        if ch == "/" and nxt == "/":
            end = src.find("\n", i)
            end = n if end == -1 else end
            out.append(blank(src[i:end]))
            i = end
            continue
        if ch == "/" and nxt == "*":
            end = src.find("*/", i + 2)
            end = n if end == -1 else end + 2
            out.append(blank(src[i:end]))
            i = end
            continue
        raw = re.match(r'r(#*)"', src[i:]) if ch == "r" else None
        if raw:
            close = '"' + raw.group(1)
            end = src.find(close, i + len(raw.group(0)))
            end = n if end == -1 else end + len(close)
            out.append(blank(src[i:end]))
            i = end
            continue
        if ch == '"':
            j = i + 1
            while j < n and src[j] != '"':
                if src[j] == "\\":
                    j += 1
                j += 1
            j = min(j, n - 1)
            out.append('"' + blank(src[i + 1 : j]) + '"')
            i = j + 1
            continue
        char_literal = RUST_CHAR_LITERAL.match(src, i) if ch == "'" else None
        if char_literal:
            out.append(blank(char_literal.group(0)))
            i = char_literal.end()
            continue
        out.append(ch)
        i += 1
    blanked = "".join(out)
    while True:
        test_module = re.search(r"#\[cfg\(test\)\]\s*(?:pub\s+)?mod\s+\w+\s*\{", blanked)
        if not test_module:
            return blanked
        depth = 1
        end = test_module.end()
        while end < len(blanked) and depth > 0:
            depth += {"{": 1, "}": -1}.get(blanked[end], 0)
            end += 1
        blanked = blanked[: test_module.start()] + blank(blanked[test_module.start() : end]) + blanked[end:]


def find_operations(path: pathlib.PurePath, src: str) -> list[tuple[str, int]]:
    """Returns `(category, line number)` for every operation in one source file."""
    if path.suffix == ".rs":
        blanked, patterns = blank_rust(src), RUST_PATTERNS
    else:
        blanked, patterns = blank_js(src), JS_PATTERNS
    return [
        (category, blanked.count("\n", 0, match.start()) + 1)
        for category, pattern in patterns.items()
        for match in pattern.finditer(blanked)
    ]


def scan_source(path: pathlib.PurePath, src: str) -> dict[str, int]:
    """Returns the operation counts of one source file."""
    return dict(collections.Counter(category for category, _ in find_operations(path, src)))


def signature(counts: dict[str, int]) -> str:
    return ", ".join(f"{category}:{counts[category]}" for category in sorted(counts))


def production_files(root: pathlib.Path) -> list[pathlib.Path]:
    files: list[pathlib.Path] = []
    for pattern in SCAN_GLOBS:
        for base in sorted(root.glob(pattern)):
            for path in sorted(base.rglob("*")):
                rel = path.relative_to(root)
                if not path.is_file() or path.suffix not in SOURCE_SUFFIXES:
                    continue
                if EXCLUDED_DIRS.intersection(rel.parts) or EXCLUDED_FILE.search(path.name):
                    continue
                files.append(path)
    return files


def scan_repo(root: pathlib.Path) -> tuple[dict[str, dict[str, int]], int]:
    """Returns `{relative path: counts}` for files with operations, and the scanned file count."""
    scanned = production_files(root)
    result: dict[str, dict[str, int]] = {}
    for path in scanned:
        counts = scan_source(path, path.read_text(encoding="utf-8"))
        if counts:
            result[path.relative_to(root).as_posix()] = counts
    return result, len(scanned)


def parse_registry(text: str) -> tuple[list[dict[str, str]], list[str]]:
    errors: list[str] = []
    if text.count(REGISTRY_START) != 1 or text.count(REGISTRY_END) != 1:
        return [], [f"SAFETY.md must contain exactly one {REGISTRY_START} and one {REGISTRY_END}"]
    body = text.split(REGISTRY_START, 1)[1].split(REGISTRY_END, 1)[0]
    rows: list[dict[str, str]] = []
    for line in body.splitlines():
        line = line.strip()
        if not line.startswith("|") or set(line) <= set("|-: "):
            continue
        cells = [cell.strip() for cell in re.split(r"(?<!\\)\|", line.strip("|"))]
        if cells and cells[0].lower() == "file":
            continue
        if len(cells) != 4:
            errors.append(f"registry row must have 4 cells (file, operations, proofs, argument): {line[:80]}")
            continue
        rows.append({"file": cells[0].strip("`"), "signature": cells[1].strip("`"), "proofs": cells[2], "argument": cells[3]})
    return rows, errors


def proof_paths(proofs: str) -> dict[str, list[str]]:
    """Splits a proofs cell into `{tier: [paths]}`."""
    tiers: dict[str, list[str]] = {}
    current = None
    for token in re.split(r"(\[FV\]|\[FUZZ\]|\[TEST\])", proofs):
        if token in ("[FV]", "[FUZZ]", "[TEST]"):
            current = token
            tiers.setdefault(current, [])
        elif current is not None:
            tiers[current].extend(re.findall(r"`([^`]+)`", token))
    return tiers


def check(root: pathlib.Path, safety_text: str) -> tuple[list[str], dict[str, object]]:
    scanned, scanned_files = scan_repo(root)
    rows, errors = parse_registry(safety_text)
    seen: dict[str, dict[str, str]] = {}
    tier_counts = collections.Counter()
    for row in rows:
        file = row["file"]
        if file in seen:
            errors.append(f"{file}: duplicate registry entry")
            continue
        seen[file] = row
        if file not in scanned:
            errors.append(f"{file}: stale registry entry; the file has no audited operation or no longer exists")
            continue
        expected = signature(scanned[file])
        if row["signature"] != expected:
            errors.append(f"{file}: operation signature drifted; registry `{row['signature']}`, source `{expected}`")
        tiers = proof_paths(row["proofs"])
        if not any(tiers.get(tag) for tag in ("[FV]", "[FUZZ]", "[TEST]")):
            errors.append(f"{file}: needs at least one [FV], [FUZZ], or [TEST] proof artifact")
        for tag, paths in tiers.items():
            if not paths:
                errors.append(f"{file}: {tag} lists no path")
            for proof in paths:
                if not (root / proof).exists():
                    errors.append(f"{file}: {tag} proof `{proof}` does not exist")
            if paths:
                tier_counts[tag] += 1
        argument = row["argument"]
        if not argument.startswith("[ARG]"):
            errors.append(f"{file}: argument must start with [ARG]")
        prose = argument.replace("[ARG]", "").strip()
        if len(prose) < MIN_ARGUMENT_CHARS or PLACEHOLDER.search(prose):
            errors.append(f"{file}: [ARG] must be a substantive safety argument of at least {MIN_ARGUMENT_CHARS} characters")
        else:
            tier_counts["[ARG]"] += 1
    for file in sorted(set(scanned) - set(seen)):
        errors.append(f"{file}: unaudited; add a registry entry with signature `{signature(scanned[file])}`")

    operations = sum(sum(counts.values()) for counts in scanned.values())
    categories = collections.Counter()
    for counts in scanned.values():
        categories.update(counts)
    stats: dict[str, object] = {
        "scanned_files": scanned_files,
        "audited_files": len(scanned),
        "registry_entries": len(seen),
        "operations": operations,
        "categories": dict(sorted(categories.items())),
        "tiers": {tag: tier_counts[tag] for tag in TIER_TAGS},
    }
    summary = {
        "Production source files scanned": scanned_files,
        "Audited files (registry entries)": len(scanned),
        "Tracked safety-relevant operations": operations,
        "Entries backed by `[FV]`": tier_counts["[FV]"],
        "Entries backed by `[FUZZ]`": tier_counts["[FUZZ]"],
        "Entries backed by `[TEST]`": tier_counts["[TEST]"],
        "Entries with an `[ARG]` safety argument": tier_counts["[ARG]"],
    }
    for label, value in summary.items():
        match = re.search(rf"^\|\s*{re.escape(label)}[^|]*\|\s*\*\*(\d+)\*\*", safety_text, re.MULTILINE)
        if not match:
            errors.append(f"executive summary: missing row `{label}`")
        elif int(match.group(1)) != value:
            errors.append(f"executive summary: `{label}` says {match.group(1)}, scan says {value}")
    category_line = re.search(r"^Operations by category: (.+)$", safety_text, re.MULTILINE)
    if not category_line:
        errors.append("executive summary: missing `Operations by category` line")
    else:
        listed = {name: int(count) for name, count in re.findall(r"`([\w-]+)`(?: \(Rust\))? (\d+)", category_line.group(1))}
        for category in sorted(set(listed) | set(categories)):
            if listed.get(category, 0) != categories[category]:
                errors.append(
                    f"executive summary: category `{category}` says {listed.get(category, 0)}, scan says {categories[category]}"
                )
    return errors, stats


class SelfTest(unittest.TestCase):
    def test_comments_and_strings_are_ignored(self) -> None:
        src = "// readFileSync(x)\n/* writeFile(y) */\nconst s = 'process.env'; const t = `eval(1)`\n"
        self.assertEqual(scan_source(pathlib.PurePath("a.js"), src), {})

    def test_operations_are_counted(self) -> None:
        src = "fs.writeFileSync(p, d)\nawait readFile(p)\nif (existsSync(p)) JSON.parse(readFileSync(p, 'utf8'))\n"
        self.assertEqual(
            scan_source(pathlib.PurePath("a.js"), src),
            {"fs-write": 1, "fs-read": 2, "fs-probe": 1, "json-parse": 1},
        )

    def test_regex_literal_with_quote_does_not_hide_code(self) -> None:
        src = "const q = /['\"\\\\]/g\nprocess.cwd()\n"
        self.assertEqual(scan_source(pathlib.PurePath("a.js"), src), {"cwd-read": 1})

    def test_regex_literal_after_keyword_on_a_new_line(self) -> None:
        src = "const a = b\nreturn /'/.test(a) && existsSync(a)\n"
        self.assertEqual(scan_source(pathlib.PurePath("a.js"), src), {"fs-probe": 1})

    def test_template_interpolations_are_scanned(self) -> None:
        src = "const p = `${process.cwd()}/x`\n"
        self.assertEqual(scan_source(pathlib.PurePath("a.js"), src), {"cwd-read": 1})
        nested = "`a ${ok({ a: 1 }) ? `b ${readFileSync(p)}` : '}'} writeFile(x)` + existsSync(q)\n"
        self.assertEqual(scan_source(pathlib.PurePath("a.js"), nested), {"fs-read": 1, "fs-probe": 1})

    def test_method_exec_is_not_a_spawn(self) -> None:
        self.assertEqual(scan_source(pathlib.PurePath("a.js"), "pattern.exec(text)\n"), {})
        self.assertEqual(scan_source(pathlib.PurePath("a.js"), "execSync('ls')\n"), {"process-spawn": 1})
        self.assertEqual(scan_source(pathlib.PurePath("a.js"), "childProcess.execFileSync('ls')\n"), {"process-spawn": 1})
        self.assertEqual(scan_source(pathlib.PurePath("a.js"), "cp.exec('ls')\n"), {"process-spawn": 1})
        self.assertEqual(scan_source(pathlib.PurePath("a.js"), "Effect.fork(task)\n"), {})

    def test_dynamic_load(self) -> None:
        src = "const r = createRequire(import.meta.url)\nr.resolve('x')\nawait import(p)\nimport x from 'y'\n"
        self.assertEqual(scan_source(pathlib.PurePath("a.js"), src), {"dynamic-load": 2})

    def test_rust_scan_skips_tests_and_comments(self) -> None:
        src = (
            '// unsafe\n#[napi]\npub fn f() { std::fs::read_to_string("unsafe").unwrap(); }\n'
            "#[cfg(test)]\nmod tests { fn g() { if x { y.unwrap(); } } }\n"
            "pub fn after() { Command::new(p); }\n"
        )
        self.assertEqual(
            scan_source(pathlib.PurePath("a.rs"), src),
            {"napi-export": 1, "fs": 1, "panic-site": 1, "process-spawn": 1},
        )

    def test_rust_char_literals_do_not_open_strings(self) -> None:
        src = "fn f<'a>(q: &'a str) { let c = b'\"'; let d = '\\''; fs::read_to_string(p); read_to_string(p) }\n"
        self.assertEqual(scan_source(pathlib.PurePath("a.rs"), src), {"fs": 2})

    def test_signature_is_sorted_and_exact(self) -> None:
        self.assertEqual(signature({"fs-write": 2, "cwd-read": 1}), "cwd-read:1, fs-write:2")

    def test_registry_drift_is_reported(self) -> None:
        import tempfile

        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            (root / "packages/p/src").mkdir(parents=True)
            (root / "packages/p/src/a.js").write_text("readFileSync(p)\nreadFileSync(q)\n", encoding="utf-8")
            (root / "packages/p/src/a.spec.ts").write_text("writeFileSync(p)\n", encoding="utf-8")
            summary = (
                "| Production source files scanned | **1** |\n| Audited files (registry entries) | **1** |\n"
                "| Tracked safety-relevant operations | **2** |\n| Entries backed by `[FV]` | **0** |\n"
                "| Entries backed by `[FUZZ]` | **0** |\n| Entries backed by `[TEST]` | **1** |\n"
                "| Entries with an `[ARG]` safety argument | **1** |\n"
                "\nOperations by category: `fs-read` 2.\n"
            )
            argument = "[ARG] Reads only the two paths the caller passes and returns their text unchanged."
            row = "| `packages/p/src/a.js` | `{sig}` | [TEST] `packages/p/src/a.spec.ts` | " + argument + " |"
            good = f"{summary}{REGISTRY_START}\n{row.format(sig='fs-read:2')}\n{REGISTRY_END}\n"
            self.assertEqual(check(root, good)[0], [])
            drifted = good.replace("fs-read:2", "fs-read:1")
            self.assertTrue(any("drifted" in error for error in check(root, drifted)[0]))
            missing = f"{summary}{REGISTRY_START}\n{REGISTRY_END}\n"
            self.assertTrue(any("unaudited" in error for error in check(root, missing)[0]))
            bad_proof = good.replace("a.spec.ts", "gone.spec.ts")
            self.assertTrue(any("does not exist" in error for error in check(root, bad_proof)[0]))
            thin = good.replace(argument, "[ARG] Safe.")
            self.assertTrue(any("substantive" in error for error in check(root, thin)[0]))
            wrong_summary = good.replace("operations | **2**", "operations | **3**")
            self.assertTrue(any("executive summary" in error for error in check(root, wrong_summary)[0]))
            wrong_category = good.replace("`fs-read` 2", "`fs-read` 3")
            self.assertTrue(any("category `fs-read`" in error for error in check(root, wrong_category)[0]))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--stats", action="store_true", help="print coverage and proof-tier counts")
    parser.add_argument("--dump-json", action="store_true", help="print the scan as JSON and exit")
    parser.add_argument("--self-test", action="store_true", help="run embedded regression tests")
    parser.add_argument("--explain", metavar="FILE", help="print every operation found in FILE with its line")
    args = parser.parse_args()

    if args.explain:
        path = (REPO_ROOT / args.explain).resolve()
        lines = path.read_text(encoding="utf-8").splitlines()
        for category, line in sorted(find_operations(path, "\n".join(lines)), key=lambda op: op[1]):
            print(f"{args.explain}:{line}: {category}: {lines[line - 1].strip()}")
        return 0

    if args.self_test:
        suite = unittest.defaultTestLoader.loadTestsFromTestCase(SelfTest)
        return 0 if unittest.TextTestRunner(verbosity=1).run(suite).wasSuccessful() else 1
    if args.dump_json:
        scanned, scanned_files = scan_repo(REPO_ROOT)
        print(json.dumps({"scanned_files": scanned_files, "files": {f: signature(c) for f, c in scanned.items()}}, indent=2))
        return 0
    if not SAFETY_MD.is_file():
        print("FAIL: SAFETY.md is missing", file=sys.stderr)
        return 1
    errors, stats = check(REPO_ROOT, SAFETY_MD.read_text(encoding="utf-8"))
    if args.stats:
        print(json.dumps(stats, indent=2))
    for error in errors:
        print(f"FAIL: {error}", file=sys.stderr)
    if errors:
        print(f"safety audit: {len(errors)} drift error(s)", file=sys.stderr)
        return 1
    print(
        f"safety audit: 0 drift; {stats['audited_files']} audited files, {stats['operations']} operations, "
        f"{stats['scanned_files']} production files scanned"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
