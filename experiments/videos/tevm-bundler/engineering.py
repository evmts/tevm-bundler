"""Engineering: one import of Counter.s.sol, traced through named components.

Code panels quote the repository at d967a8f. EXCERPTS maps each quoted line to its file
so check.py can compare them with the source.
"""
import json
from pathlib import Path

from kit import (ACCENT, BG, GOOD, GREY, INK, LINE, MUTED, PANEL, TINT, WARN, WARN_TINT, Scene, mix)

EV = json.loads((Path(__file__).parent / "evidence.json").read_text())
STAGES = ["unplugin", "base-bundler", "bundler-cache", "resolutions", "compiler", "runtime"]

LOAD = [
    "async load(id) {",
    "  const resolveBytecode = id.endsWith('.s.sol')",
    "",
    "  const { code, modules } = await moduleResolver.resolveEsmModule(id, process.cwd(), false, resolveBytecode)",
    "  …",
    "    this.addWatchFile(module.id)",
    "  …",
    "  return code",
]
CACHE = [
    "const { solcInput, solcOutput, asts, artifacts, modules } =",
    "  cachedResult ??",
    "  (await resolveArtifacts(cacheModulePath, basedir, logger, config, includeAst, includeBytecode, fao, solc))",
]
GRAPH = [
    "while (stack.length) {",
    "  const nextItem = stack.pop()",
    "  …",
    "  if (modules.has(absolutePath)) continue",
]
REMAP = [
    "if (remappingKeys.length > 1) remappingKeys.sort((a, b) => b.length - a.length)",
    "…",
    "const target = resolveFormatted(`${value}${rest}`)",
    "if (!isWithinRemappingTarget(value, rest, target)) {",
]
SELECT = [
    "'*': ['abi', 'userdoc', ...(includeBytecode ? evmBytecode : [])],",
]
EMIT = [
    ": [`export const ${contractName} = createContract(${config});`]",
]
EXCERPTS = {
    "packages/unplugin/src/tevmUnplugin.js": LOAD,
    "packages/base-bundler/src/resolveModuleAsync.js": CACHE,
    "packages/resolutions/src/moduleFactory.js": GRAPH,
    "packages/resolutions/src/utils/resolveImportPath.js": REMAP,
    "packages/compiler/src/compiler/compileContracts.js": SELECT,
    "packages/runtime/src/generateTevmBody.js": EMIT,
}


def rail(s, active):
    for i, name in enumerate(STAGES):
        x, on = 64 + i * 194, i in active
        s.box(x, 104, 178, 36, ACCENT if on else BG, ACCENT if on else LINE, 6)
        s.text(x + 89, 122, name, 18, "bold" if on else "sans", "#FFFFFF" if on else MUTED, "mm")


def overview(s, c):
    s.title("What happens when you import Counter.s.sol?")
    s.code(64, 140, 1152, 70, ["import { Counter } from '../contracts/Counter.s.sol'"], 26)
    notes = [("unplugin", "receives the", "load request"), ("base-bundler", "runs the", "whole job"),
             ("bundler-cache", "looks for a", "valid result"), ("resolutions", "finds every", "imported file"),
             ("compiler", "sends them", "to solc"), ("runtime", "writes the", "JavaScript")]
    for i, (name, a, b) in enumerate(notes):
        x, p = 64 + i * 194, c.p(0.4 + i * 0.45)
        s.box(x, 280, 178, 170, mix(BG, PANEL, p), mix(BG, LINE, p))
        if p > 0.05:
            s.rect(x + 18, 302, 30, 5, mix(BG, ACCENT, p))
            s.text(x + 18, 322, name, 21, "bold", mix(BG, INK, p), limit=150)
            s.lines(x + 18, 368, [a, b], 20, fill=mix(BG, MUTED, p))
        if i:
            s.arrow(x - 15, 365, x - 1, 365, p, MUTED)
    s.text(64, 490, "Each box is an npm package under @tevm. All six live in this repository.", 24)
    s.source("Source: docs/architecture.md at d967a8f")


def load(s, c):
    s.title("Vite asks the plugin to load a file")
    rail(s, (0,))
    second = c.p(5.2, 0.1) >= 1
    s.code(64, 164, 1152, 290, LOAD, 17, "packages/unplugin/src/tevmUnplugin.js", hi=(5,) if second else (1,), gap=1.65)
    p = c.p(0.8)
    s.text(64, 482, "Counter.s.sol", 24, "monob", mix(BG, INK, p))
    s.arrow(272, 497, 328, 497, p, ACCENT)
    s.text(346, 482, "bytecode wanted: true", 24, fill=mix(BG, INK, p))
    p = c.p(5.2)
    if p > 0.05:
        s.text(64, 528, "Watched files", 24, "bold", mix(BG, INK, p))
        s.text(346, 528, "Counter.s.sol, Owned.sol, Math.sol", 24, fill=mix(BG, INK, p))
    s.source("Watched files are asserted in packages/unplugin/src/e2e.spec.ts, which passed in our run")


def cache(s, c):
    s.title("First question: is there a valid cached result?")
    rail(s, (1, 2))
    s.code(64, 160, 1152, 134, CACHE, 16, "packages/base-bundler/src/resolveModuleAsync.js", hi=(1,))
    checks = ["Same cache version", "Same config and solc version", "Same source size and time",
              "Same source hash", "Same artifact hash"]
    for i, check in enumerate(checks):
        p, y = c.p(4.6 + i * 0.5), 318 + i * 51
        s.box(64, y, 440, 42, mix(BG, PANEL, p), mix(BG, LINE, p), 6)
        if p > 0.05:
            s.text(84, y + 21, check, 22, fill=mix(BG, INK, p), anchor="lm")
    p = c.p(7.4)
    if p > 0.05:
        s.arrow(520, 390, 640, 390, p, GOOD, 3)
        s.box(656, 342, 560, 96, mix(BG, "#DDF0E6", p), mix(BG, GOOD, p))
        s.text(680, 362, "All match: hit", 24, "bold", mix(BG, GOOD, p))
        s.text(680, 398, "Reuse the artifacts. solc does not run.", 22, fill=mix(BG, INK, p))
    p = c.p(8.2)
    if p > 0.05:
        s.arrow(520, 502, 640, 502, p, WARN, 3)
        s.box(656, 454, 560, 96, mix(BG, WARN_TINT, p), mix(BG, WARN, p))
        s.text(680, 474, "Any mismatch: miss", 24, "bold", mix(BG, WARN, p))
        s.text(680, 510, "Compile again, starting with the imports.", 22, fill=mix(BG, INK, p))
    s.source("Checks: packages/bundler-cache/src/readArtifacts.js and createCompileFingerprint.js at d967a8f")


def graph(s, c):
    s.title("On a miss, walk every import exactly once")
    rail(s, (3,))
    s.code(64, 160, 560, 178, GRAPH, 19, "packages/resolutions/src/moduleFactory.js", hi=(3,))
    states = [(0.3, ["Counter"], []), (3.0, ["Math", "Owned"], ["Counter"]), (5.4, ["Math"], ["Counter", "Owned"]),
              (7.4, [], ["Counter", "Owned", "Math"])]
    now = [state for state in states if c.p(state[0], 0.05) >= 1 or state is states[0]][-1]
    nodes = {"Counter": (920, 206, "Counter.s.sol"), "Owned": (776, 400, "Owned.sol"), "Math": (1076, 400, "Math.sol")}
    s.arrow(890, 236, 796, 366, c.p(3.0), MUTED)
    s.arrow(950, 236, 1056, 366, c.p(3.0), MUTED)
    for key, (x, y, label) in nodes.items():
        done, waiting = key in now[2], key in now[1]
        if done or waiting:
            fill, edge = (ACCENT, ACCENT) if done else (PANEL, ACCENT)
            s.box(x - 120, y - 30, 240, 60, fill, edge, 8, 2)
            s.text(x, y, label, 22, "bold", "#FFFFFF" if done else INK, "mm")
    s.text(776, 450, "relative import", 18, fill=MUTED, anchor="ma")
    s.text(1076, 450, "@utils remapping", 18, fill=MUTED, anchor="ma")
    for y, head, items in ((370, "Stack", now[1]), (470, "Visited", now[2])):
        s.text(64, y + 20, head, 22, "bold", anchor="lm")
        if not items:
            s.text(170, y + 21, "empty", 20, fill=MUTED, anchor="lm")
        for i, item in enumerate(items):
            s.box(170 + i * 150, y, 138, 42, TINT if head == "Visited" else PANEL, ACCENT, 6)
            s.text(239 + i * 150, y + 21, item, 20, anchor="mm")
    s.source("Order observed by calling moduleFactory on this contract: Counter, then Owned, then Math")


def remap(s, c):
    s.title("Turn @utils into a real path, and keep it inside")
    rail(s, (3,))
    s.code(64, 160, 1152, 178, REMAP, 18, "packages/resolutions/src/utils/resolveImportPath.js",
           hi=(3,) if c.p(5.4, 0.1) >= 1 else (0,))
    s.text(64, 362, "Remapping: @utils/ = vendor/utils/", 22, "bold")
    p = c.p(1.0)
    s.box(64, 404, 480, 62, mix(BG, PANEL, p), mix(BG, LINE, p))
    s.text(84, 435, "@utils/Math.sol", 22, "mono", mix(BG, INK, p), "lm")
    s.arrow(556, 435, 640, 435, c.p(1.6), GOOD, 3)
    p = c.p(2.0)
    s.box(652, 404, 564, 62, mix(BG, "#DDF0E6", p), mix(BG, GOOD, p))
    if p > 0.05:
        s.text(672, 435, "vendor/utils/Math.sol", 22, "mono", mix(BG, INK, p), "lm")
    p = c.p(5.4)
    s.box(64, 488, 480, 62, mix(BG, PANEL, p), mix(BG, LINE, p))
    if p > 0.05:
        s.text(84, 519, "@utils/../../secret.sol", 22, "mono", mix(BG, INK, p), "lm")
    s.arrow(556, 519, 640, 519, c.p(6.0), WARN, 3)
    p = c.p(6.4)
    s.box(652, 488, 564, 62, mix(BG, WARN_TINT, p), mix(BG, WARN, p))
    if p > 0.05:
        s.text(672, 519, "Rejected: CouldNotResolveImportError", 22, "bold", mix(BG, WARN, p), "lm")
    s.source("Both results come from calling resolveImportPath locally on 25 December 2026")


def emit(s, c):
    s.title("Compile once, then write a JavaScript module")
    rail(s, (4, 5))
    s.code(64, 160, 1152, 86, SELECT, 19, "packages/compiler/src/compiler/compileContracts.js")
    s.code(64, 258, 1152, 86, EMIT, 19, "packages/runtime/src/generateTevmBody.js")
    columns = [(0.8, "3 sources", ["Counter.s.sol", "Owned.sol", "Math.sol"]),
               (1.6, "solc output", ["ABI", "user docs", "bytecode"]),
               (5.2, "ES module", ["readable ABI", "bytecode: 0x6080…", "export Counter"])]
    for i, (at, head, rows) in enumerate(columns):
        x, p = 64 + i * 404, c.p(at)
        s.box(x, 366, 344, 200, mix(BG, PANEL, p), mix(BG, LINE, p))
        if p > 0.05:
            s.text(x + 22, 384, head, 24, "bold", mix(BG, ACCENT, p))
            s.lines(x + 22, 430, rows, 22, 1.8, fill=mix(BG, INK, p))
        if i:
            s.arrow(x - 54, 466, x - 6, 466, p, MUTED, 3)
    s.source("Settings and output checked by running compileContract on this contract, 25 December 2026")


def speed(s, c):
    s.title("The cache turns 15 milliseconds into less than one")
    data = EV["benchmark"]["median_ms"]
    s.text(64, 112, "Median time to resolve a three-file contract, in milliseconds", 22, fill=MUTED)
    labels = {"cold cache (async)": ("Cold cache", "solc runs"), "warm cache (async)": ("Warm, async", "used by Vite"),
              "warm cache (sync)": ("Warm, sync", "blocking file reads")}
    for tick in (0, 5, 10, 15):
        x = 320 + tick / 15 * 780
        s.line(x, 160, x, 446, LINE, 1.5)
        s.text(x, 456, str(tick), 18, fill=MUTED, anchor="ma")
    for i, (key, value) in enumerate(data.items()):
        y, (head, note) = 176 + i * 92, labels[key]
        s.text(64, y + 6, head, 24, "bold")
        s.text(64, y + 38, note, 18, fill=MUTED)
        length = value / 15 * 780 * c.p(0.4 + i * 0.4, 1.0)
        s.bar(321, y + 10, length, 42, GREY if i == 0 else ACCENT)
        inside = i == 0
        s.text(321 + length + (-14 if inside else 14), y + 31, f"{value:.2f} ms", 24, "bold",
               INK, "rm" if inside and length > 130 else "lm")
    p = c.p(5.4)
    if p > 0.05:
        s.text(64, 512, "Before timing anything, the benchmark requires byte-identical output from all three.", 24,
               fill=mix(BG, INK, p))
        again = EV["local_runs"]["benchmark_rerun"]["median_ms"]
        s.text(64, 548, f"Our rerun on a shared machine: {again['cold cache (async)']:.2f} ms cold, "
               f"{again['warm cache (async)']:.2f} ms warm.", 22, fill=mix(BG, MUTED, p))
    s.source("Chart: bench/results/latest.json at d967a8f. Maintainers' run, 6 Dec 2026, 30 rounds, Node 26.5.0.")


def closing(s, c):
    s.title("The design in three ideas")
    rows = [("One core", "Every adapter calls the same resolver, compiler and writer."),
            ("Trust nothing stale", "Five checks must pass before a cached result is used."),
            ("Stay inside", "Imports cannot climb out of the folder they are mapped to.")]
    for i, (head, body) in enumerate(rows):
        p, y = c.p(0.2 + i * 0.7), 146 + i * 134
        s.box(64, y, 1152, 108, mix(BG, PANEL, p), mix(BG, LINE, p))
        if p > 0.05:
            s.rect(64 + 28, y + 34, 5, 40, mix(BG, ACCENT, p))
            s.text(116, y + 54, head, 28, "bold", mix(BG, INK, p), "lm")
            s.text(440, y + 54, body, 26, fill=mix(BG, INK, p), anchor="lm", limit=760)
    s.source("Source: evmts/tevm-bundler at d967a8f. Folder confinement applies to directory remappings.")


SCENES = [
    Scene(10, overview, [(0, "One import of a Solidity file passes through six packages before Vite gets JavaScript."),
                         (5.4, "We will follow that single request, using the project's own code.")]),
    Scene(10, load, [(0, "The plugin sees the .s.sol ending and decides that bytecode is needed."),
                     (5.2, "It also tells Vite to watch every Solidity file involved, so edits trigger a rebuild.")]),
    Scene(12.5, cache, [(0, "The bundler asks its cache first. It compiles only if nothing usable comes back."),
                        (4.6, "A cached result must pass every one of these checks to be used.")]),
    Scene(11.5, graph, [(0, "On a miss, it reads the contract and puts each import on a stack."),
                        (5.4, "Files already visited are skipped, so circular imports cannot loop forever.")]),
    Scene(11, remap, [(0, "The longest matching prefix wins, and its folder replaces @utils."),
                      (5.4, "If the path climbs out of that folder, the import is rejected.")]),
    Scene(10.5, emit, [(0, "All three files go to solc together. Bytecode is requested only when needed."),
                       (5.2, "The result becomes a small module that exports the Counter object.")]),
    Scene(11, speed, [(0, "In the project's benchmark, a cold run took 14.86 ms and a warm one 0.95 ms."),
                      (5.4, "Speed counts only if the cached output is identical, byte for byte.")]),
    Scene(8.5, closing, [(0, "One shared core, a strict cache, and imports that stay where they belong."),
                         (4.6, "That is how a Solidity file becomes a JavaScript module.")]),
]
