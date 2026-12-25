#!/usr/bin/env python3
"""Interleaved comparison of whole processes: wall clock and peak resident memory, children included.

  TEVM=<built checkout> SOLC=<native solc> KECCAK=<module> python3 bench/run.py <corpus node_modules> [runs]

CASE=<part of a name> runs only the matching cases.
"""
import json, os, statistics, subprocess, sys, tempfile, time

here = os.path.dirname(os.path.abspath(__file__))
corpus, runs = sys.argv[1], int(sys.argv[2]) if len(sys.argv) > 2 else 15
oz, up = f"{corpus}/@openzeppelin/contracts", f"{corpus}/@openzeppelin/contracts-upgradeable"
project = [f"{oz}/{p}.sol" for p in """token/ERC20/ERC20 token/ERC20/extensions/ERC20Permit token/ERC20/extensions/ERC4626 token/ERC721/ERC721
 token/ERC721/extensions/ERC721Enumerable token/ERC1155/ERC1155 access/AccessControl access/Ownable2Step access/manager/AccessManager
 governance/TimelockController governance/Governor governance/extensions/GovernorSettings governance/extensions/GovernorVotes
 proxy/ERC1967/ERC1967Proxy proxy/transparent/TransparentUpgradeableProxy proxy/beacon/BeaconProxy utils/Pausable utils/Multicall
 utils/cryptography/EIP712 finance/VestingWallet""".split()]
governor = f"{up}/governance/GovernorUpgradeable.sol"
CASES = [  # name, mode, files, runs
    ("startup only", "cold", [], runs),
    ("one import, ERC20 (5 files)", "cold", [f"{oz}/token/ERC20/ERC20.sol"], runs),
    ("one import, Governor (28 files)", "cold", [governor], runs),
    ("the same, warm .tevm cache", "warm", [governor], runs),
    ("project with 20 imports", "project", project, max(3, runs // 3)),
    ("declarations for all of OpenZeppelin, one compiler call", "tree", [oz], max(3, runs // 2)),
    ("edit one file under Governor", "edit", [governor, f"{up}/utils/ContextUpgradeable.sol"], max(3, runs // 3)),
]
ARMS = ["today", "improved", "engine"]


def process(arm, mode, files, cache):
    env = dict(os.environ)
    env.pop("CACHE_DIR", None)
    if cache and arm != "engine":
        env["CACHE_DIR"] = cache
    start = time.perf_counter()
    p = subprocess.Popen(["node", f"{here}/arm.mjs", arm, mode, *files], stdout=subprocess.PIPE, env=env)
    out = p.stdout.read()
    _, status, usage = os.wait4(p.pid, 0)
    wall = (time.perf_counter() - start) * 1000
    if status:
        sys.exit(f"{arm} {mode} failed with {status}")
    return wall, usage.ru_maxrss / 1024, json.loads(out)


results = []
for name, mode, files, n in CASES:
    if os.environ.get("CASE", "") not in name:
        continue
    cache = tempfile.mkdtemp(prefix="cache-") if mode == "warm" else None
    if cache:  # fill it once
        for arm in ("today", "improved"):
            os.makedirs(f"{cache}/{arm}")
            process(arm, mode, files, f"{cache}/{arm}")
    samples = {arm: [] for arm in ARMS}
    for i in range(n):
        for arm in ARMS if i % 2 == 0 else ARMS[::-1]:
            samples[arm].append(process(arm, mode, files, cache and f"{cache}/{arm}"))
    hashes = {s[2]["sha256"] for v in samples.values() for s in v}
    print(f"\n{name}  (n={n}, output {'identical' if len(hashes) == 1 else 'DIFFERS'})")
    for arm in ARMS:
        wall = sorted(s[0] for s in samples[arm])
        row = {"case": name, "arm": arm, "n": n, "wallMs": statistics.median(wall), "min": wall[0], "max": wall[-1],
               "rssMB": statistics.median(s[1] for s in samples[arm]), "readyMs": statistics.median(s[2]["readyMs"] for s in samples[arm]),
               "workMs": statistics.median(s[2]["workMs"] for s in samples[arm]), "editMs": statistics.median(s[2].get("editMs", 0) for s in samples[arm]), "identical": len(hashes) == 1}
        results.append(row)
        edit = f"  per edit {row['editMs']:8.2f} ms" if mode == "edit" else ""
        print(f"  {arm:9} wall {row['wallMs']:8.1f} ms  [{row['min']:.0f}..{row['max']:.0f}]  after startup {row['workMs']:8.1f} ms  peak {row['rssMB']:6.0f} MB{edit}")
if os.environ.get("OUT"):
    json.dump(results, open(os.environ["OUT"], "w"), indent=1)
