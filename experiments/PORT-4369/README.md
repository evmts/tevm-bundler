# PORT-4369: contract modules for Intel Macs, without a binary

`@tevm/runtime-rs-darwin-x64` exists so that developers on Intel Macs, and on x64 Node under Rosetta, can turn compiled contracts into JS, TypeScript and declaration modules. This experiment gives them that result without a platform package, and moves the slow part of the job, type-checking the generated declarations, from their editor to the generator.

Measurements, the comparison and the decision are in [REPORT.md](./REPORT.md). Nothing here is wired into the published packages.

## What is here

| Path | Contents |
| --- | --- |
| `src/` | The alternative. `generateRuntimeJs` has the same signature as the native export. |
| `native/` | The best improvement on today's design: a smaller Rust core with the same output as `@tevm/runtime`. |
| `bench/macosX64.mjs` | The benchmark to run on a Mac. On other hosts it is a CPU reference and gives no verdict. |
| `bench/compilers.mjs` | Whole-program `tsc` times, for comparing TypeScript 6 and 7. |
| `bench/registry.mjs` | Shows what npm installs on an Intel Mac today. |
| `bench/inspectMacho.mjs` | Reads which Macs a `.node` file can load on. |
| `demo.mjs` | Shows what an editor displays with both kinds of declaration. |

`ts`, `mjs` and `cjs` output is byte-identical to `@tevm/runtime`, with one exception. When a parameter has a name that `createContract` refuses to parse, such as `error`, today's module throws on import. Here it carries the JSON ABI instead.

`dts` output exports the same names with the same types. Editors also get parameter names, NatSpec and go to definition.

## Run it

Run `pnpm install` in the repository root first. The experiment adds no dependencies. It needs Node 22 or later; the results come from Node 26.

```sh
cd experiments/PORT-4369
node demo.mjs
node --test test/*.test.mjs
```

Optional inputs for the tests:

- `LEAN_NATIVE=/path/to/lean.node` also checks the native core.
- `ARTIFACTS=/path/to/contracts.json` also compares types for your own contracts, given as `{ "Name": { "abi": [...] } }`.
- `TYPE_CASES=500` type-checks more generated contracts. The default is 60.

## Measure on macOS x64

Use an Intel Mac, or an x64 build of Node on Apple silicon. `node -p process.arch` must print `x64`.

```sh
# Today's native binding
cargo build --release --locked --target x86_64-apple-darwin --manifest-path ../../packages/runtime-rs/Cargo.toml --target-dir /tmp/port-4369/today
cp /tmp/port-4369/today/x86_64-apple-darwin/release/libtevm_runtime_rs.dylib /tmp/port-4369/today.node

# The smaller native core
cp -R native /tmp/port-4369/native
cargo build --release --target x86_64-apple-darwin --manifest-path /tmp/port-4369/native/Cargo.toml --target-dir /tmp/port-4369/lean
cp /tmp/port-4369/lean/x86_64-apple-darwin/release/libport_4369_native.dylib /tmp/port-4369/lean.node

node bench/macosX64.mjs --today /tmp/port-4369/today.node --lean /tmp/port-4369/lean.node --out /tmp/port-4369/report.json
```

The benchmark stops if any generator that promises the documented text prints something else. It then reports the thresholds from REPORT.md and whether this Mac meets them.

## Check the published packages

This installs packages from npm into an empty directory, without running their scripts:

```sh
node bench/registry.mjs /tmp/port-4369/registry
node bench/inspectMacho.mjs /tmp/port-4369/today.node
```
