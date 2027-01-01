#!/usr/bin/env python3
"""Run the demo shown in the product video and print what it prints.

python3 demo/run_demo.py --repo BUILT_CHECKOUT --work EMPTY_DIR [--evm DIR_WITH_NODE_MODULES]

BUILT_CHECKOUT is evmts/tevm-bundler at the commit in evidence.json, installed and built.
The Solidity comes from its end-to-end spec, so no project file is copied into this bundle.
"""
import argparse
import hashlib
import re
import shutil
import subprocess
from pathlib import Path

HERE = Path(__file__).resolve().parent
CONTRACTS = ["vendor/utils/Math.sol", "contracts/Owned.sol", "contracts/Counter.s.sol"]
VITE_CONFIG = """import { defineConfig } from 'vite'
import { vitePluginTevm } from '@tevm/vite-plugin'

export default defineConfig({
  plugins: [vitePluginTevm()],
  build: { ssr: 'src/main.js', minify: false },
  ssr: { external: ['@tevm/contract'] },
})
"""
MAIN = """import { Counter } from '../contracts/Counter.s.sol'

console.log(Counter.name)
console.log(Counter.humanReadableAbi)
console.log(Counter.bytecode.slice(0, 12))
const call = Counter.write.increment(2n)
console.log(call.functionName, call.args)
export { Counter }
"""


def run(label, command, cwd, expect=0):
    print(f"\n== {label}", flush=True)
    done = subprocess.run(command, cwd=cwd, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    print(done.stdout.rstrip(), f"\n[exit {done.returncode}]", flush=True)
    if done.returncode != expect:
        raise SystemExit(f"{label}: expected exit {expect}")
    return done.stdout


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--repo", type=Path, required=True)
    parser.add_argument("--work", type=Path, required=True)
    parser.add_argument("--evm", type=Path, help="directory whose node_modules has the packages in demo/package.json")
    args = parser.parse_args()
    repo, work = args.repo.resolve(), args.work.resolve()
    work.mkdir(parents=True)

    spec = (repo / "packages/unplugin/src/e2e.spec.ts").read_text()
    files = {name: re.search(re.escape(f"'{name}': `") + r"(.*?)`,\n", spec, re.S)[1] for name in CONTRACTS}
    files |= {"remappings.txt": "@utils/=vendor/utils/\n", "vite.config.js": VITE_CONFIG, "src/main.js": MAIN,
              "package.json": '{ "private": true, "type": "module" }\n',
              "tsconfig.json": '{ "compilerOptions": { "plugins": [{ "name": "@tevm/ts-plugin" }] } }\n'}
    for name, content in files.items():
        (work / name).parent.mkdir(parents=True, exist_ok=True)
        (work / name).write_text(content)
    (work / "node_modules/@tevm").mkdir(parents=True)
    links = {"@tevm/vite-plugin": repo / "packages/vite", "vite": repo / "packages/vite/node_modules/vite",
             "@tevm/contract": repo / "packages/unplugin/node_modules/@tevm/contract"}
    for name, target in links.items():
        (work / "node_modules" / name).symlink_to(target.resolve())

    vite = ["node", "node_modules/vite/bin/vite.js", "build"]
    artifact = work / ".tevm/contracts/Counter.s.sol/artifacts.json"
    digest = lambda: hashlib.sha256(artifact.read_bytes()).hexdigest()[:12]
    run("first build", vite, work)
    before, written = digest(), artifact.stat().st_mtime_ns
    run("second build, nothing changed", vite, work)
    assert artifact.stat().st_mtime_ns == written, "warm build rewrote the cache"
    out = run("run the bundle", ["node", "dist/main.js"], work)
    assert "function increment(uint256 by) returns (uint256)" in out and "0x6080604052" in out
    if args.evm:
        shutil.copy(HERE / "evm_run.mjs", args.evm / "evm_run.mjs")
        out = run("execute in a local EVM", ["node", "evm_run.mjs", str(work / "dist/main.js")], args.evm)
        assert "count before 0n" in out and "count after 2n" in out

    library = work / "vendor/utils/Math.sol"
    library.write_text(library.read_text().replace("return a + b;", "return a + b + 0;"))
    run("build after editing the library", vite, work)
    print("cached artifact", before, "->", digest())
    assert digest() != before
    (work / "contracts/Broken.sol").write_text("pragma solidity ^0.8.20;\ncontract Broken { function (")
    (work / "src/main.js").write_text('import "../contracts/Broken.sol"\n' + MAIN)
    assert "ParserError" in run("build with a broken contract", vite, work, expect=1)
    print("\nDEMO OK")


if __name__ == "__main__":
    main()
