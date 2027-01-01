# PORT-4377: `@tevm/runtime-rs-win32-ia32-msvc`

Base: `evmts/tevm-bundler` at `d967a8fc2cb4131ea44c42ede222133ba9324f7b`. Checked on 2026-12-25.

**Decision: STAY.** People on 32-bit Windows already get their modules from the JavaScript `@tevm/runtime`, and what
blocks them today is a path bug that `main` has already fixed but not released. They do not need this native
package, and the platform itself ends with Node 22 on 2027-04-30. The generator in this directory works and removes a real
size limit, but no known user has hit that limit.

"ia32" results below come from the official 32-bit Windows build of Node 22.24.0 running under Wine 9.0 on Linux.
**Nothing here ran on real Windows.** [Checks for real hardware](#checks-for-real-32-bit-windows) are at the end.

## What the package is

- It is a generated napi-rs platform wrapper. It should carry one file, `tevm_runtime_rs.win32-ia32-msvc.node`, and be
  pulled in by `@tevm/runtime-rs`. Its owner is this repository (`evmts/tevm-bundler`).
- No workspace package depends on `@tevm/runtime-rs`. The bundler uses the JavaScript `@tevm/runtime`.
- It is on npm in versions 0.1.0 and 1.0.0-rc.151, and **both contain only package.json, README.md and LICENSE**. The
  other nine platform packages of `runtime-rs` found on npm, WASI fallback included, are empty in both versions too.
  `win32-x64-msvc` and `linux-x64-gnu` do not exist on npm.
- `npm install @tevm/runtime-rs@{latest,next,rc} --os=win32 --cpu=ia32` exits 0. Loading it then fails in ia32 Node with
  "Failed to load native binding", for all three tags. Adding the rc.151 platform package by hand does not help.
- The release workflow on `main` does build this target and refuses to publish a package without its binary. It never
  runs the ia32 binary: the repository pins Node 26, which has no 32-bit Windows build.

## Is 32-bit Windows still alive?

| Part | Evidence | Status |
|---|---|---|
| Node | nodejs.org index: every v22 release has `win-x86`, last v22.24.0 (2026-12-07). 0 of 94 releases from v23 on | ends 2027-04-30 with v22 |
| Electron | 43.10.1 (2026-12-18) has `win32-ia32`; 44 and 45 do not | last major is 43 |
| `@tevm/contract` 1.0.1 | imported by every generated module; engines `^24.24.0 \|\| ^26.15.1` | excludes every Node with an ia32 Windows build |
| rolldown (vite 8) | last ia32 binding is 1.0.0-beta.52 (2025-11-26) | gone |
| rollup, esbuild, rspack, swc | ia32 packages still published | alive |
| Rust | 1.98.0 lists `i686-pc-windows-msvc` as Tier 1 | alive |

The compiler can still build the package, but the runtimes that would load it are ending. How many people use it is
**unmeasured**: the npm download API was not reachable.

## What the remaining users need

1. **A release of `main`'s bundler.** With the published rc.151 stack, a contract without imports compiles on ia32. One
   that imports OpenZeppelin fails with solc ParserError 9478, because Windows backslashes end up in the import path.
   The bundler source on `main` compiles the same file and the module loads. (Measured under Wine. The bug is about
   Windows paths, so 64-bit Windows should have it too, but that was not run.)
2. **No native addon.** solc-js compiled all 226 OpenZeppelin sources inside ia32 Node, byte-identical to x64.
3. **A plan for 2027-04-30.** On 64-bit Windows, move to 64-bit Node 24 or 26. On a machine that is truly 32-bit,
   generate the modules elsewhere and ship the files, which are plain JavaScript.

## What nobody can do on 32-bit today

Reliably generate modules for a very large project in one go. The win-x86 `node.exe` is not large-address-aware, so it gets 2 GB
of address space, V8 caps the heap at 1 GB, and a string stops at 268,435,440 characters. The current API needs the whole
compiler output as strings and objects.

Three approaches, same input, same output bytes:

- **Today:** the original `generateRuntimeJs`, built for ia32 from unmodified source because npm has no binary. The build
  is `i686-pc-windows-gnu`, not msvc.
- **Best improvement on the current stack** (`improved-native/`): the same Rust generator behind an API that streams the
  file from disk.
- **Different approach** (`src/`): no native code. One pass over the file records byte positions, then each module is
  written by copying bytecode from file to file through a fixed 256 KB window. Positions are plain JavaScript numbers,
  so they stay exact past 4 GiB on a 32-bit host.

### Largest input on ia32

Real OpenZeppelin 5.6.1 build output (23.9 MB, 234 contracts), repeated to reach the larger sizes.

| Input | Original | `@tevm/runtime` (JS) | Improved native | This generator |
|---|---|---|---|---|
| 136.5 MB | 10 of 10 pass, 525 MB peak | 10 of 10, 539 MB | not run | not run |
| 181.5 MB | 13 of 13, 664 MB | 10 of 10, 673 MB | not run | not run |
| 204 MB | **0 of 9** | **4 of 6**, 740 MB | not run | not run |
| 249 MB | **3 of 11**, 860 MB | **6 of 7**, 872 MB | 12 of 12, 127 MB | 12 of 12, 135 MB |
| 271.5 MB | not run | **0 of 1**, string limit | 1 of 1, 128 MB | 1 of 1, 140 MB |
| 541.7 MB | **0 of 1** | **0 of 1** | 1 of 1, 134 MB | 1 of 1, 148 MB |

From 204 MB on, the original and `@tevm/runtime` fail on some runs and pass on others with the same input. In the failed runs
the heap held only a few MB when V8 gave up, so the likely cause is that the file's text needs one unbroken block of memory
and the 2 GB address space does not always have one that large. Real Windows lays out that space differently, so the exact
size where failures start is **unmeasured** there. The two largest rows are single runs with an earlier revision of
this generator. 541.7 MB is also too much for the original and `@tevm/runtime` on 64-bit Node, because of its string limit.

### Speed and memory

Median wall time / median CPU time / peak memory, interleaved runs, one at a time on a shared machine.

| Input | Host | Runs | Original | `@tevm/runtime` (JS) | Improved native | This generator |
|---|---|---|---|---|---|---|
| 23.9 MB | ia32 | 5 | 660 ms / 600 ms / 203 MB | 2006 / 1440 / 191 | **379 / 260 / 120** | 615 / 540 / 123 |
| 91.5 MB | ia32 | 3 | 3112 / 3020 / 390 | not run | **1464 / 1000 / 122** | 2434 / 1680 / 127 |
| 23.9 MB | x64 | 7 | 419 / 409 / 164 | 508 / 612 / 161 | 248 / 200 / 57 | 272 / 303 / 76 |
| 91.5 MB | x64 | 5 | 1506 / 1487 / 393 | 1629 / 1950 / 414 | 949 / 766 / 58 | 878 / 814 / 90 |

Spread (min to max) for ia32 at 23.9 MB: original 644 to 710 ms, improved native 366 to 408, this generator 590 to
629. On x64 at 23.9 MB this generator ranged from 168 to 322 ms, and at 91.5 MB the ranges overlap too, so on x64
neither is clearly faster. An earlier run under heavy load from other jobs gave the same order on ia32, with times
three to five times longer. The original, the improved addon and this generator wrote identical bytes in every run.
`@tevm/runtime` prints a different format, so its output was not compared. An improved addon that loads the whole file
first is faster at 23.9 MB (332 ms on ia32) but its memory grows with the input.

### What went against the idea

- The size limit does not need a new technology. Streaming inside the current Rust addon removes it too, and uses less
  CPU than this generator on ia32.
- The one lasting advantage of this generator is that it needs no binary per platform. The release workflow on `main`
  is meant to solve that for the addon as well.
- It is more lenient than the original: a wrong type in a field that is never printed, such as `"userdoc": {"kind": 5}`,
  is skipped instead of rejected.
- On ia32 it is only slightly faster than the original on a normal project (615 against 660 ms).

### Pointer width

The original addon answers differently by platform: `uint256[4294967296]` is accepted on x64 and rejected on ia32, because
the parser stores array lengths in a machine word. This generator accepts it on both. solc should never emit such a type,
so only hand-written ABIs would meet this (derived, not tested).

## When to change this decision

- **Switch** to this generator if all three hold: no released `@tevm/runtime-rs` loads on 32-bit Windows, a real
  project has more than **181 MB** of compiler output on a 32-bit host (the largest size where the original passed
  every run), and `bench/check-host.mjs` on real 32-bit Windows prints `"tests": "pass"` and `"digest": "match"`.
- **Do not wait** if the first check below fails, that is, if `main`'s bundler still cannot compile a contract with
  imports on real 32-bit Windows. Then the main reason for STAY is wrong.
- **Retire the wrapper on 2027-04-30** unless nodejs.org lists a `win-x86` file for any release from v24 on.

## Run it

Tested with Node 22.24.0. Run from this directory.

```sh
node test/generator.test.mjs                      # no addon, no packages needed
node demo/generate.mjs <build-info.json> <out dir>
```

With an addon built from `packages/runtime-rs` and placed next to its `index.js`:

```sh
node test/differential.mjs ../../packages/runtime-rs/index.js 6000 1   # random inputs, original against this
node test/mutants.mjs ../../packages/runtime-rs/index.js               # 11 broken copies must all be caught
```

Benchmark:

```sh
mkdir -p /tmp/port-4377 && cd /tmp/port-4377 && npm init -y
npm install --ignore-scripts solc@0.8.39 @openzeppelin/contracts@5.6.1
cd - && node bench/make-input.mjs /tmp/port-4377 /tmp/port-4377/oz.json     # add a number to repeat the project
node bench/run.mjs /tmp/port-4377/oz.json candidate 7                       # bench/worker.mjs lists the other variants
```

The improved addon, and the same benchmark on another Node (here the 32-bit Windows build under Wine):

```sh
cargo build --release --manifest-path improved-native/Cargo.toml            # add --target for ia32, rename the library to *.node
TEVM_RUNTIME_RS=<index.js> TEVM_IMPROVED=<improved .node> \
  node bench/run.mjs <oz.json> original,improved-stream,candidate 5 -- wine node.exe --max-old-space-size=1024
```

Under Wine 9.0, Node needed that heap flag to start and could not write to pipes, so the runs above used a small wrapper that
sends its output through files.

Facts about Node and npm:

```sh
curl -s https://nodejs.org/dist/index.json | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).find(v=>v.files.some(f=>f.startsWith('win-x86'))).version))"
npm pack @tevm/runtime-rs-win32-ia32-msvc@1.0.0-rc.151 --dry-run            # three files, no .node
```

## Checks for real 32-bit Windows

Unpack `node-v22.24.0-win-x86.zip` from nodejs.org/dist/v22.24.0 and use its `node.exe` and `npm.cmd`. It also runs on
64-bit Windows, with the same 2 GB limit.

1. Bundler: in a project built from `main`, compile a contract that imports `@openzeppelin/contracts/token/ERC20/ERC20.sol`
   and import the module. Expected: it loads. With the published rc.151 packages, expected: ParserError 9478.
2. Published addon: `npm install @tevm/runtime-rs@rc`, then `node -e "require('@tevm/runtime-rs')"`. Expected: "Failed to
   load native binding".
3. This generator: make the 23.9 MB input as above, then `node bench/check-host.mjs <oz.json>`. It runs the tests, times seven
   runs and compares the result with the digest recorded from the original addon on linux-x64. Expected: exit 0 with
   `"isTarget": true`.
4. Size limit: on a 64-bit machine run `node bench/make-input.mjs <dir> big.json 24` and copy the file over, then
   `node bench/run.mjs big.json candidate 3`. Expected: 3 of 3 pass at about 540 MB.

## Not measured

- Anything on real Windows, including speed, file system behaviour, the msvc build of the addon and npm's own install.
- How many people use 32-bit Windows, and whether any of them has a project near the limit.
- Real projects of more than 24 MB. The larger inputs repeat one project.
- The Rust crate's own unit tests on ia32. The addon built from it was compared with random inputs instead.
