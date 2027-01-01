#!/usr/bin/env python3
"""Fresh-process timings inside a musl-only root, interleaved between contestants.

Usage: bench.py <musl root> <corpus app> <artifact dir> <run helper> [rounds] [--evict]

The artifact dir holds today.linux-x64-musl.node, improved.linux-x64-musl.node, improved-command
(static), solgraph/ (the package) and ts/ (packages/resolutions/src with its dependencies
installed). Every process is native x86_64 code from a musl-only root, started by run.c, on the
kernel of this glibc machine. --evict drops the file cache of every file involved before each
process, to stand for the first run in a fresh container.
"""

import json
import os
import statistics
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO_DIRS = ["@openzeppelin", "@uniswap", "@chainlink", "solady", "solmate", "@zksync", "@scroll-tech",
             "@eth-optimism", "@layerzerolabs", "seaport-core", "@balancer-labs", "@gnosis.pm"]


def main():
    evict = "--evict" in sys.argv
    args = [arg for arg in sys.argv[1:] if arg != "--evict"]
    root, corpus, artifacts, runner = map(os.path.abspath, args[:4])
    rounds = int(args[4]) if len(args) > 4 else 15
    if os.environ.get("BENCH_NS") != "1":
        os.environ["BENCH_NS"] = "1"
        os.execvp("unshare", ["unshare", "-U", "-r", "-m", sys.executable, "-I", *sys.argv])
    for source, target in [(corpus, "c"), (artifacts, "a"), (HERE, "b"), ("/dev", "dev"), ("/proc", "proc")]:
        os.makedirs(f"{root}/{target}", exist_ok=True)
        subprocess.run(["mount", "--rbind", source, f"{root}/{target}"], check=True)

    node = "/opt/node/nodejs_wheel/bin/node"
    modules = "/c/node_modules"
    changed = f"{modules}/@openzeppelin/contracts/utils/Strings.sol"
    small = [f"{modules}/@openzeppelin/contracts"]
    large = [f"{modules}/{name}" for name in REPO_DIRS]

    def affected(roots):
        job = [node, "/b/jobs/affected.mjs"]
        return {
            "node floor": [node, "-e", "0"],
            "ts package": [*job, "ts", "/a/ts", changed, *roots],
            "today": [*job, "today", "/a/today.linux-x64-musl.node", changed, *roots],
            "improved": [*job, "graph", "/a/improved.linux-x64-musl.node", changed, *roots],
            "improved command": ["/a/improved-command", changed, *roots],
            "solgraph addon": [*job, "graph", "/a/solgraph", changed, *roots],
            "solgraph command": ["/a/solgraph/solgraph.linux-x64.node", "affected", "-c", changed, *roots],
        }

    tasks = [("226 files", affected(small)), ("2736 files", affected(large))]
    out = os.path.join(root, "tmp", "stdout")
    print(f"load before: {os.getloadavg()}", flush=True)
    for title, contestants in tasks:
        for cpus in (4,) if evict else (1, 4):
            samples = {name: [] for name in contestants}
            answers = {}
            names = list(contestants)
            for turn in range(rounds):
                for name in names[turn % len(names):] + names[: turn % len(names)]:
                    if evict:
                        drop_cache(f"{root}/opt/node", f"{root}/lib", f"{root}/usr", corpus, artifacts)
                    line = subprocess.run([runner, root, str(cpus), out, *contestants[name]],
                                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True).stdout
                    status, wall, user, system, rss = map(int, line.split())
                    samples[name].append((wall / 1e6, (user + system) / 1e3, rss / 1024))
                    with open(out) as file:
                        answers[name] = (status, sorted(file.read().split("\n")))
            print(f"\naffected entries, {title}, {cpus} CPU, n={rounds}{', cold file cache' if evict else ''}")
            print(f"{'contestant':<18}{'wall ms (IQR)':>24}{'cpu ms':>10}{'rss MiB':>9}{'entries':>9}  exit")
            for name in names:
                wall = [sample[0] for sample in samples[name]]
                low, mid, high = statistics.quantiles(wall, n=4)
                status, lines = answers[name]
                print(f"{name:<18}{f'{mid:.1f} ({low:.1f}-{high:.1f})':>24}"
                      f"{statistics.median(sample[1] for sample in samples[name]):>10.1f}"
                      f"{max(sample[2] for sample in samples[name]):>9.1f}{sum(map(bool, lines)):>9}  {status}", flush=True)
            same = {name for name in names[1:] if answers[name][1] == answers["solgraph command"][1]}
            print("same answer as the command:", ", ".join(name for name in names if name in same))

    if evict:
        return
    entry = f"{modules}/@openzeppelin/contracts/governance/Governor.sol"
    bindings = {"today": "/a/today.linux-x64-musl.node", "solgraph addon": "/a/solgraph"}
    print(f"\nmoduleFactory, one contract with 29 modules, 4 CPU, n={rounds}")
    rows = {name: [] for name in bindings}
    for _ in range(rounds):
        for name, binding in bindings.items():
            subprocess.run([runner, root, "4", out, node, "/b/jobs/one.cjs", binding, entry], stdout=subprocess.DEVNULL)
            with open(out) as file:
                rows[name].append(json.load(file))
    for name, runs in rows.items():
        middle = {key: round(statistics.median(run[key] for run in runs), 2) for key in ("loadMs", "firstCallMs", "addedThreads")}
        print(f"{name:<18}{json.dumps(middle)} modules={runs[0]['modules']} contents={sorted({run['sorted'] for run in runs})}"
              f" distinct orders={len({run['asReturned'] for run in runs})}/{rounds}")
    print(f"load after: {os.getloadavg()}")


def drop_cache(*trees):
    """Asks the kernel to forget the clean pages of our own files only."""
    for tree in trees:
        for directory, _, files in os.walk(tree):
            for name in files:
                if not name.endswith((".sol", ".node", ".js", ".mjs", "node", "-command", ".so.1", ".so.6")):
                    continue
                try:
                    handle = os.open(os.path.join(directory, name), os.O_RDONLY | os.O_NOFOLLOW)
                except OSError:
                    continue
                os.posix_fadvise(handle, 0, 0, os.POSIX_FADV_DONTNEED)
                os.close(handle)


main()
