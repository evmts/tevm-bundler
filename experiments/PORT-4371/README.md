# PORT-4371: TEVM modules on a 32-bit ARM board, without Node

`tevm-modgen` turns solc output into the modules that `@tevm/runtime-rs` generates. It is one static
program. It needs no Node and no particular libc. As a 32-bit program it peaked at 0.5 MiB of memory on a
22 MiB build and at 1.4 MiB on a 259 MiB build.

[REPORT.md](./REPORT.md) has the measurements and the decision.

```
tevm-modgen build-info.json --out generated --types ts,dts
```

The input is a solc standard-JSON output, or a Hardhat or Foundry build-info file. Output is
byte-identical to `packages/runtime-rs`. Differences in behaviour:

- Malformed input is an error before the first file is written.
- A file whose content would not change is not written, so its modification time stays.
- A source the generator cannot handle is reported, and the other sources are still generated.
- Modules of sources that were removed, or that now fail, stay in the output directory.
- Contract names must be Solidity identifiers. `runtime-rs` also takes other Unicode names.
- The input must be a regular file, because it is read twice. A pipe does not work.

## Layout

| Path | What it is |
| --- | --- |
| `src/` | The generator: a library without dependencies, and a command |
| `addon/` | The same library as a Node addon. This is the best case for the current stack |
| `oracle/` | `packages/runtime-rs` as a command, to measure it without Node |
| `demo/` | Compiler output to a type-checked, bundled web app, with no JavaScript runtime |
| `bench/` | Callers for each design, and a harness for time, memory and disk writes |
| `test/` | Differential test against the built addon, and negative controls |

Nothing in the workspace refers to this directory.

## Build

```sh
cargo build --release                                       # this machine
cargo build --release --target arm-unknown-linux-musleabihf # every 32-bit hard-float ARM board
(cd addon && cargo build --release)                         # Node addon
```

For the ARM target, set `CARGO_TARGET_ARM_UNKNOWN_LINUX_MUSLEABIHF_RUSTFLAGS` to
`-Clinker=rust-lld -Clink-self-contained=yes`. No C cross compiler is needed. The target is ARMv6, so the
program also runs on ARMv7 boards.

## Test

The tests compare against the real addon. Build it with `cargo build --release` in `packages/runtime-rs`,
and copy `libtevm_runtime_rs.so` to a name that ends in `.node`.

```sh
export TEVM_RUNTIME_RS=/path/to/tevm_runtime_rs.linux-x64-gnu.node
cargo test
node --test test/*.test.mjs
FUZZ_PROJECTS=400 node --test test/*.test.mjs
TEVM_MODGEN="qemu-arm-static -cpu arm1176 /path/to/tevm-modgen" node --test test/*.test.mjs
```

## Demo

```sh
MODGEN=tevm-modgen TSC=.../typescript-linux-arm/lib/tsc ESBUILD=.../@esbuild/linux-arm/bin/esbuild \
NODE_MODULES=/path/to/node_modules demo/no-node.sh build-info.json /tmp/demo
```

`@typescript/typescript-linux-arm` and `@esbuild/linux-arm` are npm packages that hold native programs.
`node_modules` must have `@tevm/contract`. `app.js` runs in a browser.

## Benchmark

```sh
python3 bench/measure.py --input build-info.json -n 9 --floor \
  "today=node bench/today.mjs {in} {out} ts" \
  "improved=node bench/improved.mjs {in} {out} ts" \
  "modgen=target/release/tevm-modgen {in} --out {out} --types ts --stats"
```

`today.mjs` needs `TEVM_RUNTIME_RS`, and `improved.mjs` needs `TEVM_MODGEN_ADDON`. `--copies 10` repeats an
OpenZeppelin build ten times in memory.
