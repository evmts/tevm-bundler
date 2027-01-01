# PORT-4374: Solidity imports on x86-64 Linux without a compiler

An experiment for the users of `@tevm/runtime-rs-linux-x64-gnu` (`packages/runtime-rs/npm/linux-x64-gnu`): people who
import `.sol` files from JavaScript on 64-bit Intel or AMD Linux, on laptops, in CI and in small containers.

It replaces the Rust binding and, for ordinary imports, the Solidity compiler as well, with one small native file.
The file needs no C library, so the same bytes load on every glibc and on musl. It reads the Solidity sources itself and
writes the module that `@tevm/runtime` would have written, byte for byte. When it cannot be sure of the answer it says so,
and the original pipeline takes over.

**Status: experiment.** Nothing here is wired into a published package.

## What the package cannot do today

Checked on 2026-12-25 against the public npm registry and a build of commit `d967a8fc`.

- It is not on npm. The package and every version and tag tried (0.0.0, 0.1.0, 1.0.0, next.148, rc.151, latest, next, rc)
  answer 404. The parent `@tevm/runtime-rs` installs, and then throws `Failed to load native binding`.
- Built with the flags in `release.yml`, the binary needs glibc 2.34. It fails on glibc 2.31, which Ubuntu 20.04 and Debian 11
  ship, and on everything older, although the package only asks for `libc: glibc` and Node.js 14.
- It covers the last step only, turning compiler output into text. The step before it loads an 11 MB WebAssembly compiler.
- Its output is not the output of `@tevm/runtime`. On 1,529 real files every module differed: another item order in 797 of
  them, method documentation dropped in all 288 that have it, and a different `artifacts` export.
- Files pinned to another compiler, such as Uniswap v2 and v3, cannot be imported at the default version.

## Design

| Piece | What it does |
| --- | --- |
| `engine/` | C, one translation unit. Parses declarations, linearizes inheritance, resolves types, follows calls to find the errors and events a contract can reach, prints the module. |
| `build.sh` | Builds it with gcc or clang and fails if anything but Node-API symbols stays undefined. |
| `js/index.mjs` | `createImporter` reads files and resolves imports with the rules of `@tevm/resolutions`. `withFallback` has the methods of `bundler()` and calls the original for bytecode, ASTs and declined files. |
| `js/register.mjs` | Lets plain Node.js import `.sol` files. |
| `js/cli.mjs` | Writes declarations for a whole tree. |
| `improved/` | The best version of the current stack: the same `bundler()` with the native solc binary, and without loading the WebAssembly one. |

No compiler runs, so three things differ from today, on purpose:

- A file whose function bodies do not compile still gets types. The engine reports syntax errors only, and none of
  solc's warnings, so `forge build` or solc has to stay in CI to catch the rest.
- Every `pragma` is accepted. ABIs do not depend on it, which `test/pinned-compilers.mjs` checks against the pinned compilers.
- `.s.sol` files need bytecode, so they always go to solc.

## Run it

Needs gcc or clang, and Node.js 14.18 or later (22.15 for `register.mjs` and the benchmark).

```sh
cd experiments/PORT-4374
sh build.sh                                              # writes engine.linux-x64.node
node --expose-gc --test test/engine.test.mjs             # needs nothing else
```

Demo, from a project that has `@tevm/contract` and `@noble/hashes` installed:

```sh
node --import <here>/js/register.mjs <here>/demo/app.mjs
node <here>/js/cli.mjs --keccak @noble/hashes/sha3.js --out types node_modules/@openzeppelin/contracts
```

The checks against upstream need a checkout with `base-bundler`, `bundler-cache`, `compiler`, `config`, `runtime` and `solc`
built (`$TEVM`), a native solc 0.8.39 from `ethereum/solc-bin` (`$SOLC`), a `node_modules` with Solidity packages
(`$CORPUS`), and an absolute path to `@noble/hashes/sha3.js` (`$KECCAK`).

```sh
node test/differential.mjs --tevm $TEVM --solc $SOLC --corpus $CORPUS --keccak $KECCAK @openzeppelin/contracts solady/src
node test/pinned-compilers.mjs --solcs <dir with solc-X.Y.Z> --corpus $CORPUS --keccak $KECCAK @uniswap/v3-core
node test/mutate.mjs --solc $SOLC --corpus $CORPUS --keccak $KECCAK --runs 2500 --seed 11 @openzeppelin/contracts
node test/fallback.mjs --tevm $TEVM --solc $SOLC --keccak $KECCAK
node test/golden.mjs --tevm $TEVM --solc $SOLC           # regenerates test/golden from the original
TEVM=$TEVM SOLC=$SOLC KECCAK=$KECCAK python3 bench/run.py $CORPUS 15
bash lab/install.sh ../../packages/runtime-rs <runtime-rs binary> engine.linux-x64.node
LAB=<dir> bash lab/matrix.sh <binding.node>...
```

`lab/matrix.sh` runs official Node.js builds on other C libraries through those libraries' own loaders. `$LAB/gXYZ` holds
the extracted `libc6`, `libgcc` and `libstdc++6` packages of one Ubuntu release (`dpkg-deb -x`, from archive.ubuntu.com and
old-releases.ubuntu.com), `$LAB/nodes/node-vA.B.C-linux-x64` the nodejs.org archives, `$LAB/musl` the Ubuntu `musl` package
and `$LAB/musl-node` the `nodejs-wheel-binaries` musllinux wheel from PyPI. This tests the C library, not whole
distributions or their kernels.

## Results

All of this was measured on one 4-core x86-64 machine shared with other jobs. Timings come from one run that held the machine's
lock for heavy work, with the three versions interleaved. All three produced identical output in every case.

### Speed and memory

Whole process, Node.js 22.24, median (fastest to slowest), then peak resident memory including child processes.

| Case | Today | Improved current stack | Engine |
| --- | --- | --- | --- |
| startup only, n=15 | 964 ms (920 to 1,009), 253 MB | 650 ms (622 to 688), 136 MB | 61 ms (54 to 73), 48 MB |
| one import, ERC20 (5 files), n=15 | 1,095 ms (1,004 to 1,297), 273 MB | 698 ms (649 to 718), 136 MB | 61 ms (58 to 81), 53 MB |
| one import, Governor (28 files), n=15 | 1,345 ms (1,271 to 1,414), 296 MB | 759 ms (715 to 830), 144 MB | 64 ms (61 to 83), 57 MB |
| the same, warm .tevm cache, n=15 | 964 ms (882 to 990), 256 MB | 662 ms (626 to 706), 141 MB | 64 ms (61 to 70), 57 MB |
| project with 20 imports, n=5 | 2,960 ms (2,899 to 3,039), 330 MB | 1,431 ms (1,419 to 1,489), 149 MB | 74 ms (73 to 77), 60 MB |
| declarations for all of OpenZeppelin, one compiler call, n=7 | 2,719 ms (2,581 to 2,815), 339 MB | 1,233 ms (1,140 to 1,256), 142 MB | 139 ms (135 to 147), 74 MB |
| edit one file under Governor, n=5 | 3,821 ms (3,803 to 3,875), 331 MB | 1,694 ms (1,649 to 1,721), 146 MB | 77 ms (65 to 78), 59 MB |

| Work after startup | Today | Improved | Engine |
| --- | --- | --- | --- |
| one import, ERC20 (5 files) | 132 ms | 34.6 ms | 1.5 ms |
| one import, Governor (28 files) | 398 ms | 113 ms | 6.5 ms |
| the same, warm .tevm cache | 16.4 ms | 23.1 ms | 6.5 ms |
| project with 20 imports | 2,021 ms | 786 ms | 17.1 ms |
| declarations for all of OpenZeppelin, one compiler call | 1,761 ms | 590 ms | 74.7 ms |
| edit one file under Governor, per edit | 206 ms | 80.5 ms | 0.9 ms |

In no case do the ranges of the engine and the improved stack overlap. "Startup" is loading each version's own JavaScript, and the
original packages could shed part of theirs, so the second table is the fairer one for the design. The uncached cases spare the
original its cache writes.

### Correctness

| Check | Result |
| --- | --- |
| 18 package trees (OpenZeppelin 4.8.3 to 5.6.1, solady, solmate, Uniswap v2 to v4, Safe, Chainlink and others) against the original pipeline with solc 0.8.39 | 1,529 files that the original accepts: all four module formats byte-identical in every one, none declined |
| The other 301 files | 238 fail in both (131 have no contract, 107 miss an import). 63 get types only from the engine: 34 want another compiler version, 21 have a pragma form that the original does not accept, 8 do not compile. |
| ABIs of pinned files against the compiler their pragma allows (0.5.16, 0.7.6, 0.8.19, 0.8.26, 0.8.39) | 411 identical, 0 different, ignoring the `constant` and `payable` fields that only old compilers write |
| 7,500 mutations on fresh seeds, 6,790 of them judged by solc | solc accepted 1,471: 1,470 identical, 1 declined, 0 different |
| `withFallback` in front of the real `bundler()` | same code and same files to watch in every format, and only the bytecode request reached solc |
| 30,000 damaged files through a build that traps on undefined behaviour (scratch script, not included) | no crash |

The mutation test earned its place: earlier seeds found two mistakes (which library functions belong in an ABI, and a leading empty
`///` line), and both are fixed. They also show that agreement on published code alone proves less than it seems to.

### Where it loads

The same 91 KB file produced the correct module in all 14 combinations.

| C library, Node.js | Release build of runtime-rs | With `--use-napi-cross` | Engine |
| --- | --- | --- | --- |
| glibc 2.17 (14, 16), 2.23, 2.27 (16), 2.28 (18, 22), 2.31 (20, 22) | fails | loads | loads |
| glibc 2.34, 2.35, 2.36, 2.39, 2.43 (22 to 26) | loads | loads | loads |
| musl (24) | fails | fails | loads |

The package is not meant for musl. Its failure there names `libgcc_s.so.1`, which this lab has only under another file name.

### Installing

Both designs packed locally, the original with the platform package that npm lacks. Download: 1,454 KB against 52 KB.

| Install | runtime-rs | Engine |
| --- | --- | --- |
| `npm install` | works | works |
| `--omit=optional`, also with `npm ci` | fails to load | works |
| `--libc=musl`, then run on glibc | fails to load | works |
| `--os=darwin --cpu=arm64`, then run on Linux | fails to load | works |

## Decision

**EXPERIMENT.** The result is a different product, not a faster version of the same one: Solidity imports with no compiler to load,
download or match, on any x86-64 Linux. It is not a SWITCH yet, because its correctness rests on comparison with solc rather than
on solc itself, and it covers one architecture.

Switch the path without bytecode to the engine, with solc as the fallback, when all of these hold:

1. No differing module over at least 10,000 files from 50 packages and 20,000 accepted mutants on new seeds, with at most 1% declined,
   repeated for each solc release that becomes the default.
2. The 20-import project takes at most a quarter of the improved stack's time. It takes 5% here.
3. The lab matrix also passes in real images: CentOS 7, Debian 10 and 11, Ubuntu 20.04, `node:slim` and Alpine.
4. The maintainers accept that importing a file no longer reports errors inside function bodies.

Stay on the improved stack if a difference turns up that cannot be made a decline, if point 2 rises above one half, or if point 4 is refused.

Whatever happens to the experiment, three changes to the current package stand on their own evidence:

- Publish it. The first publish is a manual step for the maintainers.
- Add `--use-napi-cross` to the `x86_64-unknown-linux-gnu` row of `release.yml`. That lowers the requirement
  from glibc 2.34 to 2.16 by its symbols, and the build loads on 2.17.
- Stop loading the WebAssembly compiler on a cache hit, and accept a native solc. That halves the time of the 20-import project.
