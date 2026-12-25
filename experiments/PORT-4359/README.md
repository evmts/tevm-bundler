# PORT-4359: a FreeBSD package that does not depend on FreeBSD

`@tevm/resolutions-rs-freebsd-x64` should give a FreeBSD developer the fast Solidity
import resolver after a plain `npm install`. Today it cannot. Both versions on npm
(`0.0.0` and `1.0.0-rc.151`) hold a manifest, a README and a licence, but no
`.node` file. No version of `@tevm/resolutions-rs` lists the package as a
dependency either, so `require('@tevm/resolutions-rs')` throws
`Failed to load native binding` when the platform is FreeBSD (simulated on Linux).

`main` already builds this addon in a FreeBSD 15.0 virtual machine and checks that
the file exists before publishing. Version 1.0.0 is not on npm yet. This experiment
asks whether FreeBSD users can get more than that.

## Three designs

| | Rust addon built in a VM (`main`) | Rust addon cross-built on Linux | Portable package (this prototype) |
| --- | --- | --- | --- |
| Contents | one `.node` per OS and CPU | the same | 6 KB of WebAssembly and one `.cjs` file |
| FreeBSD needed to build | yes | no | no |
| Runs where | amd64, releases that have its symbols | the same, provable with `native-abi.mjs` | amd64 and arm64 from the same bytes |
| Loaded before publishing | no, only built | needs a FreeBSD machine | yes, the shipped bytes run in any CI |

The portable package keeps the package name, the two exported functions and their
types, so the existing loader finds it without a change. `core/scan.rs` finds the
import directives with 16-byte SIMD loads and imports nothing. `core/index.cjs` does
path resolution and file access through `node:fs`.

## Run it

```sh
# Any OS with rustc and `rustup target add wasm32-unknown-unknown`
node build.mjs dist
node --test test/scan.test.mjs test/install.test.mjs

# FreeBSD 14 or 15, amd64 or arm64: copy this repository with `dist`, then
node freebsd-check.mjs dist
PORTABLE_CORE=dist/core.wasm node --test test/scan.test.mjs

# Against the Rust addon (`napi build --platform --release --no-js`)
export ORIGINAL_ADDON=/path/to/tevm_resolutions_rs.<platform>.node
export SOLIDITY_MODULES=/path/to/node_modules   # packages listed in corpus.mjs
node --test 'test/*.test.mjs'
PORTABLE_PACKAGE=dist/freebsd-x64 node bench/bench.mjs
```

The cross-built addon needs zig 0.17.1 and cargo-zigbuild 0.25.1:

```sh
napi build --platform --release --no-js --target x86_64-unknown-freebsd --cross-compile
node native-abi.mjs tevm_resolutions_rs.freebsd-x64.node 14
```

## Measured on Linux x64, Node 22.24

Medians of 20 to 25 interleaved rounds against the addon built from this source.
The benchmark checks that both return the same graph before it starts timing.

| Task | Addon | Portable |
| --- | --- | --- |
| OpenZeppelin graph, 227 modules | 19.9 ms | 6.2 ms |
| Solady graph, 115 modules | 21.3 ms | 6.2 ms |
| One ERC20, 5 modules | 0.53 ms | 0.10 ms |
| Generated graph, 2,000 modules | 110.6 ms | 23.3 ms |
| One 8 MB file | 80.0 ms | 13.5 ms |
| New process, OpenZeppelin graph | 31.4 ms | 19.2 ms |
| New process, one ERC20 | **2.3 ms** | 3.4 ms |
| OpenZeppelin graph, 1 ms added to every open | **57.5 ms** | 74.4 ms |

The last two rows are losses. An earlier run on a busier machine gave the same order
on every row it had, but only a 5 % gap on the last one. The longest event-loop stall
had no stable winner: 2.7 ms against the addon's 1.6 ms here, 3.4 ms against 15.9 ms
before.

## What differs from the addon

- The addon parses the whole file and rejects any syntax error. The portable package
  checks import directives, pragmas, strings, comments and brace balance. It leaves
  errors inside contract bodies to the Solidity compiler.
- Error messages keep the prefix, the kind and `code`, but not the Rust debug text.
- `napi pre-publish` refuses a platform package whose `main` is not a `.node` file.
  Adopting this design means publishing the package without that step.

## Decision: EXPERIMENT

Nothing here has run on FreeBSD. Switch the wrapper only if `freebsd-check.mjs`
prints `"pass":true` on FreeBSD 14 and 15, on amd64 and arm64, with
`ORIGINAL_ADDON` set to the addon from the release workflow on amd64. It passes when
the package loads through the unmodified loader, its graph has the recorded digest
of the Rust addon's output, and its median time is no worse than the addon's.

Keep the Rust addon if any of these runs fails, or if a source turns up that the
addon accepts and the portable package refuses.
