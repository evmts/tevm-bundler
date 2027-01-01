# PORT-4361: the Solidity import graph on glibc arm64 Linux

Subject: `packages/resolutions-rs/npm/linux-arm64-gnu`, the platform package for Graviton CI, arm64 containers
and Raspberry Pi class machines. Base: `d967a8fc2cb4131ea44c42ede222133ba9324f7b`.

**Decision: EXPERIMENT.** Nothing here has run on arm64 hardware yet. The threshold is [below](#decision).

## The unmet job

> On my arm64 Linux machine, loading the resolver gives me the correct import graph, however `node_modules` got there.

Today that fails before speed matters:

- `@tevm/resolutions-rs-linux-arm64-gnu` has two published versions, `0.0.0` and `1.0.0-rc.151`. Neither contains
  a `.node` file (registry checked on 2026-12-25). `npm install` exits 0. Loading then fails with
  "Failed to load native binding" for `latest`, `next`, `rc`, and `rc` plus the platform package.
- The source is fine. Cross-built the way `release.yml` does it, the addon loads and works on emulated arm64.
- Shipping that binary would still leave the job unmet. It is in `node_modules` only if the install ran on arm64
  glibc Linux with optional dependencies on, and it does not give the answers of `@tevm/resolutions`, which the
  documentation promises.

## Three designs

| | Today | Best of the current stack | Candidate |
|---|---|---|---|
| Design | Rust, napi-rs, solar, tokio; one package per platform | Rust, napi-rs, a direct scanner; one package per platform and a JavaScript fallback | One package with both Linux cores and the JavaScript path; libc-free C core; live graph |
| Source | `packages/resolutions-rs` | `current-stack/` | `native/`, `graph.js`, `index.js` |
| Works after 6 common installs on arm64 | 1, if it ships as intended | 6: 1 native, 5 JavaScript | 6, all native |
| Same answers as `@tevm/resolutions` | No, 6 of 7 targeted probes differ | Yes, by fallback | Yes, by fallback |
| Unsaved buffers of imported files, cached edits | No | Not built; possible | Yes |
| Synchronous API | No | Yes | Yes |
| Download on arm64 | 1,058 kB | 225 kB | 36 kB, both architectures |
| On disk | 2,878 kB | 442 kB | 70 kB |
| glibc needed by the arm64 file | 2.17 | 2.17 | none |

The candidate has three parts:

1. **`graph.js`** has the semantics of `@tevm/resolutions` without `effect`. It is the only code that creates errors.
2. **`native/solgraph.c`** is a fast path. For every input it returns exactly what the reference returns, or it
   declines and `graph.js` answers. It uses system calls and N-API only, so the arm64 file needs no libc, has no
   glibc floor, targets ARMv8.0 and is aligned for 64K pages.
3. **`createGraph()`** keeps the graph in memory. Each call checks every reachable file with `stat` and reads only
   changed files. Unsaved editor buffers can replace files for one call. Both backends do this.

## Measurements

All timings are **x64** (Intel(R) Xeon(R) Processor @ 2.30GHz, 4 shared cores, Linux 6.18.44, Node 22.24.0). Every sample is a new process
that loads the design through its shipped entry point and resolves identical files. Contenders ran in random order.
Other work shared the host (load average 3 at the start). A contender whose output differs from the reference by one byte gets no timing. Values are the median (p25 to p75) in
milliseconds of 25 processes for the first column and 9 for the others.

| | One contract, cold (46 modules) | Every OpenZeppelin contract, cold | 2000 modules, cold | Next edit, 46 modules | Next edit, 2000 modules | Peak MiB, OpenZeppelin |
|---|---|---|---|---|---|---|
| `@tevm/resolutions` (reference) | 126.8 (118.2 to 143.5) | 764.2 (753.3 to 772.9) | 279.4 (265.8 to 286.6) | 13.62 | 155.1 | 121 |
| Today | 8.8 (8.2 to 10.0) | 265.0 (259.1 to 287.9) | 135.2 (126.1 to 146.1) | 3.28 | 114.8 | 115 |
| Best of the current stack | 4.6 (4.2 to 5.1) | 61.1 (59.7 to 73.1) | 62.7 (59.0 to 64.8) | 0.73 | 54.1 | 102 |
| Candidate, JavaScript path | 9.1 (7.7 to 9.4) | 25.3 (24.9 to 25.6) | 79.7 (73.4 to 83.1) | 0.29 | 10.0 | 57 |
| Candidate, native core | 4.8 (4.0 to 5.1) | 14.9 (14.6 to 15.5) | 44.9 (41.9 to 47.7) | 0.07 | 5.2 | 50 |

How to read this:

- **The native candidate and the best Rust version start equally fast** (4.8 and 4.6 ms). The language is not the difference.
- The live graph explains the rest. It could be added to the Rust version too, which has no cache here. The candidate's
  *JavaScript* path beats the uncached Rust version on the OpenZeppelin run (25.3 and 61.1 ms).
- Against its own JavaScript path, the native core saves 4.3, 10.4 and 34.8 ms cold. Loading `solc` and compiling the
  46-module contract took about 910 ms in the same session, so on this x64 machine nobody would notice that alone.

## Correctness and negative controls

The reference is this repository's `packages/resolutions` source. Outputs must match in module ids, module order, raw
code, rewritten code, imported ids, error names and error messages.

| Check | Result |
|---|---|
| 836 published contracts (OpenZeppelin 2.5, 4.9 and 5.6, Solady, Uniswap v2 and v3) | 0 differences for the native core, the JavaScript path and the Rust comparison. 22 entries fail with the reference's own error. |
| 40,000 random projects, x64 | 0 differences for all three. The native core answered 16,437 alone and declined in 23,563, of which 21,633 end in an error that only the JavaScript path reports. It declined none of the 814 valid published contracts. |
| 80,000 random edits against a live graph, x64 | 0 stale answers |
| Separate build that traps on undefined behaviour (`-fsanitize=undefined -fsanitize-trap=all`), x64 | All tests pass |
| Native core on **emulated** arm64: glibc 2.31, 2.39 and 2.43; Node 22 and 26; Cortex-A53, Cortex-A72, Neoverse N1 and `max` | 18 of 18 tests in each of 4 combinations. The A53 and A72 models have no LSE atomics. |
| Native core on **emulated** arm64 kernels 6.8 with 64K and 4K pages (Cortex-A72 model), 300 random runs | All tests pass. One is skipped where the kernel's timestamps are coarse. |
| `demo.mjs --solc` on x64 and emulated arm64 | Same bytecode hash, `cbe099006eb93709` |

Negative controls:

- `test/mutants.mjs` breaks the core in 13 ways. 12 are caught. The other one, trusting a file that changed moments ago,
  is harmless on kernels with fine timestamps, like this host. On the emulated 6.8 kernels, `vm/boot.mjs --mutant` catches it with
  both page sizes. That needs two edits with one timestamp, which is luck in slow emulation: earlier runs missed it. The test now
  prints how many such edits it had, and the script reports 0 as inconclusive.
- Published packages and a truncated `.node` file fail or fall back as expected. Without the loader's length check, a
  truncated file kills Node with SIGBUS. Today's addon has that problem too.
- An arm64 build aligned for 4K pages does not load on the 64K kernel, so that check can fail.

Today's addon differs from the reference in six of seven probes: symlinked (pnpm) package paths, sources without a pragma,
remapping prefixes without a slash, remapped `./` imports, and Solidity that `solar` cannot parse, both 0.4-era and
half-typed. It also rejects the documented record form of remappings, and the documented `resolveImports` export does not exist.

## Try it

```sh
cd experiments/PORT-4361
npm install --ignore-scripts    # test and benchmark inputs only
node build.mjs                  # needs clang and lld, builds arm64 and x64 on either
node demo.mjs --solc            # graph, unsaved edit, saved edit, then a real solc compile
node --test test/*.test.mjs     # FUZZ_RUNS and FUZZ_SEED change the random part
node test/mutants.mjs           # breaks the core in 13 ways, and the tests must notice
```

On arm64 hardware the same commands are the missing measurement, together with:

```sh
(cd current-stack && cargo build --release)
cp current-stack/target/release/libport_4361_current_stack.so /tmp/improved.node
node bench/run.mjs --today tevm_resolutions_rs.linux-arm64-gnu.node --improved /tmp/improved.node --json result.json
node matrix/install.mjs --binary linux-arm64-gnu=tevm_resolutions_rs.linux-arm64-gnu.node \
  --improved linux-arm64-gnu=/tmp/improved.node
```

Without hardware, `--run "qemu-aarch64 -L ROOT NODE"` runs the install matrix in emulation, and `vm/boot.mjs` boots an
arm64 kernel with 4K or 64K pages and runs the tests inside it.

## Decision

**EXPERIMENT.** The evidence supports the package design (one package, real fallback, reference semantics, live graph). It does not
yet support shipping a native arm64 core, because its advantage over the JavaScript path is unmeasured on arm64.

Run the commands above with native Node 22 on a Graviton instance and on a Cortex-A72 board. Both conditions need both machines
unless stated otherwise:

1. **Works:** `node --test` with `FUZZ_RUNS=40000` has no failure, `backend.name` is `native`, and the install matrix is 6 of 6.
2. **Matters:** the native core's cold median is at most 0.7 times the JavaScript path's in all three workloads
   (on x64 it is 0.53, 0.59 and 0.56). On the A72 board
   the next edit of the 2000-module project takes at most 16.7 ms (one frame) natively and more than that in JavaScript.

| Result | Decision |
|---|---|
| 1 and 2 hold | **SWITCH**: replace the platform package with the self-contained package |
| Only 1 holds | Ship `graph.js` and the live graph, and publish no arm64 binary |
| 1 fails | **STAY** on `@tevm/resolutions`, and stop publishing a platform package without a binary |

Whatever the result, the published arm64 package is broken today and `npm install` does not say so. Maintainers can fix that
without this experiment.

## Not measured

- **Any speed on arm64 hardware.** All timings are from x64. QEMU shows that the code works, not how fast it is.
- 16K-page kernels (Asahi, some Raspberry Pi 5 systems). The 64K alignment also satisfies 16K, but none was booted.
- Network and shared file systems that cache attributes, where `stat` itself can be stale. `settleMs` does not help there.
- Musl. The core has no libc dependency, so it may load on Alpine, but this row is about glibc and nothing was run there.
- Today's addon was built with rustc 1.100.1, not the pinned 1.98.0, from the repository's lockfile and release profile.
- VibeLang and its AOT compiler were not evaluated.
