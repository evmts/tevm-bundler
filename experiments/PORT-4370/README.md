# PORT-4370: typed `.sol` imports on FreeBSD without a compiler or a native addon

Row: `packages/runtime-rs/npm/freebsd-x64` at `d967a8fc2cb4131ea44c42ede222133ba9324f7b`.

**Decision: EXPERIMENT.** Results on Linux x64 pass every threshold below. No FreeBSD machine was
available, so nothing here is a FreeBSD measurement. `check-freebsd.sh` is the missing step.

## What the FreeBSD developer needs

They want `import { Vault } from './Vault.sol'` to work and be typed, quickly, while they edit.
`@tevm/runtime-rs-freebsd-x64` speeds up one step of that: turning finished compiler output into
module text. That step cannot help them:

- **It is not there.** The published tarballs of `@tevm/runtime-rs-freebsd-x64` (0.1.0 and
  1.0.0-rc.151) hold no `.node` file. An install that selects FreeBSD, with Node told it runs on
  FreeBSD, ends in `Failed to load native binding`.
- **It is not used.** No bundler, plugin or compiler package here imports `@tevm/runtime-rs`.
- **It is not faster.** Called from Node on Linux x64, the native code takes two to three times as
  long as `@tevm/runtime` in JavaScript, and both take under 0.3 ms.
- **It is not equivalent.** For ERC20 it writes 2,595 bytes of `mjs` where the JavaScript writes
  8,388. It drops documentation and the full ABI, and orders items differently.

The wait is in the compiler. solc-js needs about 380 ms to load and about 200 ms per edit of a
29-file contract, and returns nothing at all while any function body has an error. The TypeScript
plugin then replaces the module with `export {}`, so every type disappears during most edits.
The usual escapes are missing on FreeBSD: `@foundry-rs/forge` publishes no FreeBSD build and
`svm-rs` 0.5.32 reports the platform as unsupported. The rest of the chain does have FreeBSD x64
builds: esbuild, Rollup, Rolldown, Lightning CSS.

## What this builds

Without bytecode, a typed module depends only on a contract's interface: its ABI and user
documentation. `src/` derives both directly from Solidity source, in JavaScript, with one small
dependency (`@noble/hashes`). The hard part is that solc also lists errors and events that a
contract raises through libraries and free functions, so the interface depends on which function
bodies are reachable. `usage.mjs` computes a lower and an upper bound of that set.

- Equal bounds give an `exact` result: if solc accepts the program, the module is byte-identical.
- Different bounds, or anything not modeled, give `unsupported`. The caller must run solc.
- `provisional` is for editors and only on request. Types stay current while a function body is
  broken, and the last good module stays while a declaration is broken.

It does not type-check. `verify.mjs` runs a real compiler in a worker. It confirms each answer and
reports ordinary compile errors. `plugin.mjs` is a Rollup, Rolldown and Vite plugin whose builds
fail unless the compiler agrees. `cli.mjs` writes `X.sol.d.ts` files, which plain `tsc` picks up
without the TypeScript plugin.

## Comparison

Linux x64, Node 22.24, 4 shared cores, 5 interleaved rounds under a CPU lock. Median (min–max).

- **Today**: the repository's pipeline with solc-js 0.8.39.
- **Best improvement, portable**: the same pipeline with Solar 0.3.1's WebAssembly `soljson.js` in
  place of solc-js. It needs no native code either, and it is a real compiler with diagnostics.
- **This experiment.**

Milliseconds unless noted. Edits: 15 per round, each adding a function to the contract.

| | today | Solar, WebAssembly | this experiment |
| --- | --- | --- | --- |
| **Governor, 29 files** | | | |
| compiler load | 377 (317–417) | 167 (156–198) | 11 (10–13) |
| first module | 375 (330–378) | 110 (88–117) | 41 (31–53) |
| after an edit | 201 (153–307) | 28 (21–36) | 6.4 (3.8–17.4) |
| CPU, whole cell | 5,303 (5,089–6,301) | 1,915 (1,671–2,049) | 324 (323–370) |
| peak memory, MB | 304 (293–325) | 264 (262–266) | 73 (68–74) |
| **ERC20, 5 files** | | | |
| compiler load | 341 (306–402) | 182 (152–203) | 9 (9–14) |
| first module | 104 (101–164) | 43 (37–49) | 10 (10–15) |
| after an edit | 24 (16–37) | 3.7 (2.8–9.0) | 1.6 (0.8–3.8) |
| peak memory, MB | 274 (273–297) | 253 (253–254) | 57 (57–58) |
| **All 215 OpenZeppelin modules** | 13,374 (11,401–15,358) | 1,728 (1,522–1,952) | 304 (279–326) |

An earlier run of 7 rounds gave the same picture (Governor edit 168, 24 and 5.5 ms). It was repeated
because its peak memory was wrong for the smallest arm: child processes inherited the driver's peak.

**The best case for Solar.** With no pipeline around it and its input prepared in advance, Solar's
WebAssembly build needs about 220 ms for the first Governor module, 13 ms per edit and 151 MB
(`bench/solar-bare.mjs`). Against that ideal this experiment is four times as fast from cold, but
only twice as fast per edit, and nobody can see 6 ms against 13 ms. The lasting differences are the
cold start, memory, and types that survive broken code.

The import time of today's pipeline is left out of these tables because it runs from unbundled source.
Its CPU time and memory are included.

**Best improvement, native.** The strongest use of this platform package would be to carry Solar as
machine code. On Linux x64 a whole `solar --standard-json` process answers Governor in about 13 ms,
which beats this experiment from a cold start. There is no published FreeBSD build of Solar, none
was attempted here, and this package has already been published twice without its binary. If someone
ships that build, the speed argument for this experiment is gone. Types that survive broken code, no
per-platform binary and solc's exact order would remain.

| | today | Solar, WebAssembly | this experiment |
| --- | --- | --- | --- |
| native code needed | no | no | no |
| compiler download | 10.9 MB | 19.1 MB | none, about 0.1 MB of source |
| type errors reported | yes | yes | only by the background compiler |
| types while a body is broken | none | none | yes |
| Solidity versions | any with a soljson build | 0.8.39 | 0.8.39 |
| bytecode (`.s.sol`) | yes | yes | no, falls back |

## Correctness

solc 0.8.39 is the oracle. A file counts as exact only if all four modules (`mjs`, `cjs`, `ts`,
`dts`) are byte-identical to the repository's own pipeline.

| corpus | accepted by solc | exact | wrong | declined |
| --- | --- | --- | --- | --- |
| OpenZeppelin 5.6.1, used for development | 215 | 215 | 0 | 0 |
| 13 packages, first contact | 8 packages finished | see below | 1 | 5 packages crashed |
| the same 13 packages after two fixes | 846 | 846 | 0 | 0 |
| 22 further packages, first contact, no fixes | 3,661 | 3,661 | 0 | 0 |
| random programs (`test/fuzz.mjs`) | 12,000 | 12,000 | 0 | 0 |

- The first contact failed: a public constant in a library crashed five runs, and one contract got
  documentation solc leaves out. The random programs then exposed a third defect that no real file
  had shown. All three are fixed and have tests. The second list of packages was fixed before the
  run and saw frozen code.
- Files that pin another 0.8 release were tested with the pragma relaxed, for both compilers. Some
  packages vendor the same libraries, so files are not all independent.
- For 46 of those files this experiment gives a module and solc reports a type error. That is why
  the background compiler exists.
- Solar's ABIs match solc's on all 4,507 files of both lists, apart from the order of overloads (240
  files). In 140 files it loses documentation: 0.3.1 drops untagged text in a `/** */` comment when
  a tag follows.
- Negative controls: six deliberate defects, among them two of the real ones above, are each caught
  by the random programs. Tampered answers are reported as `mismatch`, and broken contracts fail the
  Rollup build.

## Threshold

Fixed before the final timing run, after noisy preliminary numbers had been seen. The baseline is
Solar's WebAssembly build on Governor.

| | needed | Linux x64 | FreeBSD x64 |
| --- | --- | --- | --- |
| 1. held-out files | 0 wrong, at least 95% exact, over 3,000 files | 0 wrong, 100% of 3,661 | unmeasured |
| 2. compiler load plus first module | at most 50% | 19% (53 of 277 ms) | unmeasured |
| 3. after an edit | at most 50%, and at most 16 ms | 23% (6.4 of 27.8 ms) | unmeasured |
| 4. peak memory | at most 50% | 28% (73 of 264 MB) | unmeasured |

Against Solar's best case above, rows 2 to 4 read 24%, 49% and 48%, so 3 and 4 pass only just. That
is one reason for EXPERIMENT and not SWITCH. The other is the empty last column.

- **SWITCH** plain `.sol` imports to this design if all four hold on real FreeBSD x86_64.
- **STAY** on the current pipeline and swap solc for Solar if 1 fails, or if 2 and 3 both fail.
- A FreeBSD build of Solar, shipped and loading, replaces the baseline in 2 to 4.

Either way, a native code generator is not worth a FreeBSD package.

## Run it

```sh
cd experiments/PORT-4370
npm install --ignore-scripts
npm test                                    # solc is the oracle
npm run fuzz                                # 5,000 random programs
node bench/parity.mjs node_modules/@openzeppelin/contracts
node src/cli.mjs fixtures/Vault.sol         # prints the declaration module
sh check-freebsd.sh                         # on FreeBSD. Elsewhere it is a labelled dry run
```

`npm run bench` measures. Set `SOLAR_SOLJSON` to the `soljson.js` from Solar's `solar-wasm.tar.gz`
release file to add that arm, `SOLAR_BIN` for a native `solar`, and `RUNTIME_RS_NODE` for a built
addon. `bench/solar-parity.mjs` compares Solar with solc.

## The addon on FreeBSD

Shipping the missing binary would be easy. Cross-linked with Zig for FreeBSD 14.0 and for 15.0, the
crate needs the same symbols either way: `libc`, `libthr` and `libm`, nothing newer than `FBSD_1.6`.
This is static evidence. The files were never loaded on FreeBSD.

## Limits

- Only Solidity 0.8.39 behaviour is reproduced. Projects that must compile with another version
  fall back to solc.
- ABI coder v1, `.s.sol` files and ambiguous overloads that need full type checking fall back too.
- `foundryProject` still needs `forge`, which npm does not offer for FreeBSD. Remappings must be
  configured by hand there.
- Not checked: Node versions in FreeBSD's package repository and a native solc port, because those
  hosts were not reachable. VibeLang and other AOT compilers were not evaluated.
