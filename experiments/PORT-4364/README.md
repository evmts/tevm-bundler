# PORT-4364: `@tevm/resolutions-rs-linux-x64-musl`

Base: `d967a8fc2cb4131ea44c42ede222133ba9324f7b`. Nothing outside this directory changes.

## Decision: STAY

Stay on napi-rs and Solar. A libc-free rewrite is smaller and faster than anything I could build on
today's stack, but not by enough for a user to notice, and it unlocks no install that better
packaging of today's stack cannot.

Three changes on the current stack give the user nearly all of the benefit, in this order:

1. **Publish the binary.** No published version of this package contains one, so on Alpine the
   parent package fails to load.
2. **Put the musl and glibc builds where the loader can try both.** Then a `node_modules` tree
   works after it is copied between Alpine and Debian stages.
3. **Add a whole-repository call.** On 2736 files it is 4.4 times faster than calling today's API
   for each file (152 ms against 669 ms, warm, 1 CPU), and it does not over-report as
   today's does.

The rule that decided this is [below](#decision-rule). It was written before the final timings.

## The job

This package is the musl half of a native binding. Its user is a developer whose Solidity build runs
in Alpine or another slim musl image, usually in CI. No TypeScript package in this repository
imports `@tevm/resolutions-rs`, so they depend on it directly.

Their job is to go from a cold container to a correct import graph for the whole repository, to
decide which contracts to rebuild and test. Two things stop them today:

- **Nothing loads.** On 2026-12-25 the registry has versions 0.0.0 and 1.0.0-rc.151 of this
  package, and neither contains a `.node` file. Installing the parent at `latest`, `next` or `rc` on
  musl succeeds, and then `require` throws "Failed to load native binding".
- **There is no whole-graph call.** The API answers for one contract. A caller has to walk the graph
  in JavaScript, and one file that Solar's parser rejects hides everything below it.

## What was compared

| Contestant | What it is |
| --- | --- |
| today | This repository's crate, built for musl with zig 0.14.1 and cargo-zigbuild as `release.yml` does. The caller walks the graph with `resolveImportsJs`. |
| ts package | `@tevm/resolutions`, which works on Alpine now. The benchmark calls an internal function that the package does not export, which favours it. |
| improved | [`improved/`](improved): the same stack taken as far as I could. napi-rs, the current resolver, Solar's lexer instead of its parser, one shared visited set, memoised lookups, threads, read-ahead, mimalloc. It builds as an addon and as a static musl command. |
| solgraph | [`solgraph/`](solgraph): one ELF file with no libc, no thread-local storage and no interpreter. musl Node, glibc Node and Bun load it as an addon, and the kernel starts the same file as a command. |

`solgraph` answers three calls: `graph(roots, { changed })`, and `moduleFactoryJs` and
`resolveImportsJs` with today's arguments and results. As a command:

```sh
git diff --name-only main | solgraph affected -c - contracts   # entries to rebuild
solgraph graph contracts                                       # the graph as JSON
```

## Results

All musl numbers come from native x86_64 musl processes, not emulation. See "How musl code ran".

### Install and run

Real `npm` against a local registry, with packages packed from this repository
([`matrix.sh`](bench/matrix.sh)). The "published" column used registry.npmjs.org.

| Scenario | published | today, if it shipped a binary | improved, two packages | improved, both files in the parent | solgraph |
| --- | --- | --- | --- | --- | --- |
| install on musl, run on musl | fails | works | works | works | works |
| install on glibc, run on glibc | not run | works | works | works | works |
| `node_modules` copied from glibc to musl | not run | fails | works | works | works |
| `node_modules` copied from musl to glibc | not run | fails | works | works | works |
| lockfile from glibc, `npm ci` on musl | not run | works | works | works | works |
| `--omit=optional` on musl | not run | fails | fails | works | works |
| installed size on musl | 0 binaries | 2.0 MiB | 4.7 MiB | 4.7 MiB | 0.13 MiB |

The glibc half of both improved columns is today's glibc build. Whether a file loads depends only on
how it is linked, and disk limits ruled out another build.

### Affected entries for a whole repository

The question is "which files reach `utils/Strings.sol`?", asked in a fresh process each time. The
small tree is OpenZeppelin Contracts 5.6.1. The large one is twelve npm packages.

Median wall time in ms, with the interquartile range. "Warm" is n = 15, "cold" is n = 9 with every
involved file evicted from the page cache first. All runs were interleaved.

| | 226 files, 1 CPU, warm | 2736 files, 1 CPU, warm | 2736 files, 4 CPUs, warm | 2736 files, 4 CPUs, cold | peak memory, 2736 files, 4 CPUs, warm |
| --- | --- | --- | --- | --- | --- |
| Node start-up alone | 32.0 (29.8-37.4) | 33.8 (30.9-35.5) | 36.2 (31.3-38.5) | 90.2 (85.7-105.1) | 46 MiB |
| ts package | 383.7 (371.3-430.8) | 1116.8 (1069.3-1239.5) | 954.3 (913.3-998.0) | 1360.7 (1297.0-1405.7) | 148 MiB |
| today | 104.9 (100.3-113.7) | 668.5 (636.9-764.3) | 873.8 (798.2-995.1) | 1101.9 (1085.5-1190.7) | 92 MiB |
| improved, addon | 69.1 (63.7-80.1) | 151.5 (147.8-167.4) | 153.0 (137.5-159.9) | 237.8 (222.1-246.3) | 95 MiB |
| improved, command | 8.0 (7.4-8.6) | 91.9 (78.4-106.0) | 103.2 (94.0-117.5) | 114.7 (109.1-122.0) | 41 MiB |
| solgraph, addon | 66.6 (62.7-70.3) | 105.8 (101.7-107.7) | 112.4 (100.3-120.1) | 196.8 (184.3-214.3) | 59 MiB |
| solgraph, command | 2.9 (2.7-3.3) | 36.1 (34.8-40.7) | 39.0 (34.9-41.9) | 58.4 (54.7-65.0) | 7 MiB |

Median user plus system CPU time in ms for the large tree, warm:

| | 1 CPU | 4 CPUs |
| --- | --- | --- |
| today | 666 | 2442 |
| improved, addon | 130 | 160 |
| improved, command | 86 | 110 |
| solgraph, addon | 89 | 89 |
| solgraph, command | 36 | 39 |

- `today` reports 656 files here. The other five report the same 624. The 32 extra are files
  whose graph reaches a source that Solar's parser rejects, so the caller has to assume the worst.
- Threads did not help the improved contestant on this machine: it was no faster on 4 CPUs than on 1
  in any warm row. Removing them could only strengthen the decision.
- The machine was shared. The load average was 1.2 before the warm runs and 2.2 to 2.7 around the
  cold ones.

### One contract, the call that exists today

`moduleFactoryJs` for OpenZeppelin's `Governor.sol`, 29 modules, fresh musl Node, 4 CPUs, n = 15,
medians.

| | load | first call | threads added | distinct key orders in 15 runs |
| --- | --- | --- | --- | --- |
| today | 1.0 ms | 23.9 ms | 11 | 15 |
| solgraph | 1.8 ms | 2.1 ms | 0 | 1 |

Both return the same module contents. Today's key order comes from a Rust `HashMap`, so output built
by iterating over it differs from run to run. The improved contestant does not change this call.

### Correctness

Today's binding is the reference, and all of this ran on musl Node with the final build.

| Check | Result |
| --- | --- |
| 4038 real files through `resolveImportsJs` and `moduleFactoryJs`, with and without remappings and a library directory | Whenever today returns a result, solgraph returns the same one. Every other file fails in both, except 35 calls per configuration that only solgraph answers. |
| 246,102 generated cases from [`fuzz.cjs`](bench/fuzz.cjs), seeds 4364 and 99, 700 projects each | 0 `laxer`, 0 `lost`, 0 `different` |
| Affected entries for 3 changed files on both trees | ts package, both improved builds and both solgraph forms agree |
| 9 seeded defects ([`mutants.sh`](bench/mutants.sh), run on glibc) | The fuzzer catches all 9 |
| 5 contract tests on musl Node, musl Bun and glibc Node, and 15 Rust unit tests on glibc | All pass |
| An empty root, with no Node and no libc | The solgraph and improved commands both run and agree |

The 35 extra answers are for files with a syntax error, or syntax Solar does not accept, that does
not affect their imports.

The fuzzer found two defects in earlier builds of solgraph, 4 cases in 87,942 and then 1 in 122,958.
Both were about text inside a damaged `pragma`. Both are fixed, and the generator and a seeded
defect now cover them.

It also found that today's answer is not stable. When a project spells one path in two ways, the
module map depends on which concurrent load ends first: the same call gave one result 875 times and
another 1125 times in 2000. solgraph always gave one of the two. The fuzzer accepts such a mismatch,
as `unstable`, only after today's binding itself returns the candidate's exact answer.

## How musl code ran

The host is Ubuntu with glibc. [`musl.sh`](bench/musl.sh) makes a user, mount and pid namespace
without privileges and changes root to a tree that holds only:

- `/lib/ld-musl-x86_64.so.1`: musl 1.2.5 from Ubuntu's `musl_1.2.5-3build1_amd64.deb`
  (sha256 `ab4117a9…c5b3`)
- `/opt/node`: Node 24.19.0 linked to musl, from the PyPI wheel
  `nodejs_wheel_binaries-24.19.0-…-musllinux_1_2_x86_64.whl` (sha256 `28d078b2…ba4c`)
- `/opt/bun`: Bun 1.5.0 from `@oven/bun-linux-x64-musl` (sha256 `d31abd0a…a87d`)

Node reports no `glibcVersionRuntime` there, and lists `/lib/ld-musl-x86_64.so.1` among its shared
objects. This is musl on a glibc distribution's kernel, not an Alpine image: `dl-cdn.alpinelinux.org`
was refused by the network policy, so no Alpine package or image was used.

## Differences from today's binding

1. Syntax errors that do not affect imports are accepted and left to the compiler.
2. `import "fs"` and other Node built-in names are unresolved, where today returns `"fs"`.
3. An import never tries extra extensions (`.js`, `.json`, `.node`), a `package.json` `main` or an
   index file.
4. Error text differs. Errors carry a stable `code`: `SOLGRAPH_READ`, `SOLGRAPH_SYNTAX`,
   `SOLGRAPH_UNRESOLVED` or `SOLGRAPH_ARGUMENT`.
5. The `*Js` functions return promises but do the work before returning, on the calling thread.
6. An internal panic ends the process.

`affected` reads the current tree only. If a deleted file's import now resolves to another file, for
example a second copy further up `node_modules`, the entry is not reported.

## Decision rule

Written after 3-round smoke runs and before the final timing run. "Best improved" is the fastest
contestant built on today's stack, addon or static command.

SWITCH needs all four:

1. No `laxer`, `lost` or `different` result against today's binding on the corpus and on at least
   80,000 fuzz cases, both run on musl.
2. The candidate works in every row of the install matrix, and the improved design fails at least one.
3. Whole-repository affected entries (2736 files, 4 CPUs, cold file cache): median wall time at most
   half of the best improved contestant, and at least 100 ms less. A person or a CI job does not
   notice less than that.
4. The same factor of two with a warm cache, on 1 CPU.

STAY if rule 1 fails, or if the candidate wins neither rule 2 nor rule 3. EXPERIMENT otherwise.

How it came out:

1. Met. Details are under [Correctness](#correctness). Two earlier builds failed it, and both
   causes were fixed before the final timings.
2. Not won. With both binaries in the parent package, today's stack also works in every row. I added
   that packaging variant after writing the rule and before the final timings.
3. Not met. 58.4 ms against 114.7 ms is a ratio of 0.51, which misses one half by less than the
   spread. The saving is 56 ms, which clearly misses 100 ms.
4. Met. 36.1 ms against 91.9 ms is a ratio of 0.39.

The candidate wins neither rule 2 nor rule 3, so the rule says STAY. The thresholds were not changed
after the timings.

Switching is worth another look if rule 3 is met on a real user's repository, or if a platform
appears where neither a musl nor a glibc build of today's stack can load.

## Not measured

- An official Alpine image, musl on any other architecture, and musl older than 1.2.5. Node's musl
  build itself does not start on musl 1.2.2.
- Kernels, seccomp profiles or container runtimes other than this machine's.
- Watch mode and incremental queries. Every number is a fresh process.
- Node 26.15.1, which the repository pins, and Rust 1.98.0. These runs used Node 24.19.0 and Rust
  1.100.1.

## Reproduce

Needs x86_64 Linux with unprivileged user namespaces, Rust, Node, npm and a C compiler. `$W` is an
empty directory outside the repository, and paths below are relative to this directory.

```sh
# The candidate, and its tests on the host
(cd solgraph && cargo test && CARGO_TARGET_DIR=$W/t cargo build --release)
cp $W/t/release/libsolgraph.so solgraph/solgraph.linux-x64.node
node --test solgraph/test.cjs

# A musl root: libc.so from the musl deb, and the wheel unpacked under opt/node
mkdir -p $W/root/{dev,proc,tmp,lib,opt/node}
cp <musl deb>/usr/lib/x86_64-linux-musl/libc.so $W/root/lib/ld-musl-x86_64.so.1
unzip -q nodejs_wheel_binaries-24.19.0-*.whl -d $W/root/opt/node
M="bash bench/musl.sh $W/root -b $PWD:/x -b $W/art:/a -b $W/corpus:/c -b tmpfs:/f"
$M node --test /x/solgraph/test.cjs

# musl builds of the other contestants, with the target's std in a sysroot, as release.yml links them
export RUSTFLAGS="-C target-feature=-crt-static --sysroot=<sysroot with the musl target>"
(cd ../../packages/resolutions-rs && cargo zigbuild --release --lib --target x86_64-unknown-linux-musl)
(cd improved && cargo zigbuild --release --lib --target x86_64-unknown-linux-musl)
(cd improved && cargo-zigbuild rustc --release --bin solgraph_improved_command \
  --target x86_64-unknown-linux-musl -- \
  -C target-feature=+crt-static -C linker=cc -C link-self-contained=yes)

# Checks and measurements. $W/art holds the artifacts under the names bench.py documents.
$M node /x/bench/parity.cjs /a/today.linux-x64-musl.node /x/solgraph /c/node_modules
$M node /x/bench/fuzz.cjs /a/today.linux-x64-musl.node /x/solgraph /f 700 4364
bash bench/mutants.sh $W/mutants today.linux-x64-gnu.node
bash bench/matrix.sh $W/matrix $W/root today.linux-x64-{musl,gnu}.node improved.linux-x64-musl.node \
  today.linux-x64-gnu.node solgraph
cc -O2 -static -o $W/run bench/run.c
python3 -I bench/bench.py $W/root $W/corpus $W/art $W/run 15
python3 -I bench/bench.py $W/root $W/corpus $W/art $W/run 9 --evict
```

The corpus is `npm install --ignore-scripts` of `@openzeppelin/contracts` and
`@openzeppelin/contracts-upgradeable` 5.6.1, `solady` 0.1.27, `solmate` 6.8.0, `@uniswap/v3-core`
1.0.1, `@uniswap/v3-periphery` 1.4.4, `@chainlink/contracts` 2.0.0, `@prb/math` 4.2.5,
`@layerzerolabs/lz-evm-protocol-v2` 3.0.168, `@balancer-labs/v2-vault` 3.0.1,
`@gnosis.pm/safe-contracts` 1.3.0 and `seaport-core` 1.6.7. Lockfiles are left out of this
experiment. The improved builds used `napi` 3.16.3, `napi-derive` 3.7.2, `solar-compiler` 0.3.0,
`mimalloc` 0.1.52 and `libc` 0.2.191.
