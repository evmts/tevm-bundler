"""Product: import a Solidity contract in a Vite build, run it, and prove it works.

Contracts are the ones in packages/unplugin/src/e2e.spec.ts. Every output shown was
produced by demo/ on 25 December 2026; see evidence.json, local_runs.
"""
from kit import (ACCENT, BG, GOOD, INK, LINE, MARGIN, MUTED, PANEL, TINT, Scene, mix)

SOURCE = "Contracts: packages/unplugin/src/e2e.spec.ts at d967a8f"
RUN = "Local run, 25 Dec 2026: Node 26.15.1, Vite 8.4.4, solc 0.8.39, bundler built from source at d967a8f"


def step(s, number, text):
    s.dot(MARGIN + 18, 66, 18, ACCENT)
    s.text(MARGIN + 18, 66, str(number), 22, "bold", "#FFFFFF", "mm")
    s.text(MARGIN + 52, 66, text, 34, "bold", anchor="lm", limit=1090)


def goal(s, c):
    s.title("Import a Solidity contract in a Vite build")
    boxes = [("Input", "Counter.s.sol", "a Solidity counter"), ("Action", "vite build", "with one plugin"),
             ("Output", "dist/main.js", "plain JavaScript"), ("Proof", "count: 0 to 2", "in a local EVM")]
    for i, (head, name, note) in enumerate(boxes):
        x, p = 64 + i * 298, c.p(0.2 + i * 0.6)
        s.box(x, 220, 258, 190, mix(BG, PANEL, p), mix(BG, LINE, p))
        if p > 0.05:
            s.text(x + 24, 246, head, 20, fill=mix(BG, ACCENT, p))
            s.text(x + 24, 292, name, 24, "monob", mix(BG, INK, p), limit=214)
            s.text(x + 24, 348, note, 22, fill=mix(BG, MUTED, p))
        if i:
            s.arrow(x - 36, 315, x - 5, 315, c.p(0.1 + i * 0.6), MUTED)
    s.source(SOURCE)


def inputs(s, c):
    step(s, 1, "Start with ordinary Solidity files")
    s.code(64, 124, 400, 442, ["demo/", "  contracts/", "    Counter.s.sol", "    Owned.sol", "  vendor/utils/",
                               "    Math.sol", "  src/main.js", "  remappings.txt", "  vite.config.js"],
           20, "project", hi=(2,))
    s.code(488, 124, 728, 442, [
        'import {Math} from "@utils/Math.sol";',
        'import "./Owned.sol";',
        "",
        "contract Counter is Owned {",
        "  uint256 public count;",
        "",
        "  function increment(uint256 by)",
        "    external returns (uint256) {",
        "    count = Math.add(count, by);",
        "    return count;",
        "  }",
        "}",
    ], 20, "contracts/Counter.s.sol", hi=(0, 1) if c.p(0.6, 0.1) >= 1 else ())
    s.source(SOURCE + ". License, pragma and comments are not shown.")


def config(s, c):
    step(s, 2, "Point the bundler at them")
    s.code(64, 124, 1152, 108, ["@utils/=vendor/utils/"], 22, "remappings.txt", hi=(0,))
    s.code(64, 256, 1152, 310, [
        "import { defineConfig } from 'vite'",
        "import { vitePluginTevm } from '@tevm/vite-plugin'",
        "",
        "export default defineConfig({",
        "  plugins: [vitePluginTevm()],",
        "  build: { ssr: 'src/main.js', minify: false },",
        "  ssr: { external: ['@tevm/contract'] },",
        "})",
    ], 20, "vite.config.js", hi=(1, 4) if c.p(4.2, 0.1) >= 1 else ())
    s.source("The ssr lines make Vite build a file that Node can run. A browser app does not need them.")


def use(s, c):
    step(s, 3, "Import the contract from JavaScript")
    second = c.p(4.4, 0.1) >= 1
    s.code(64, 124, 1152, 330, [
        "import { Counter } from '../contracts/Counter.s.sol'",
        "",
        "console.log(Counter.name)",
        "console.log(Counter.humanReadableAbi)",
        "console.log(Counter.bytecode.slice(0, 12))",
        "const call = Counter.write.increment(2n)",
        "console.log(call.functionName, call.args)",
        "export { Counter }",
    ], 22, "src/main.js", hi=(5,) if second else (0,))
    p = c.p(4.4)
    if p > 0.05:
        s.text(64, 478, "increment(uint256 by)", 24, "mono", mix(BG, MUTED, p))
        s.arrow(384, 492, 440, 492, p, ACCENT)
        s.text(460, 478, "Counter.write.increment(2n)", 24, "mono", mix(BG, INK, p))
    s.source("This prepares a call. It does not send a transaction.")


def build(s, c):
    step(s, 4, "Build it")
    s.code(64, 124, 1152, 246, [
        "$ npx vite build",
        "vite v8.4.4 building ssr environment for production...",
        "✓ 3 modules transformed.",
        "dist/main.js  3.52 kB │ gzip: 0.98 kB",
        "✓ built in 248ms",
    ], 22, "terminal", hi=(4,), reveal=c.p(0.3, 2.4))
    p = c.p(4.6)
    if p > 0.05:
        s.text(64, 398, "Second build, nothing changed", 22, "bold", mix(BG, INK, p))
        s.code(64, 434, 1152, 132, ["$ npx vite build", "✓ built in 44ms"], 22, "terminal", hi=(1,))
    s.source(RUN)


def run(s, c):
    step(s, 5, "Run the bundle")
    s.code(64, 124, 1152, 400, [
        "$ node dist/main.js",
        "Counter",
        "[",
        "  'event OwnerChanged(address indexed previous, address indexed next)',",
        "  'function count() view returns (uint256)',",
        "  'function increment(uint256 by) returns (uint256)',",
        "  'function owner() view returns (address)'",
        "]",
        "0x6080604052",
        "increment [ 2n ]",
    ], 22, "terminal", hi=(8,) if c.p(5.4, 0.1) >= 1 else (3, 4, 5, 6) if c.p(1.6, 0.1) >= 1 else (),
           reveal=c.p(0.2, 1.4))
    s.source(RUN)


def prove(s, c):
    step(s, 6, "Prove the contract works")
    s.code(64, 124, 560, 300, ["$ node evm_run.mjs dist/main.js", "deployed true", "count before 0n", "increment(2n) 2n",
                               "count after 2n"], 24, "terminal, last lines", hi=(4,) if c.p(7.4, 0.1) >= 1 else (),
           reveal=c.p(0.6, 1.0) * 0.4 + c.p(5.2, 1.6) * 0.6)
    s.text(690, 124, "Stored count", 24, "bold")
    done = c.p(7.4)
    s.box(690, 166, 526, 258, mix(PANEL, "#DDF0E6", done), mix(LINE, GOOD, done))
    s.text(953, 290, "2" if done > 0.5 else "0", 140, "bold", GOOD if done > 0.5 else INK, "mm")
    s.text(953, 390, "after increment(2n)" if done > 0.5 else "after deployment", 22, fill=MUTED, anchor="mm")
    s.text(64, 466, "The caller also became the owner, so the constructor in Owned.sol ran too.", 24)
    s.text(64, 508, "Nothing left the machine: no wallet, no network, no real funds.", 24, fill=MUTED)
    s.source("Local run, 25 December 2026: @ethereumjs/evm 10.2.0 executing the bytecode from dist/main.js")


def change(s, c):
    step(s, 7, "Change something, then break something")
    s.text(64, 122, "Edit vendor/utils/Math.sol and rebuild", 24, "bold")
    s.text(64, 164, "Cached artifact, SHA-256", 20, fill=MUTED)
    s.box(64, 196, 360, 64)
    s.text(244, 228, "9224010282f1", 26, "mono", anchor="mm")
    s.arrow(440, 228, 516, 228, c.p(1.0), ACCENT, 3)
    p = c.p(1.5)
    s.box(532, 196, 360, 64, mix(BG, TINT, p), mix(BG, ACCENT, p))
    if p > 0.05:
        s.text(712, 228, "a4246b46804d", 26, "mono", mix(BG, INK, p), "mm")
        s.text(916, 228, "recompiled", 24, "bold", mix(BG, ACCENT, p), "lm")
    p = c.p(5.6)
    if p > 0.05:
        s.text(64, 298, "Add an unfinished contract and rebuild", 24, "bold", mix(BG, INK, p))
        s.code(64, 340, 1152, 226, [
            "ParserError: Expected type name",
            " --> contracts/Broken.sol:2:29:",
            "2 | contract Broken { function (",
            "  |                             ^",
            "✗ Build failed in 87ms",
        ], 22, "vite build, exit code 1", hi=(0,))
    s.source(RUN + ". Path shortened.")


def recap(s, c):
    s.title("How to tell it worked")
    rows = ["vite build finishes and writes dist/main.js", "The printed signatures match your Solidity",
            "bytecode starts with 0x, because the file ends in .s.sol", "The count moves from 0 to 2 in a local EVM"]
    for i, row in enumerate(rows):
        p, y = c.p(0.2 + i * 0.5), 140 + i * 78
        if p > 0.05:
            s.dot(84, y + 26, 15, mix(BG, GOOD, p))
            s.line(77, y + 26, 82, y + 32, "#FFFFFF", 3)
            s.line(82, y + 32, 92, y + 20, "#FFFFFF", 3)
            s.text(120, y + 26, row, 28, fill=mix(BG, INK, p), anchor="lm")
    p = c.p(4.6)
    if p > 0.05:
        s.code(64, 474, 1152, 92, ["$ npm install --save-dev vite @tevm/vite-plugin",
                                  "$ npm install @tevm/contract"], 20)
    s.source("We also ran this demo on npm's 1.0.0-next.148 adapter. It printed the same output.")


SCENES = [
    Scene(9, goal, [(0, "We will import a Solidity counter into JavaScript, build it, and prove it runs."),
                    (5, "The contracts come from the project's own end-to-end test.")]),
    Scene(10, inputs, [(0, "Counter imports a parent contract next to it, and a library through @utils."),
                       (4.8, "The .s.sol ending matters: it asks for bytecode, so the contract can be deployed.")]),
    Scene(8.5, config, [(0, "One line in remappings.txt says which folder @utils stands for."),
                        (4.2, "One plugin in the Vite config takes care of every .sol import.")]),
    Scene(9, use, [(0, "Now import Counter by name, as if it were a JavaScript module."),
                   (4.4, "Each Solidity function gets a helper, such as Counter.write.increment.")]),
    Scene(9, build, [(0, "Run the build. The plugin compiles the counter and both files it imports."),
                     (4.6, "Run it again and it is faster, because the compiled result is cached.")]),
    Scene(10, run, [(0, "Run the output. These signatures come from the compiled contract, not from us."),
                    (5.4, "Code starting 0x6080 is real contract bytecode, ready to deploy.")]),
    Scene(12, prove, [(0, "To prove it, we ran that bytecode in an Ethereum virtual machine on this computer."),
                      (5.2, "The count starts at 0. We call increment with 2, and the stored count becomes 2.")]),
    Scene(12, change, [(0, "Edit the library, and the next build recompiles. The old cached result is not used."),
                       (5.6, "Leave a contract unfinished, and the build fails with the exact line and column.")]),
    Scene(9.5, recap, [(0, "Four signs tell you it worked, from a clean build to a changed count."),
                       (4.6, "To try it yourself, install the adapter and the contract package from npm.")]),
]
