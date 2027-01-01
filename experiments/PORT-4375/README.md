# PORT-4375: Solidity bundling on Alpine without a libc-specific package

Subject: `packages/runtime-rs/npm/linux-x64-musl`, published as `@tevm/runtime-rs-linux-x64-musl`,
at evmts/tevm-bundler `d967a8fc2cb4131ea44c42ede222133ba9324f7b`.

**Decision: EXPERIMENT.** Do not switch the bundler. The current stack, with five changes, gives Alpine
users most of the speed. Keep `tevmc` as an opt-in pilot for generating contract modules in containers
that have no JavaScript runtime. The numbers that would change this are under [Threshold](#threshold).

Labels: **measured** ran here, **derived** follows from something measured, **unmeasured** did not run.

## What the package is, and what its users get today

It is a napi-rs platform wrapper: a `package.json` that npm selects by `os`, `cpu` and `libc`, meant to
carry `tevm_runtime_rs.linux-x64-musl.node`. That binary only turns solc artifacts into module text.
evmts owns it. No package in this workspace depends on `@tevm/runtime-rs`. The bundlers use `@tevm/runtime`.

On a real musl build of Node 24.19.0 (measured):

| What an Alpine user tries | What happens |
|---|---|
| Install `@tevm/runtime-rs` (`latest`, `next` or `rc`) and require it | Installs, then throws `Failed to load native binding` |
| Add `@tevm/runtime-rs-linux-x64-musl` by hand | Same. The published 0.1.0 and 1.0.0-rc.151 hold no `.node` file |
| Build the binary from this commit | Loads and works, but its `artifacts` export lacks `abi`, `userdoc` and `evm`, and NatSpec is dropped |
| Run `tevm-gen` | `TypeError: solc.compile is not a function`. Also on glibc Node. It needs Bun |
| Restore `.tevm` in CI after a new checkout | Every contract recompiles, because the cache also requires equal file times |
| Build the same commit in another directory | Different bytecode, because absolute paths enter solc's metadata hash |

So publishing the missing binary would not help. It replaces JavaScript codegen that takes milliseconds
(see Results), and its output differs.

## What was compared

1. **Original**: the `@tevm/*` packages built from this commit, unmodified.
2. **Improved current stack** (`bench/improved-plugin.mjs`): the same code, unmodified, with a native static
   solc, output requested for the entry file only, solc processes side by side, a cache that trusts its
   stored content hash, and the pipeline bundled into one 0.3 MB file.
3. **tevmc** (`tevmc/`, `plugin/`): one 0.8 MB static Rust executable that does everything around solc:
   configuration, import resolution, a content-addressed cache, parallel solc and codegen.

Neither 2 nor 3 has a libc-specific part, so neither needs this platform package.

`tevmc` reproduces the original's output byte for byte. That includes the bytecode, whose metadata hash
covers every source text and name. It adds what the original cannot do: run with no JavaScript runtime,
`--relocatable` bytecode that is equal in every directory, `--check` for CI, and builds from committed
`.sol.ts` files with no compiler installed.

## Results

Measured on musl Node 24.19.0, 4 x Xeon 2.10 GHz, under the machine's shared benchmark lock. Load average
was 1.3 to 2.1. Milliseconds of wall time for a new process, median (min-max). Arms are interleaved and rotate.
`cold`: every source changed. `warm`: nothing changed. `checkout`: equal contents, new file times.

`bundle`: esbuild over an app that imports every contract.

| | 5 contracts, n=5: cold | warm | checkout | 30 contracts, n=3: cold | warm | checkout |
|---|---|---|---|---|---|---|
| Original | 3229 (3121-3323) | 1736 (1698-1795) | 3232 (3184-3294) | 7129 (6902-7236) | 1937 (1846-2021) | 7303 (6990-7531) |
| Improved | 605 (527-623) | 368 (338-386) | 367 (343-380) | 1179 (1177-1240) | 512 (505-523) | 528 (493-531) |
| tevmc | 342 (329-363) | 267 (254-274) | 284 (259-298) | 557 (529-567) | 329 (322-338) | 331 (326-333) |
| Floor: modules already generated | 240 (222-252) | 235 (221-266) | 241 (233-250) | 246 (241-262) | 253 (241-278) | 263 (243-263) |

`gen`: write a `.sol.ts` beside every contract. The original's `tevm-gen` needed a two-line import fix to
run on Node at all (`bench/arm.mjs`).

| | 5 contracts, n=5: cold | warm | checkout | 30 contracts, n=3: cold | warm | checkout |
|---|---|---|---|---|---|---|
| Original | 3310 (3210-3363) | 1388 (1369-1414) | 3248 (3199-3323) | 7110 (6885-7119) | 1561 (1545-1567) | 7019 (6915-7124) |
| Improved | 489 (450-501) | 204 (199-218) | 207 (195-207) | 1015 (911-1048) | 366 (356-381) | 376 (345-381) |
| tevmc | 140 (136-166) | 15 (15-16) | 14 (14-15) | 240 (234-246) | 33 (32-34) | 33 (32-34) |

- For a bundler user, the improved current stack already gives 90% of the cold saving at 30 contracts
  (5.95 of 6.57 s, derived). `tevmc` saves another 0.62 s cold and 0.18 s warm.
- Generation is where `tevmc` differs in kind: 33 ms against 366 ms warm, and no Node.
- Peak memory of the whole process tree, cold `bundle`, 30 contracts, one run each: 524, 288 and 239 MB. The
  floor is 191 MB.
- Codegen alone, 5 modules, n=50: JavaScript 2.4 ms (1.9-3.6), the original native binding 4.7 ms (4.3-6.7)
  including the JSON it must be given. The binary this package would carry is slower.

### Correctness (measured)

- Fixture: 40 of 40 outputs identical to the original (5 files, 4 formats, with and without bytecode).
- OpenZeppelin 5.6.1, all 226 files as entry points: 1,712 outputs identical. In 8 more both sides report
  solc's error. In 88 the file declares no contract: the original throws, `tevmc` writes an empty module.
- Import rewriting against the original on random hostile text: 6,000 cases, 4,237 identical and 1,763
  rejected by both. An earlier run found a crash on multi-byte text, now fixed and covered by a unit test.
- Negative control: `--relocatable` output has the same length as the default and must compare unequal. It does.
- Every benchmark round compares all arms' outputs before it reports a time.

### Install (measured)

| | Added to a project that has `@tevm/contract` and esbuild |
|---|---|
| `@tevm/esbuild-plugin@rc` from npm | 149 packages, 137 MB |
| tevmc tarball | 1 package, 16.7 MB (6.9 MB download), 15.8 MB of it solc |
| Improved current stack | about 16 MB: the same solc and one JavaScript file (derived) |

The small install comes from the static solc and from bundling. It is not an advantage of Rust.
One tarball, with no `libc` field, installs and bundles the app on musl Node 24.19.0 and glibc Node 22.24.0.

## Results against tevmc

- **Not every solc runs on Alpine.** Of 96 official Linux x64 releases, 0.7.6 to 0.8.28 (30 releases) need a
  glibc loader (measured from the ELF headers of all 96). Projects pinned to those must use
  `--solc node_modules/.bin/solc-wasm`, and then the cold-build gain is gone: 4.3 s for the
  fixture in one run outside the lock, against 3.3 s for the original. The improved stack has the same limit.
- Much of its first lead was not about the language. Before the improved stack ran solc side by side, the
  cold gap at 30 contracts was 1,218 ms. Now it is 622 ms. Serial solc also used less memory in `gen` than
  `tevmc` does (138 against 160 MB).
- Not supported: `foundryProject`, the config's `cacheDir`, ASTs, the synchronous API that the TypeScript
  server plugin uses, any platform but x64 Linux.
- Different on purpose: a file with no contracts gives an empty module and not an error. Errors that solc
  finds only while generating code for a library nobody imported directly are not reported.
- It ships solc, which is GPL-3.0. That needs a decision before any publication.

## Threshold

Measure cold `bundle` with 30 contracts, `tevmc` against the improved stack, both as in `bench/bench.mjs`.

- **SWITCH** if `tevmc` is at least 1,000 ms faster at the median **and** at least 90% of official solc
  releases start natively on musl. Today: 622 ms and 69% (66 of 96).
- **STAY**, and drop `tevmc`, if the gap falls under 200 ms and no user asks for generation without Node.

## Run it

Needs x64 Linux with curl, python3, dpkg, rustup, Node 22.15 or later and pnpm, and about 2 GB of disk.
Nothing is installed on the system. Give it a directory outside this repository.

```sh
cd experiments/PORT-4375
bash setup.sh /path/to/empty/dir && . /path/to/empty/dir/env.sh

bash demo.sh                                    # compile the fixture with no JavaScript involved

(cd tevmc && cargo test)
$MUSL_NODE --test test/*.test.mjs               # musl Node
node --test test/*.test.mjs                     # the host's glibc Node
PORT_CORPUS=full FUZZ_RUNS=6000 FUZZ_SEED=20261225 $MUSL_NODE --test test/parity.test.mjs

$MUSL_NODE bench/bench.mjs --rounds 5 --memory
$MUSL_NODE bench/bench.mjs --rounds 3 --scale 25 --memory
```

`bench/native-binding.mjs INDEX_JS` compares the original native binding with the JavaScript codegen. It
needs `packages/runtime-rs` built with `napi build --platform --release --target x86_64-unknown-linux-musl --cross-compile`.

## Not measured

- A complete Alpine root file system. Node, npm and the binaries ran on a real musl loader, but on the
  host's kernel and files. `/usr/bin/ldd` was answered as Alpine's file, since npm reads it to find the libc.
- An image with no libc at all. `tevmc` and solc 0.8.39 have no dynamic loader and ran with an empty
  environment, so it should work (derived).
- arm64, Vite and Rollup end to end (only the plugin's hooks ran), real projects, CI services.
- `setup.sh` from start to finish. Each step ran on its own while this was built.
