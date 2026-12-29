#!/usr/bin/env python3
"""
TEVM Bundler standalone SMT-LIB2 verification suite.

Generates one self-contained `.smt2` file per theorem into `verify/smt/proofs/` and solves
each with Z3. Every theorem file asserts its hypotheses and the NEGATION of its claim, so the
expected answer is `unsat`: no counterexample exists. Every theorem with hypotheses also gets
a file in `proofs/vacuity/` that asserts only the hypotheses. Its expected answer is `sat`,
which proves the hypotheses do not contradict each other.

Replay any proof by hand:
    z3 verify/smt/proofs/remap_longest_prefix_unique.smt2

Model drift guard: the source text of every modeled production function is hashed and
compared with `verify/smt/model_pins.json`. The Lean models in `verify/lean/` share the same
pins. A changed function fails the suite until a human re-reviews the models and runs
`--update-pins`. A missing pin file also fails. Only `--update-pins` creates it.

The suite fails closed: a missing solver, a timeout, `unknown`, an unexpected answer, a
drifted pin, an unused pin, or a stale generated proof file all exit non-zero.

    python3 verify/smt/run_smt_suite.py              # pins + regenerate + solve everything
    python3 verify/smt/run_smt_suite.py --check      # pins + committed proofs match, no solver
    python3 verify/smt/run_smt_suite.py --update-pins
    python3 verify/smt/run_smt_suite.py --emit-only  # regenerate proof files, no solver

Dependencies: Python 3 standard library and `z3` on PATH.
"""

from __future__ import annotations

import argparse
import dataclasses
import hashlib
import json
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path
from typing import Dict, List, Sequence, Tuple

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
PROOFS = HERE / "proofs"
VACUITY = PROOFS / "vacuity"
PINS_FILE = HERE / "model_pins.json"

CACHE_DIR = "packages/bundler-cache/src/getCacheEntryDir.js"
ARTIFACTS_PATH = "packages/bundler-cache/src/getArtifactsPath.js"
METADATA_PATH = "packages/bundler-cache/src/getMetadataPath.js"
RESOLVE_IMPORT = "packages/resolutions/src/utils/resolveImportPath.js"
FORMAT_PATH = "packages/resolutions/src/utils/formatPath.js"
IS_LOCAL = "packages/resolutions/src/utils/isImportLocal.js"
IS_SOLIDITY = "packages/resolutions/src/utils/isSolidity.js"
SCANNER = "packages/resolutions/src/utils/scanSolidityImports.js"
MODULE_FACTORY = "packages/resolutions/src/moduleFactory.js"
UNPLUGIN = "packages/unplugin/src/tevmUnplugin.js"
HASH_TEXT = "packages/lsp/src/hashText.ts"
LANGUAGE = "packages/lsp/src/language.ts"

# Every production declaration modeled by an SMT theorem or a Lean module.
# `file::name` -> the artifacts that model it.
LEAN_MODELS: Dict[str, List[str]] = {
    f"{CACHE_DIR}::getCacheEntryDir": ["verify/lean/TevmBundlerVerify/CacheConfinement.lean"],
    f"{CACHE_DIR}::escapeReservedFirstSegment": ["verify/lean/TevmBundlerVerify/CacheConfinement.lean"],
    f"{CACHE_DIR}::reservedFirstSegment": ["verify/lean/TevmBundlerVerify/CacheConfinement.lean"],
    f"{ARTIFACTS_PATH}::getArtifactsPath": ["verify/lean/TevmBundlerVerify/CacheConfinement.lean"],
    f"{METADATA_PATH}::getMetadataPath": ["verify/lean/TevmBundlerVerify/CacheConfinement.lean"],
    f"{RESOLVE_IMPORT}::resolveFormatted": ["verify/lean/TevmBundlerVerify/Remapping.lean"],
    f"{RESOLVE_IMPORT}::isWithinRemappingTarget": ["verify/lean/TevmBundlerVerify/Remapping.lean"],
    f"{RESOLVE_IMPORT}::resolveImportPath": ["verify/lean/TevmBundlerVerify/Remapping.lean"],
    f"{FORMAT_PATH}::formatPath": ["verify/lean/TevmBundlerVerify/Remapping.lean"],
    f"{IS_LOCAL}::isImportLocal": ["verify/lean/Oracle/Main.lean"],
    f"{IS_SOLIDITY}::isSolidity": ["verify/lean/TevmBundlerVerify/VirtualModule.lean"],
    f"{SCANNER}::isIdentifierChar": ["verify/lean/TevmBundlerVerify/Scanner.lean"],
    f"{SCANNER}::skipComment": ["verify/lean/TevmBundlerVerify/Scanner.lean"],
    f"{SCANNER}::scanString": ["verify/lean/TevmBundlerVerify/Scanner.lean"],
    f"{SCANNER}::skipString": ["verify/lean/TevmBundlerVerify/Scanner.lean"],
    f"{SCANNER}::parseImportStatement": ["verify/lean/TevmBundlerVerify/Scanner.lean"],
    f"{SCANNER}::scanSolidityImports": ["verify/lean/TevmBundlerVerify/Scanner.lean"],
    f"{MODULE_FACTORY}::moduleFactory": ["verify/lean/TevmBundlerVerify/ImportGraph.lean"],
    f"{UNPLUGIN}::runtimeSidecarExtensions": ["verify/lean/TevmBundlerVerify/VirtualModule.lean"],
    f"{UNPLUGIN}::loadInclude": ["verify/lean/TevmBundlerVerify/VirtualModule.lean"],
    f"{HASH_TEXT}::hashText": ["verify/lean/TevmBundlerVerify/Lsp.lean"],
    f"{LANGUAGE}::language": ["verify/lean/TevmBundlerVerify/Lsp.lean"],
}


@dataclasses.dataclass(frozen=True)
class Theorem:
    name: str
    logic: str
    summary: str
    pins: Tuple[str, ...]
    decls: Tuple[str, ...]
    hyps: Tuple[str, ...]
    claim: str


EXTERNAL = '"__external__"'
RESERVED_RE = f'(re.++ (re.* (str.to_re "_")) (str.to_re {EXTERNAL}))'


def escape_segment(var: str) -> str:
    return f'(ite (str.in_re {var} {RESERVED_RE}) (str.++ "_" {var}) {var})'


ROOT_DIR = '(ite (str.suffixof "/" root) root (str.++ root "/"))'
IS_DIR = (
    '(or (str.suffixof "/" value) (str.suffixof "\\\\" value) '
    '(str.prefixof "/" rest) (str.prefixof "\\\\" rest))'
)
IS_WITHIN = (
    f"(or (= target root) (str.prefixof {ROOT_DIR} target) "
    f"(and (not {IS_DIR}) (str.prefixof root target)))"
)
IS_SOLIDITY_EXPR = '(and (str.suffixof ".sol" f) (not (str.suffixof "/.sol" f)) (not (= f ".sol")))'
PARENT_PREFIX = '(= (str.substr rel 0 3) "../")'
PARENT_SLASH = f'(=> {PARENT_PREFIX} (= (str.indexof rel "/" 0) 2))'
FIRST_SEGMENT = '(ite (str.contains rel "/") (str.substr rel 0 (str.indexof rel "/" 0)) rel)'

THEOREMS: Tuple[Theorem, ...] = (
    Theorem(
        name="hash_text_step_exact_in_float64",
        logic="QF_BV",
        summary="`hash * 31 + codeUnit` stays below 2^53, so JavaScript float64 arithmetic is exact.",
        pins=(f"{HASH_TEXT}::hashText",),
        decls=("(declare-const h (_ BitVec 64))", "(declare-const c (_ BitVec 64))"),
        hyps=("(bvule h #x00000000ffffffff)", "(bvule c #x000000000000ffff)"),
        claim="(bvult (bvadd (bvmul h #x000000000000001f) c) #x0020000000000000)",
    ),
    Theorem(
        name="hash_text_step_matches_u32_wrap",
        logic="QF_BV",
        summary="`(hash * 31 + codeUnit) >>> 0` equals wrapping 32-bit multiply-add.",
        pins=(f"{HASH_TEXT}::hashText",),
        decls=("(declare-const h (_ BitVec 32))", "(declare-const c (_ BitVec 16))"),
        hyps=(),
        claim=(
            "(= ((_ extract 31 0) (bvadd (bvmul ((_ zero_extend 32) h) #x000000000000001f) "
            "((_ zero_extend 48) c))) (bvadd (bvmul h #x0000001f) ((_ zero_extend 16) c)))"
        ),
    ),
    Theorem(
        name="hash_text_last_edit_detected",
        logic="QF_BV",
        summary="Two documents that differ only in the last code unit never share a hash.",
        pins=(f"{HASH_TEXT}::hashText",),
        decls=(
            "(declare-const h (_ BitVec 32))",
            "(declare-const a (_ BitVec 16))",
            "(declare-const b (_ BitVec 16))",
        ),
        hyps=("(distinct a b)",),
        claim=(
            "(distinct (bvadd (bvmul h #x0000001f) ((_ zero_extend 16) a)) "
            "(bvadd (bvmul h #x0000001f) ((_ zero_extend 16) b)))"
        ),
    ),
    Theorem(
        name="remap_longest_prefix_unique",
        logic="QF_SLIA",
        summary="Two remapping keys of equal length that both prefix an import are the same key.",
        pins=(f"{RESOLVE_IMPORT}::resolveImportPath",),
        decls=("(declare-const imp String)", "(declare-const k1 String)", "(declare-const k2 String)"),
        hyps=("(str.prefixof k1 imp)", "(str.prefixof k2 imp)", "(= (str.len k1) (str.len k2))"),
        claim="(= k1 k2)",
    ),
    Theorem(
        name="remap_shorter_match_prefixes_longer",
        logic="QF_SLIA",
        summary="Of two matching keys the shorter prefixes the longer, so longest-first picks the most specific.",
        pins=(f"{RESOLVE_IMPORT}::resolveImportPath",),
        decls=("(declare-const imp String)", "(declare-const k1 String)", "(declare-const k2 String)"),
        hyps=("(str.prefixof k1 imp)", "(str.prefixof k2 imp)", "(<= (str.len k1) (str.len k2))"),
        claim="(str.prefixof k1 k2)",
    ),
    Theorem(
        name="remap_literal_substitution",
        logic="QF_SLIA",
        summary="`value + importPath.slice(key.length)` keeps `value` literally and drops exactly the key.",
        pins=(f"{RESOLVE_IMPORT}::resolveImportPath",),
        decls=(
            "(declare-const imp String)",
            "(declare-const key String)",
            "(declare-const value String)",
            "(declare-const rest String)",
        ),
        hyps=("(str.prefixof key imp)", "(= rest (str.substr imp (str.len key) (- (str.len imp) (str.len key))))"),
        claim=(
            "(and (= imp (str.++ key rest)) (str.prefixof value (str.++ value rest)) "
            "(= (str.len (str.++ value rest)) (- (+ (str.len value) (str.len imp)) (str.len key))))"
        ),
    ),
    Theorem(
        name="remap_within_target_implies_prefix",
        logic="QF_SLIA",
        summary="Every target `isWithinRemappingTarget` accepts starts with the remapping root.",
        pins=(f"{RESOLVE_IMPORT}::isWithinRemappingTarget",),
        decls=(
            "(declare-const root String)",
            "(declare-const target String)",
            "(declare-const value String)",
            "(declare-const rest String)",
        ),
        hyps=(IS_WITHIN,),
        claim="(str.prefixof root target)",
    ),
    Theorem(
        name="remap_directory_target_requires_separator",
        logic="QF_SLIA",
        summary="A directory target accepts only the root itself or a path continuing with `/`: no sibling such as `lib-evil`.",
        pins=(f"{RESOLVE_IMPORT}::isWithinRemappingTarget",),
        decls=(
            "(declare-const root String)",
            "(declare-const target String)",
            "(declare-const value String)",
            "(declare-const rest String)",
        ),
        hyps=(IS_WITHIN, IS_DIR, "(not (= target root))", '(not (str.suffixof "/" root))'),
        claim='(= (str.at target (str.len root)) "/")',
    ),
    Theorem(
        name="is_import_local_dot_segment",
        logic="QF_SLIA",
        summary="A local import begins with a dot or double-dot segment followed by a path separator.",
        pins=(f"{IS_LOCAL}::isImportLocal",),
        decls=("(declare-const p String)",),
        hyps=(),
        claim=(
            r'(= (or (str.prefixof "./" p) (str.prefixof "../" p) '
            r'(str.prefixof ".\u{5c}" p) (str.prefixof "..\u{5c}" p)) '
            r'(or (and (= (str.at p 0) ".") (or (= (str.at p 1) "/") (= (str.at p 1) "\u{5c}"))) '
            r'(and (= (str.substr p 0 2) "..") (or (= (str.at p 2) "/") (= (str.at p 2) "\u{5c}")))))'
        ),
    ),
    Theorem(
        name="is_solidity_requires_basename",
        logic="QF_SLIA",
        summary="An accepted Solidity file name has at least one base-name character that is not `/` before `.sol`.",
        pins=(f"{IS_SOLIDITY}::isSolidity",),
        decls=("(declare-const f String)",),
        hyps=(IS_SOLIDITY_EXPR,),
        claim='(and (>= (str.len f) 5) (not (= (str.at f (- (str.len f) 5)) "/")))',
    ),
    Theorem(
        name="sidecar_dts_probe_disjoint",
        logic="QF_SLIA",
        summary="`<id>.d.ts` is none of the four runtime sidecar paths `loadInclude` probes.",
        pins=(f"{UNPLUGIN}::runtimeSidecarExtensions", f"{UNPLUGIN}::loadInclude"),
        decls=("(declare-const id String)",),
        hyps=(),
        claim=(
            '(and (distinct (str.++ id ".d.ts") (str.++ id ".ts")) (distinct (str.++ id ".d.ts") (str.++ id ".js")) '
            '(distinct (str.++ id ".d.ts") (str.++ id ".mjs")) (distinct (str.++ id ".d.ts") (str.++ id ".cjs")))'
        ),
    ),
    Theorem(
        name="sidecar_dts_file_not_loaded",
        logic="QF_SLIA",
        summary="A `.d.ts` path never ends with `.sol`, so `loadInclude` never compiles a declaration file.",
        pins=(f"{UNPLUGIN}::loadInclude",),
        decls=("(declare-const id String)",),
        hyps=(),
        claim='(not (str.suffixof ".sol" (str.++ id ".d.ts")))',
    ),
    Theorem(
        name="cache_escape_never_external",
        logic="QF_S",
        summary="An escaped first segment is never the `__external__` namespace.",
        pins=(f"{CACHE_DIR}::escapeReservedFirstSegment", f"{CACHE_DIR}::reservedFirstSegment"),
        decls=("(declare-const s String)",),
        hyps=(),
        claim=f"(not (= {escape_segment('s')} {EXTERNAL}))",
    ),
    # Z3 4.15 can time out when prefixof and indexof occur together. Prove
    # the rewrite for every string first, including strings shorter than "../".
    Theorem(
        name="cache_parent_prefix_is_three_characters",
        logic="QF_SLIA",
        summary="The ../ prefix test equals comparing the first three characters with ../.",
        pins=(f"{CACHE_DIR}::getCacheEntryDir",),
        decls=("(declare-const rel String)",),
        hyps=(),
        claim='(= (str.prefixof "../" rel) (= (str.substr rel 0 3) "../"))',
    ),
    # Isolate the index calculation from the segment equality. Z3 4.13.3
    # can otherwise time out even with the substring rewrite above. Prove
    # the exact premise used below for every rel, including short strings.
    Theorem(
        name="cache_outside_predicate_parent_slash",
        logic="QF_SLIA",
        summary="When the first three characters are ../, the first slash is at index two.",
        pins=(f"{CACHE_DIR}::getCacheEntryDir",),
        decls=("(declare-const rel String)",),
        hyps=(),
        claim=PARENT_SLASH,
    ),
    Theorem(
        name="cache_outside_predicate_is_first_segment",
        logic="QF_SLIA",
        summary="`rel === '..' || rel.startsWith('../')` holds exactly when the first segment of `rel` is `..`.",
        pins=(f"{CACHE_DIR}::getCacheEntryDir",),
        decls=("(declare-const rel String)",),
        hyps=(PARENT_SLASH,),
        claim=f'(= (or (= rel "..") {PARENT_PREFIX}) (= {FIRST_SEGMENT} ".."))',
    ),
    Theorem(
        name="module_graph_skip_step_decreases_measure",
        logic="QF_LIA",
        summary="Popping an already-resolved module strictly decreases `stack + remaining weight`.",
        pins=(f"{MODULE_FACTORY}::moduleFactory",),
        decls=("(declare-const stack Int)", "(declare-const weight Int)", "(declare-const stack2 Int)"),
        hyps=("(>= stack 1)", "(>= weight 0)", "(= stack2 (- stack 1))"),
        claim="(and (>= stack2 0) (< (+ stack2 weight) (+ stack weight)))",
    ),
    Theorem(
        name="module_graph_visit_step_decreases_measure",
        logic="QF_LIA",
        summary="Resolving a new module with `d` imports strictly decreases `stack + remaining weight`.",
        pins=(f"{MODULE_FACTORY}::moduleFactory",),
        decls=(
            "(declare-const stack Int)",
            "(declare-const weight Int)",
            "(declare-const d Int)",
            "(declare-const stack2 Int)",
            "(declare-const weight2 Int)",
        ),
        hyps=(
            "(>= stack 1)",
            "(>= d 0)",
            "(>= weight2 0)",
            "(= stack2 (+ (- stack 1) d))",
            "(<= (+ weight2 d 2) weight)",
        ),
        claim="(and (>= stack2 0) (< (+ stack2 weight2) (+ stack weight)))",
    ),
)


# --------------------------------------------------------------------------- pins


def extract_declaration(path: Path, name: str) -> str:
    """Returns the source text of the top-level or member declaration `name`.

    The declaration starts at the line that introduces `name` as a `const`, an object
    property, or a method. It ends at the line where its brackets balance.
    """
    lines = path.read_text(encoding="utf-8").splitlines()
    start = re.compile(
        rf"^\s*(?:export\s+)?(?:const\s+{re.escape(name)}\b|{re.escape(name)}\s*[:(]|async\s+{re.escape(name)}\s*\()"
    )
    matches = [i for i, line in enumerate(lines) if start.match(line)]
    if len(matches) != 1:
        raise LookupError(f"{path}: expected exactly one declaration of `{name}`, found {len(matches)}")
    depth = 0
    out: List[str] = []
    for line in lines[matches[0] :]:
        out.append(line)
        depth += sum(line.count(ch) for ch in "([{") - sum(line.count(ch) for ch in ")]}")
        if depth <= 0:
            return "\n".join(out) + "\n"
    raise LookupError(f"{path}: declaration of `{name}` never closes")


def pin_hash(key: str) -> str:
    rel, name = key.split("::")
    return hashlib.sha256(extract_declaration(REPO / rel, name).encode("utf-8")).hexdigest()[:16]


def modeled_pins() -> Dict[str, List[str]]:
    models: Dict[str, List[str]] = {key: list(value) for key, value in LEAN_MODELS.items()}
    for theorem in THEOREMS:
        for key in theorem.pins:
            models.setdefault(key, []).append(f"verify/smt/proofs/{theorem.name}.smt2")
    return models


def check_pins(update: bool) -> List[str]:
    models = modeled_pins()
    errors: List[str] = []
    current: Dict[str, str] = {}
    for key in sorted(models):
        try:
            current[key] = pin_hash(key)
        except (OSError, LookupError) as exc:
            errors.append(f"pin {key}: {exc}")
    for key, artifacts in models.items():
        for artifact in artifacts:
            if artifact.startswith("verify/lean/") and not (REPO / artifact).is_file():
                errors.append(f"pin {key}: model file {artifact} does not exist")
    if errors:
        return errors
    if update:
        PINS_FILE.write_text(json.dumps(current, indent="\t", sort_keys=True) + "\n", encoding="utf-8")
        print(f"pins: wrote {len(current)} pins to {PINS_FILE.relative_to(REPO)}")
        return []
    if not PINS_FILE.is_file():
        return [f"pins: {PINS_FILE.relative_to(REPO)} is missing; review the models and run --update-pins"]
    try:
        pinned = json.loads(PINS_FILE.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        return [f"pins: {PINS_FILE.relative_to(REPO)} is not valid JSON: {exc}"]
    for key in sorted(set(current) | set(pinned)):
        if key not in pinned:
            errors.append(f"pin {key}: modeled but not pinned")
        elif key not in current:
            errors.append(f"pin {key}: pinned but no model references it")
        elif pinned[key] != current[key]:
            errors.append(
                f"pin {key}: source drifted (pinned {pinned[key]}, now {current[key]}); "
                f"re-review {', '.join(models[key])} then run --update-pins"
            )
    return errors


# --------------------------------------------------------------------------- proofs


def header(theorem: Theorem, kind: str, expected: str) -> List[str]:
    lines = [
        f"; {theorem.name} ({kind})",
        f"; {theorem.summary}",
        "; Models: " + ", ".join(theorem.pins),
        f"; Expected: {expected}",
        "; Generated by verify/smt/run_smt_suite.py. Do not edit.",
        f"(set-logic {theorem.logic})",
    ]
    return lines + list(theorem.decls)


def render_proof(theorem: Theorem) -> str:
    lines = header(theorem, "theorem: hypotheses and negated claim", "unsat")
    lines += [f"(assert {hyp})" for hyp in theorem.hyps]
    lines += [f"(assert (not {theorem.claim}))", "(check-sat)"]
    return "\n".join(lines) + "\n"


def render_vacuity(theorem: Theorem) -> str:
    lines = header(theorem, "vacuity: hypotheses only", "sat")
    lines += [f"(assert {hyp})" for hyp in theorem.hyps]
    lines += ["(check-sat)"]
    return "\n".join(lines) + "\n"


def expected_files(theorems: Sequence[Theorem]) -> Dict[Path, Tuple[str, str]]:
    """Path -> (content, expected solver answer)."""
    files: Dict[Path, Tuple[str, str]] = {}
    for theorem in theorems:
        files[PROOFS / f"{theorem.name}.smt2"] = (render_proof(theorem), "unsat")
        if theorem.hyps:
            files[VACUITY / f"{theorem.name}.smt2"] = (render_vacuity(theorem), "sat")
    return files


def check_committed_proofs() -> List[str]:
    errors: List[str] = []
    files = expected_files(THEOREMS)
    for path, (content, _) in sorted(files.items()):
        rel = path.relative_to(REPO)
        if not path.is_file():
            errors.append(f"proof {rel}: missing; run the suite to regenerate")
        elif path.read_text(encoding="utf-8") != content:
            errors.append(f"proof {rel}: differs from the generator; run the suite to regenerate")
    on_disk = set(PROOFS.glob("*.smt2")) | set(VACUITY.glob("*.smt2"))
    for path in sorted(on_disk - set(files)):
        errors.append(f"proof {path.relative_to(REPO)}: no theorem generates this file")
    return errors


def write_proofs(theorems: Sequence[Theorem], prune: bool) -> Dict[Path, Tuple[str, str]]:
    PROOFS.mkdir(parents=True, exist_ok=True)
    VACUITY.mkdir(parents=True, exist_ok=True)
    files = expected_files(theorems)
    for path, (content, _) in files.items():
        path.write_text(content, encoding="utf-8")
    if prune:
        for path in (set(PROOFS.glob("*.smt2")) | set(VACUITY.glob("*.smt2"))) - set(files):
            path.unlink()
    return files


def solve(z3: str, path: Path, timeout: int) -> Tuple[str, float]:
    started = time.monotonic()
    try:
        result = subprocess.run(
            [z3, f"-T:{timeout}", str(path)], capture_output=True, text=True, timeout=timeout + 10
        )
    except subprocess.TimeoutExpired:
        return "timeout", time.monotonic() - started
    answer = result.stdout.strip().splitlines()[0].strip() if result.stdout.strip() else "no output"
    if result.returncode != 0 and answer in ("sat", "unsat"):
        answer = f"solver exit {result.returncode}"
    return answer, time.monotonic() - started


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--check", action="store_true", help="verify pins and committed proof files; no solver")
    parser.add_argument("--update-pins", action="store_true", help="re-pin modeled sources after review")
    parser.add_argument("--emit-only", action="store_true", help="write the .smt2 files without solving")
    parser.add_argument("--only", default="", help="regex; solve only matching theorems")
    parser.add_argument("--timeout", type=int, default=60, help="per-query solver timeout in seconds")
    parser.add_argument("--list", action="store_true", help="list theorems and pins, then exit")
    args = parser.parse_args()

    names = [theorem.name for theorem in THEOREMS]
    if len(set(names)) != len(names):
        print("FAIL: duplicate theorem names", file=sys.stderr)
        return 1

    if args.list:
        for theorem in THEOREMS:
            print(f"{theorem.name} [{theorem.logic}] {theorem.summary}")
        for key, artifacts in sorted(modeled_pins().items()):
            print(f"pin {key} <- {', '.join(artifacts)}")
        return 0

    errors = check_pins(args.update_pins)
    if args.update_pins and not errors:
        return 0
    if args.check:
        errors += check_committed_proofs()
    if errors:
        for error in errors:
            print(f"FAIL: {error}", file=sys.stderr)
        print(f"smt: {len(errors)} failure(s); no proof was accepted", file=sys.stderr)
        return 1
    pins = len(modeled_pins())
    if args.check:
        print(f"smt --check: {pins} source pins match, {len(expected_files(THEOREMS))} proof files match the generator")
        return 0

    if args.emit_only:
        files = write_proofs(THEOREMS, prune=True)
        print(f"smt --emit-only: wrote {len(files)} proof files; nothing was solved")
        return 0

    z3 = shutil.which("z3")
    if z3 is None:
        print("FAIL: z3 is not on PATH; no proof was checked", file=sys.stderr)
        return 1

    selected = [theorem for theorem in THEOREMS if re.search(args.only, theorem.name)]
    if not selected:
        print(f"FAIL: --only {args.only!r} matches no theorem", file=sys.stderr)
        return 1
    files = write_proofs(selected, prune=not args.only)

    failures = 0
    proved = 0
    vacuity = 0
    for path, (_, expected) in sorted(files.items()):
        answer, seconds = solve(z3, path, args.timeout)
        ok = answer == expected
        failures += 0 if ok else 1
        if ok and expected == "unsat":
            proved += 1
        if ok and expected == "sat":
            vacuity += 1
        status = "ok  " if ok else "FAIL"
        print(f"{status} {path.relative_to(HERE)}: {answer} (expected {expected}, {seconds:.2f}s)")
    version = subprocess.run([z3, "--version"], capture_output=True, text=True).stdout.strip()
    print(
        f"smt: {proved}/{len(selected)} theorems proved unsat, {vacuity} vacuity checks sat, "
        f"{pins} source pins match, {failures} failure(s) [{version}]"
    )
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
