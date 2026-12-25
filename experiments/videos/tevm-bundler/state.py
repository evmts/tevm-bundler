"""State: what TEVM Bundler is, and where it stands on 25 December 2026."""
import json
from datetime import date
from pathlib import Path

from kit import (ACCENT, BG, GOOD, GREY, INK, LINE, MARGIN, MUTED, PANEL, WARN, WARN_TINT,
                 Scene, mix)

EV = json.loads((Path(__file__).parent / "evidence.json").read_text())
NPM = EV["npm_downloads"]["packages"]
VITE = NPM["@tevm/vite-plugin"]


def opening(s, c):
    s.title("Solidity files, imported like modules")
    s.code(64, 170, 500, 250, [
        "import { Counter }",
        "  from './Counter.s.sol'",
        "",
        "Counter.read.count()",
        "Counter.write.increment(2n)",
    ], 22, "your JavaScript", hi=(0, 1))
    s.arrow(584, 295, 696, 295, c.p(0.8), ACCENT, 3)
    p = c.p(1.4)
    if p > 0.05:
        s.box(716, 170, 500, 250, mix(BG, PANEL, p), mix(BG, LINE, p))
        s.text(744, 198, "What you get back", 24, "bold", mix(BG, INK, p))
        for i, row in enumerate(["The contract's name and ABI", "Bytecode, for .s.sol files",
                                 "Read and write helpers"]):
            s.dot(754, 266 + i * 46, 5, mix(BG, ACCENT, p), PANEL)
            s.text(776, 266 + i * 46, row, 24, fill=mix(BG, INK, p), anchor="lm")
    s.text(64, 480, "TEVM Bundler", 30, "bold")
    s.text(64, 524, "State of the project, 25 December 2026", 22, fill=MUTED)
    s.source("Source: github.com/evmts/tevm-bundler at commit d967a8f, 19 December 2026")


def reach(s, c):
    s.title("One pipeline, many places to plug in")
    tools = ["Vite", "Rollup", "esbuild", "webpack", "Rspack", "Bun", "RequireJS"]
    s.text(64, 124, "Build tools", 22, "bold")
    s.text(1216, 124, "Editors and types", 22, "bold", anchor="ra")
    s.box(480, 270, 320, 120, ACCENT, None)
    s.text(640, 316, "@tevm/base-bundler", 24, "bold", "#FFFFFF", "mm")
    s.text(640, 352, "resolve, compile, cache, emit", 18, fill="#FFFFFF", anchor="mm")
    for i, tool in enumerate(tools):
        y = 164 + i * 58
        s.box(64, y, 200, 44)
        s.text(164, y + 22, tool, 22, anchor="mm")
        s.arrow(268, y + 22, 476, 285 + i * 15, c.p(0.3 + i * 0.12), MUTED)
    for i, tool in enumerate(["TypeScript plugin", "Language server", "VS Code extension"]):
        y = 214 + i * 94
        s.box(966, y, 250, 44)
        s.text(1091, y + 22, tool, 22, anchor="mm")
        s.arrow(804, 300 + i * 30, 962, y + 22, c.p(5 + i * 0.2), ACCENT)
    s.source("Source: README.md and docs/architecture.md at d967a8f")


def releases(s, c):
    s.title("The source says 1.0.0. npm does not, yet.")
    start, end = date(2023, 12, 6), date(2026, 12, 25)
    x = lambda day: 84 + (day - start).days / (end - start).days * 1112
    y = 350
    s.line(84, y, 84 + 1112 * c.p(0.2, 1.5), y, INK, 3)
    for year in (2024, 2025, 2026):
        s.line(x(date(year, 1, 1)), y - 7, x(date(year, 1, 1)), y + 7, INK, 2)
        s.text(x(date(year, 1, 1)) + 8, y + 12, str(year), 18, fill=MUTED)
    s.text(64, 124, "Published on npm: @tevm/vite-plugin", 22, "bold")
    s.text(64, 440, "In this repository", 22, "bold")
    npm = [
        (date(2023, 12, 6), "6 Dec 2023", "first release", 0.6, ACCENT, "la"),
        (date(2025, 10, 4), "4 Oct 2025", "1.0.0-next.148, the default install", 14.2, WARN, "ra"),
        (date(2026, 5, 22), "22 May 2026", "1.0.0-rc.151, newest", 9.6, ACCENT, "la"),
    ]
    for day, when, what, at, color, anchor in npm:
        p = c.p(at)
        if p > 0.05:
            px = x(day)
            s.line(px, y, px, y - 110 * p, color, 2)
            s.dot(px, y, 7, color)
            dx = 10 if anchor == "la" else -10
            s.text(px + dx, y - 118, when, 18, fill=mix(BG, MUTED, p), anchor=anchor)
            s.text(px + dx, y - 92, what, 20, "bold", mix(BG, INK, p), anchor=anchor)
    for day, when, what, at in [(date(2026, 7, 30), "30 Jul 2026", "PR #1, release prep", 4.9),
                                (date(2026, 12, 19), "19 Dec 2026", "main is at 1.0.0", 6.2)]:
        p = c.p(at)
        if p > 0.05:
            px, drop = x(day), 80 if day.month == 7 else 150
            s.line(px, y, px, y + drop * p, GOOD, 2)
            s.dot(px, y, 7, GOOD)
            s.text(px - 10, y + drop - 30, when, 18, fill=mix(BG, MUTED, p), anchor="ra")
            s.text(px - 10, y + drop - 6, what, 20, "bold", mix(BG, INK, p), anchor="ra")
    s.source("Sources: registry.npmjs.org/@tevm/vite-plugin; packages/vite/package.json at d967a8f. Read 25 Dec 2026.")


def adoption(s, c):
    s.title("Use is small, and only partly measurable")
    p = c.p(0.2, 1.0)
    s.text(64, 136, "@tevm/vite-plugin on npm", 22, "bold")
    s.text(64, 172, f"{round(VITE['monthly'] * p):,}", 84, "bold", ACCENT)
    s.text(64, 272, "downloads in the last month", 22)
    s.text(64, 336, f"{VITE['weekly']:,}", 52, "bold")
    s.text(64, 402, "downloads in the last week", 22)
    s.text(380, 336, str(VITE["dependents"]), 52, "bold")
    s.text(380, 402, "packages depend on it", 22)
    s.text(64, 470, "Downloads count installs, including automated ones.", 22, fill=MUTED)
    p = c.p(10.2)
    s.box(690, 136, 526, 330, mix(BG, WARN_TINT, p), mix(BG, WARN, p))
    if p > 0.05:
        s.text(720, 164, "Not available to this research", 24, "bold", mix(BG, WARN, p))
        rows = ["GitHub stars, forks and contributors", "Issue and pull request states",
                "npm download history by day", "Named production users"]
        for i, row in enumerate(rows):
            s.text(720, 222 + i * 54, row, 24, fill=mix(BG, INK, p))
    s.source("Source: registry.npmjs.org search results, read 25 December 2026")


def neighbours(s, c):
    s.title("Other typed-contract tools are downloaded far more")
    s.text(64, 118, "npm downloads in the last month", 22, fill=MUTED)
    rows = [("TypeChain", "typechain"), ("Wagmi CLI", "@wagmi/cli"),
            ("Hardhat viem plugin", "@nomicfoundation/hardhat-viem"),
            ("TEVM Vite adapter", "@tevm/vite-plugin")]
    top = NPM["typechain"]["monthly"]
    s.line(330, 162, 330, 536, LINE, 2)
    for i, (label, key) in enumerate(rows):
        y, own, item = 172 + i * 94, key.startswith("@tevm"), NPM[key]
        released = date.fromisoformat(item["released"])
        s.text(64, y + 6, label, 22, "bold")
        s.text(64, y + 36, f"npm latest: {released:%b %Y}", 18, fill=MUTED)
        length = item["monthly"] / top * 720 * c.p(0.3 + i * 0.25, 1.0)
        s.bar(331, y + 10, max(length, 2), 40, ACCENT if own else GREY)
        s.text(331 + max(length, 2) + 14, y + 30, f"{item['monthly']:,}", 24, "bold", anchor="lm")
    s.source("Source: registry.npmjs.org search results, read 25 Dec 2026. The tools overlap but are not identical.")


def quality(s, c):
    s.title("Heavily checked, with one rough edge")
    report = EV["repository"]["maintainer_reported"]
    columns = [
        (64, "Maintainers report", ACCENT, 0.2, [(f"{report['specs_passed']:,}", "specs passed"),
                                                (str(report["lean_theorems"]), "Lean theorems checked")]),
        (456, "We re-ran", GOOD, 4.9, [("5 of 5", "end-to-end tests passed"),
                                      ("3.52 kB", "demo bundle built and ran")]),
    ]
    for x, head, color, at, items in columns:
        p = c.p(at)
        s.box(x, 140, 368, 390, mix(BG, PANEL, p), mix(BG, LINE, p))
        if p > 0.05:
            s.rect(x + 28, 172, 36, 5, mix(BG, color, p))
            s.text(x + 28, 194, head, 24, "bold", mix(BG, INK, p))
            for i, (number, label) in enumerate(items):
                s.text(x + 28, 258 + i * 130, number, 48, "bold", mix(BG, INK, p))
                s.text(x + 28, 320 + i * 130, label, 22, fill=mix(BG, MUTED, p))
    p = c.p(9.4)
    s.box(848, 140, 368, 390, mix(BG, WARN_TINT, p), mix(BG, WARN, p))
    if p > 0.05:
        s.text(876, 194, "Failed for us", 24, "bold", mix(BG, WARN, p))
        s.lines(876, 258, ["import 'tevm'"], 24, face="mono", fill=mix(BG, INK, p))
        s.lines(876, 312, ["A fresh install of tevm", "1.0.0-next.149 did not load:", "a viem export it needs is",
                           "no longer there."], 22, fill=mix(BG, INK, p))
        s.lines(876, 454, ["The bundler itself does", "not need this package."], 20, fill=mix(BG, MUTED, p))
    s.source("Sources: README.md at d967a8f; our local runs on 25 December 2026, Node 26.15.1")


def closing(s, c):
    s.title("What to do with this today")
    rows = [("Try it", "npm's default version, 1.0.0-next.148, passed our demo.", GOOD, 0.2),
            ("Want 1.0", "Build from source for now. A 1.0.1 release branch exists.", ACCENT, 4.4),
            ("Need a node", "Check that tevm imports in your setup before relying on it.", WARN, 5.0)]
    for i, (head, body, color, at) in enumerate(rows):
        p, y = c.p(at), 146 + i * 134
        s.box(64, y, 1152, 108, mix(BG, PANEL, p), mix(BG, LINE, p))
        if p > 0.05:
            s.dot(104, y + 54, 9, mix(BG, color, p), PANEL)
            s.text(136, y + 54, head, 28, "bold", mix(BG, INK, p), "lm")
            s.text(356, y + 54, body, 26, fill=mix(BG, INK, p), anchor="lm", limit=830)
    s.source("Sources: our local runs; branch changeset-release/main at 4e4f233. Read 25 December 2026.")


SCENES = [
    Scene(9, opening, [(0, "TEVM Bundler lets JavaScript import a Solidity contract as a ready-to-use object."),
                       (5.2, "This is where the project stands on 25 December 2026.")]),
    Scene(9.5, reach, [(0, "Seven build tools have an adapter, and all of them share one compile pipeline."),
                      (4.8, "The same pipeline feeds a TypeScript plugin, a language server and VS Code.")]),
    Scene(18, releases, [(0, "The Vite adapter first reached npm in December 2023, from an older TEVM repository."),
                           (4.9, "That code now has its own repository, where packages are marked 1.0.0."),
                           (9.6, "On npm, the newest version is still a release candidate from May 2026."),
                           (14.2, "A plain npm install gives you the October 2025 prerelease.")]),
    Scene(15.5, adoption, [(0, "npm counted 14,127 downloads of the Vite adapter last month, and 673 last week."),
                           (5.5, "Downloads include automated installs, so this is not a number of users."),
                           (10.2, "Stars, contributors and named users could not be confirmed, so we leave them out.")]),
    Scene(14.5, neighbours, [(0, "Teams have other ways to get typed contracts, and those had far more downloads."),
                           (5, "TypeChain leads with 1.7 million, although its last release was in October 2023."),
                           (10, "TEVM Bundler is different: it compiles the Solidity when you import it.")]),
    Scene(14, quality, [(0, "The maintainers report 1,672 passing specs and 90 machine-checked theorems."),
                        (4.9, "We re-ran the end-to-end tests from source, and all five passed."),
                        (9.4, "The companion tevm package did not import after a fresh install.")]),
    Scene(9, closing, [(0, "The published adapter worked in our test project, so you can try it now."),
                       (4.4, "Watch npm for version 1.0, and test the tevm package before you add it.")]),
]
