# PORT-4362: a Solidity import resolver for Alpine on arm64

Target: `packages/resolutions-rs/npm/linux-arm64-musl` at `d967a8fc2cb4131ea44c42ede222133ba9324f7b`.

**Decision: EXPERIMENT.** One package that serves every install flow, and a resolver that reads old Solidity,
both solve real failures. Dropping libc is not yet justified: the same resolver on napi-rs is almost as fast,
and the gate for that comparison failed. Nothing here ran on real arm64 hardware.

## The unmet job

> My tool runs in an Alpine container on an Apple Silicon or Graviton host. Resolve my contract's
> imports there, however `node_modules` got into the container and however old the contract is.

Nothing in this repository's production TypeScript imports `@tevm/resolutions-rs`, so its user is
someone who installs it directly: the author of a bundler plugin or a Solidity tool. Today that user is
stopped before speed matters.

- npm has no working arm64 musl version. `@tevm/resolutions-rs-linux-arm64-musl` 0.0.0 and 1.0.0-rc.151
  hold only text files. Installing the parent at 0.1.0, 1.0.0-next.148, or 1.0.0-rc.151 fails to load.
- With every binary published, the package still works only when npm itself ran in arm64 musl. A
  platform package is chosen at install time, but containers often copy or mount the result.
- `moduleFactoryJs` parses whole files with Solar, which refuses older syntax. Uniswap V2 does not resolve.

## Three designs

| | today | best improvement on today's stack | different approach (`package/`) |
| --- | --- | --- | --- |
| Shape | napi-rs, one npm package per platform | the same, with all Linux binaries in one package (`current-stack/`), plus the new resolver on napi-rs (`napi-control/`) | one ELF file per CPU that uses no libc, plus a JavaScript fallback |
| Install flows that work in arm64 musl | 1 of 6 | 6 of 6 | 6 of 6 |
| Compressed download | 903 KB on arm64 musl | 2.9 MB without an arm64 glibc binary. The new resolver on napi-rs is 249 KB for arm64 musl alone | 107 KB for both CPUs |
| Corpus files resolved, of 4,017 | 3,441 | 3,441, or 3,483 with the new resolver | 3,483 |
| Loads on `noexec` mounts or with `--no-addons` | no | no | yes, through the fallback |
| Order of keys in the result | random per call | breadth-first with the new resolver | breadth-first |
| A Rust panic | not tested | not tested | **ends the Node process**, by design |

The addon makes Linux system calls directly and imports 25 `napi_*` symbols from Node and nothing else.
Its `DT_NEEDED` list is empty, so the musl and glibc loaders both accept the same file. It finds imports
with a small scanner and leaves the validity of contract bodies to `solc`.

## Results

### Install flows

`test/install-matrix.mjs`: real npm 10.9.9 against a registry on localhost, then a real call in arm64 musl
Node 24.19.0 under qemu. npm exits with 0 in every row.

| How `node_modules` got there | today | fat | single |
| --- | --- | --- | --- |
| `npm install` on Alpine arm64 | works | works | works |
| Dependency stage on Debian arm64, `COPY` to Alpine | fails | works | works |
| Install on macOS arm64, bind mount | fails | works | works |
| Dependency stage on x64 Alpine, `COPY` to an arm64 image | fails | works | works |
| `npm install --omit=optional` | fails | works | works |
| Lockfile rebuilt from a macOS `node_modules`, then `npm ci` | fails | works | works |

The other hosts are npm's `--os`, `--cpu`, and `--libc` flags, not real machines. Platforms without a binary
here (arm64 glibc and macOS) got a placeholder file. It is never the file that musl would load.

### Correctness

- **Corpus** (`test/parity.mjs`, 4,017 files from 24 npm packages, no remappings). Against today's x64 musl
  binary: 3,441 equal answers, 534 that both refuse because a dependency is not installed, 0 different, 0
  that only today resolves, and 42 that only the new resolver does. All 42 are Solar parse errors.
- **napi-rs control**: 3,483 equal answers, 0 different, so its timings are for the same work.
- **TypeScript resolver** (`@tevm/resolutions` source): ids, raw code, and edges are equal in 3,433 files and
  different in 0. It refuses 50 more files that have no pragma.
- **Compiled result** (`test/compile.mjs`), run on x64 glibc and in arm64 musl under qemu. The graph for
  `UniswapV2Pair` compiled with solc 0.5.16 equals the bytecode that Uniswap publishes, except for the
  metadata hash, which covers file paths. Today's binary cannot produce that graph. `UniswapV2Router02` and
  `TimelockController` give the same bytecode with both.
- **Behaviour** (`test/addon.test.mjs`): 78 tests, covering remappings, symlinks, escapes, bad input,
  overlapping calls, worker termination, and the ELF contract. 78 of 78 pass
  on x64 glibc, x64 musl, arm64 musl (qemu), and arm64 glibc (qemu).
- **Unit tests** (`cargo test`): 7 of 7 pass, including 200,000 rounds of scanner fuzzing.
- **Negative controls**: the fuzz comparison notices an engine that reads imports inside comments. The
  bytecode comparison fails with other optimizer settings. Today's arm64 musl binary does not load in arm64
  glibc Node.
- **Node versions**: the same files also ran in Node 14.21.3 and 18.20.8 on glibc (x64, and arm64 under qemu),
  26.7.0 on x64 glibc, and 22.13.1 on arm64 musl under qemu.

### Speed

Final run on x64 musl, native, on a shared 4-CPU machine under its CPU lock, with a new process per sample and
interleaved engines. Medians, with p10-p90 in brackets. `napi` is the new resolver on napi-rs, with musl's
allocator and with mimalloc.

| | today | napi | napi, mimalloc | single | portable JS |
| --- | ---: | ---: | ---: | ---: | ---: |
| First call, 20 modules, ms (n=15) | 13.5 (10.7-17.2) | 1.4 (1.1-1.8) | 2.2 (1.8-5.8) | 1.1 (0.9-3.8) | 5.3 (4.3-12.1) |
| CPU time of that call, ms | 24.7 (14.3-34.9) | 1.5 (1.3-2.1) | 2.2 (1.9-2.5) | 1.7 (1.3-2.7) | 7.2 (6.2-9.8) |
| OpenZeppelin 5.0.2, 143 entries at once, ms (n=15) | 278 (238-295) | 34.6 (28.5-38.8) | 26.9 (20.8-35.1) | 23.2 (20.2-31.0) | 78 (67-92) |
| CPU time of that project, ms | 610 (505-782) | 54.6 (47.1-66.1) | 43.7 (41.3-50.0) | 43.6 (37.5-49.6) | 112 (93-141) |
| First call with 1 ms added per path lookup, ms (n=9) | 54.5 (43.8-66.8) | 25.7 (24.3-32.6) | 26.4 (24.3-26.9) | 10.3 (9.6-10.9) | 78.4 (74.5-88.8) |

- Loading takes 0.5 to 2 ms for every engine. `single` and `portable` go through a JavaScript loader file, and
  the others were loaded directly, so load times are not compared.
- The slow-disk row delays system calls with strace. It imitates a bind mount and is not a measurement of one.
- The gain in that row comes from helper threads. Without them `single` needs 25.1 ms, like the napi-rs
  control. Helpers do not depend on dropping libc, so napi-rs could have them too.
- On x64 glibc with Node 22.24, in an earlier run (n=10), the project took 47.0 ms today, 16.7 ms with `single`,
  and 35.9 ms with portable JavaScript. Today's design is slowest on musl.
- The TypeScript resolver took 353 ms for the project and 31 ms for the first call in an earlier run (n=15),
  plus 270 ms to load Effect.

System calls for one 20-module call in arm64 musl under `qemu -strace`: today 3,538 with 48 path lookups,
single 279 with 19. For the 54-module graph: 8,184 with 132, and 606 with 48.

## Built, emulated, and not measured

| | |
| --- | --- |
| Built for arm64 musl | today's crate with the command in `release.yml`, the single addon, and the napi-rs control |
| Run in arm64 musl, under qemu-user on x64 | behaviour tests, install flows, solc comparison, system call counts |
| Native timing | x64 musl and x64 glibc only |
| **Not measured** | any arm64 timing, real Alpine images, Docker, Graviton, Apple Silicon, virtiofs, 16K and 64K page kernels, memory under long use |

Emulated runs show that the file loads and answers correctly. They say nothing about arm64 speed. The musl
runtime is Ubuntu's musl 1.2.4 with a musllinux build of Node, not an Alpine image, because the Alpine
mirror was not reachable.

## Threshold

Written down before the final timing run. An earlier run (n=15) had already shown the results of T1, T2, T3,
and T5. Only T4 was unseen. No gate was changed afterwards.

| Gate | Result |
| --- | --- |
| T1: `single` works in 6 of 6 install flows in arm64 musl | pass, 6 of 6 |
| T2: no different answers, and no file that only today's binary resolves | pass, 0 and 0 of 4,017 |
| T3: load and first call, p90 of `single` below p10 of today | pass, 5.7 ms against 11.7 ms (sums of the two percentiles) |
| T4: project median at most 0.80 times the better napi-rs control | **fail**, 0.86 times |
| T5: load and first call at least 10 ms below portable JavaScript, or 50 ms with slow lookups | pass, 62 ms with slow lookups. Only 4 ms without |

STAY if T1, T2, or T3 fails. EXPERIMENT if they pass. **SWITCH** needs all five and, on real arm64 Alpine
(Graviton, and Docker on Apple Silicon with a bind mount), 78 of 78 tests, 6 of 6 flows, and a p90 of at most
5 ms for the first call on the 20-module graph.

What to do next, in order of value: publish one package that holds every Linux binary, replace the Solar parse
with the scanner, and run this suite on arm64 hardware. Keep napi-rs unless T4 passes there or the download
size matters.

## What argues against this design

- **Packaging alone fixes the install problem.** Today's binaries in one package also work in 6 of 6
  flows, with no new runtime code. The cost is a download about 27 times larger.
- **The JavaScript fallback alone would do the job for most projects.** It gives the same answers on the whole
  corpus, needs no binary, and is a few milliseconds slower on a typical contract.
- **solc takes seconds.** Resolution takes milliseconds, so few users would notice the time saved.
- **New low-level code.** The addon has its own heap, system calls, and Node-API declarations. A bug there
  ends the Node process.
- `@tevm/resolutions`, the TypeScript resolver behind `@tevm/compiler`, already works on Alpine.
- The scanner accepts some files that solc rejects, such as one that starts with a byte order mark. The user
  sees that error from solc and not from the resolver.

## Run it

The scripts need Node 22 or newer, `dpkg-deb`, Python 3, strace, and root for a private mount namespace. The
build needs rustc with the two `*-unknown-linux-musl` standard libraries, and no C compiler or sysroot.

```sh
cd experiments/PORT-4362
node build.mjs                                   # package/prebuilds/linux-{arm64,x64}.node
(cd native && cargo test --release)
node test/addon.test.mjs                         # on this machine
python3 runtimes/fetch.py /tmp/rt                # pinned Node, musl, glibc, and qemu
bash runtimes/run.sh /tmp/rt/arm64-musl "$PWD" /w/test/addon.test.mjs
```

The demo compiles Uniswap V2 inside arm64 musl. `$X` holds the npm packages, the three solc versions, this
directory, and today's binary:

```sh
bash runtimes/run.sh /tmp/rt/arm64-musl "$X" /w/PORT-4362/test/compile.mjs /w/solc /w/node_modules \
  /w/today/tevm_resolutions_rs.linux-arm64-musl.node
```

The comparisons:

```sh
# Today's binary, with the command from release.yml (cargo-zigbuild and zig 0.14.1 on PATH).
(cd ../../packages/resolutions-rs && napi build --platform --release --no-js \
  --target aarch64-unknown-linux-musl --cross-compile)
# The napi-rs control. Add `--features mimalloc` for the second variant.
(cd napi-control && napi build --platform --release --no-js --target x86_64-unknown-linux-musl --cross-compile)
node test/parity.mjs "$TODAY_NODE" "$PACKAGES"
node test/install-matrix.mjs --repo ../.. --today "$TODAY_DIR" --work "$X/matrix" --work-inside /w/matrix \
  --runner "bash $PWD/runtimes/run.sh /tmp/rt/arm64-musl $X" --published
node bench/run.mjs --first "$ENTRY" --project "$DIRECTORY" today="$TODAY_NODE" single="$PWD/package/index.js"
```

Built with rustc 1.100.1. The repository pins 1.98.0, which was not installed. VibeLang and AOT JavaScript were
not evaluated.
