# PORT-4373: Solidity imports that work on ARM Alpine, from one file

Package under review: `packages/runtime-rs/npm/linux-arm64-musl` at `d967a8f`.

**Decision: EXPERIMENT.** Do not replace the current pipeline yet. The thresholds are at the end.

## What users of this package have today

`@tevm/runtime-rs-linux-arm64-musl` should carry the native code generator for 64-bit ARM Alpine.

- It is published by the npm account `fucory` as 0.1.0 and 1.0.0-rc.151. Both tarballs hold only
  `package.json`, `README.md` and `LICENSE`. The file that `main` names is missing.
- `npm install @tevm/runtime-rs` exits 0 on ARM Alpine for the tags `latest`, `next` and `rc`. The first
  `require` then fails with "Failed to load native binding".
- The source is fine. Built from `d967a8f`, the binding loads and runs on emulated ARM Alpine. `release.yml`
  has a job for it, but no published version contains the result.
- A working binary would still change little. No bundler in this repository imports `@tevm/runtime-rs`. It
  replaces only the last step, text generation. The slow step before it is the compiler.

So the job that users cannot do well is: import a `.sol` file on any machine and get typed contracts at once.
Unless a cached result exists, every module waits for a WebAssembly build of solc to compile its whole import graph.

## The experiment

`solface` reads Solidity source and writes the module without running a compiler. It parses the import graph,
resolves names, overloads and inheritance, finds which errors and events can be reached, and prints exactly the
text that the current pipeline prints. It is safe Rust, built as one WebAssembly file without imports.

- **One package for every platform.** There are no optional dependencies, libc checks or install scripts.
- **It answers only when it is sure.** If two readings of the source could give different ABIs, the file goes to
  the compiler, as today. `.s.sol` files need bytecode and always go there.
- **The compiler still has the last word.** It checks everything once in the background, off the main thread. A
  production build waits for that check and fails on a compile error, as today.

`js/plugin.mjs` puts it in front of the existing Rollup, Rolldown or Vite plugin.

## Results

Same input in every row. "Improved" is my best version of the current stack: one compile for all entries instead of
one per module, asking only for the output that is needed, with either WASM solc or the official native solc.

Milliseconds, median (min..max), on x64 Linux with Node 26.15.1. Every run is a new process, runs are interleaved,
and all rows of a group produced equal bytes. The machine was shared: load was about 3 on 4 cores.

| Demo app: 5 contracts on OpenZeppelin, 9 runs | Start to modules ready | After an edit | Checked build | Peak memory |
| --- | --- | --- | --- | --- |
| Today, no cache | 2002 (1907..2072) | 122 (108..133) | same as ready | 322 MB |
| Today, warm disk cache | 870 (823..916) | - | same as ready | 272 MB |
| Improved, WASM solc | 1094 (1044..1151) | 112 (108..119) | same as ready | 255 MB |
| Improved, native solc | 342 (318..361) | 47 (44..51) | same as ready | 177 MB |
| `solface`, one WASM file | **79 (73..87)** | **2.8 (2.5..3.5)** | 222 native, 963 WASM | 110 MB, 260 MB |
| `solface`, static executable | 52 (45..57) | 5.5 (5.0..6.8) | - | 59 MB |

"Checked build" adds the compile that confirms the result, with native or with WASM solc. The memory of `solface`
includes that compile.

| All 215 OpenZeppelin files with a contract, 3 runs | Start to modules ready | Checked build | Peak memory |
| --- | --- | --- | --- |
| Today, no cache | 12591 (12270..12837) | same as ready | 407 MB |
| Improved, WASM solc | 2896 (2888..2968) | same as ready | 323 MB |
| Improved, native solc | 1257 (1242..1286) | same as ready | 249 MB |
| `solface`, one WASM file | **202 (188..235)** | 929 native | 237 MB |

The demo app on **emulated** ARM Alpine (Cortex-A72 model, 3 runs) kept the order: today 28124, improved with WASM
solc 15391, improved with native solc 5378, `solface` 2850, static executable 1459. Emulation distorts these
times, so they show that everything runs and nothing about real speed.

### Is the output right?

Reference: the official solc 0.8.39 and the original generator. "Equal" means equal bytes.

| Input | Decided and equal | Decided and wrong | Sent to solc |
| --- | --- | --- | --- |
| 18 sets of npm packages, files as published | 1959 | 0 | 0 |
| 7 of them again with their dependencies (overlaps the row above) | 3108 | 0 | 0 |
| Valid single-file tests of the Solidity compiler | 2921 | 0 | 9 |
| Valid multi-file tests of the Solidity compiler | 115 | 0 | 0 |
| Valid random programs, new seeds | 1279 | 0 | 21 |

Both npm rows were also equal in all four module formats. Files with missing imports or rejected by solc have no
reference and are not counted. Version pragmas were ignored on both sides.

**The first run was not clean.** On 15 packages that I had not used during development, 3 of 1510 files were wrong
and 1 went to solc. All 3 had the right ABI but one extra line of documentation: in solc, a tag without text swallows
the next line, even one with another tag. After that fix, the dependencies added in the second row were new input and
had no error on their first run.

Older compilers list fewer events. With the matching version set, output equalled solc 0.8.4, 0.8.13, 0.8.17,
0.8.19, 0.8.20, 0.8.24 and 0.8.30 on every file they accept (842 to 1375 files each).

### Does it run everywhere?

All 312 OpenZeppelin files in five formats gave one hash on x64 glibc (Node 26.15.1 and Bun 1.4.5), x64 Alpine 3.25,
and **emulated** ARM: Alpine on Cortex-A53, Cortex-A72, Neoverse-N1 and QEMU's `max` model, and Debian on
Cortex-A72. The npm tarball is 155 kB and installs and runs on emulated ARM Alpine. The static ARM executable
(720 kB, no libc) runs with an empty root directory.

### What speaks against it

- **It does not check code.** It produced a module for 1713 of 2257 invalid compiler tests. Without the background
  check a type error would pass unseen, so the solc package is still needed.
- **A checked production build gains little.** It still waits for one compile: 222 ms against 342 ms with native
  solc, and 963 ms against 1094 ms with WASM solc. With a warm cache the original needs 870 ms, which beats the
  latter.
- **Most of the gain needs no new engine.** The improved stack with native solc already cuts 2002 ms to 342 ms, and
  47 ms after an edit is hard to notice. It also had an advantage here: it was told all entries in advance, while a
  bundler finds them one by one.
- **Native solc is not a general answer on ARM.** Official static builds exist only from 0.8.31 for ARM Linux, but
  from 0.4.10 for x64. Older pins need WASM there.
- **One serious platform bug came up.** On QEMU's `max` ARM model, optimized WebAssembly gave wrong output, and only
  54 of 299 modules. The machine code reuses a length register that the new ARM memory instructions (FEAT_MOPS) set
  to zero. It looks like a defect in Node 26.15.1's V8, but I had no such processor to confirm it. `lower.mjs`
  removes the two instructions from the build, which fixes it. The older ARM models above were never affected.
- Only solc 0.8 is reproduced. Windows paths go to the compiler.

### Not measured

- Real ARM hardware. All ARM results are emulated, so their times say nothing about real speed.
- Vite and Rolldown. The plugin ran in Rollup only.
- `cargo fmt` and `cargo clippy`, which this machine does not have.

## Run it

```sh
rustup target add wasm32-unknown-unknown aarch64-unknown-linux-musl x86_64-unknown-linux-musl
sh build.sh exe                                  # solface.wasm and two static executables

export SOLC=/path/to/solc-0.8.39                 # official static build
export TEVM=/path/to/tevm-bundler                # with `pnpm install` and built packages, see below
node --test test/solface.test.mjs                # without SOLC or TEVM, the tests that need them are skipped
(cd core && cargo test --release --lib)          # version pragma rules
node test/fuzz.mjs 1500 900000                   # random programs against solc: count, first seed
node bench/corpus.mjs --formats DIR...           # every .sol file below DIR against solc and the original generator
node test/portable.mjs DIR...                    # one hash per platform

npm install --no-save @openzeppelin/contracts@5.6.1
node demo/build.mjs                              # Rollup: original plugin, then solface in front of it
                                                 # add ROLLUP=/path/to/rollup.js if packages/rollup is not installed
SOLFACE=/path/to/static/solface node bench/run.mjs --rounds 9 --edit "$PWD/demo/contracts/Badge.sol" \
  --cases today,improved-wasm,improved-native,solface,solface-exe "$PWD"/demo/contracts/*.sol
```

To build the packages that `TEVM` needs, run `pnpm exec tsup --no-dts` in `packages/` `effect`, `config`,
`resolutions`, `solc`, `compiler`, `runtime`, `bundler-cache`, `base-bundler` and `unplugin`, in that order.

To see the published package: `npm pack @tevm/runtime-rs-linux-arm64-musl@rc`, then `tar tzf` the file.

## Thresholds

**SWITCH** the default for `.sol` imports when all of these hold:

1. No decided file differs from solc in 10,000 valid files that were not used here, and at least 99% are decided.
2. On a real 64-bit ARM Alpine machine, the demo's modules are ready in at most half the time of `improved-native`.
3. The test suite passes on a real processor with FEAT_MOPS.

**STAY**, and ship the improved current stack alone, if a decided file has a wrong ABI after the checks in 1, or if
point 2 fails.
