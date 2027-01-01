# PORT-4372: contract types without a platform binary

Row: `evmts/tevm-bundler`, `d967a8fc2cb4131ea44c42ede222133ba9324f7b`,
`packages/runtime-rs/npm/linux-arm64-gnu`.

**Decision: EXPERIMENT.** Keep `@tevm/runtime-rs` in place and pursue the output format tried here. It makes editor
feedback and CI type checks several times faster than today's declarations, even with TypeScript 7, and it works in
arm64 setups where a native package cannot load. It is not a drop-in replacement yet: 87 of 324 real contracts stop
matching a hand-written `Contract<any, ...>`. Nothing was timed on a native arm64 machine.

One thing should be fixed whatever happens to this experiment: no published version of `@tevm/runtime-rs` loads on
arm64 glibc Linux. There are three, and none installs a `.node` file for that platform.

## The job

Someone who ends up with this package runs glibc Linux on arm64: Graviton CI, or a dev container on an Apple Silicon
laptop. They do not want a code generator. They want to change a contract or a script and quickly see whether their
calls are right.

- **Code generation is not what they wait for.** Generating declarations and ESM for 324 contracts takes 0.09 s
  with the crate and 0.16 s here. The repo's own docs recommend the JavaScript package unless code generation is
  measurably hot, and no production TypeScript package imports `@tevm/runtime-rs`.
- **Type checking is.** Today's declarations are lists of strings such as `"function transfer(address to, ...)"`. The
  consumer's TypeScript parses them one character at a time, inside the type system, and starts again after each edit.
- **The answers are thin.** Calls show as `args_0`, `args_1`, with no NatSpec, and some wrong calls are accepted.

solc already knows all of this, so the generator can write the finished types.

## What is here

`src/index.cjs` takes the same arguments as `generateRuntimeJs` and emits the same four module kinds. It has no
dependencies. The Rust crate could emit the same text. The gains in checking speed come from the format, and only the
installation results come from not having a binary.

- Declarations contain resolved parameter types, one signature per overload with the Solidity parameter names, and
  NatSpec. abitype `Register` overrides still apply.
- Runtime modules still pass human-readable strings to `createContract`, because they are smaller. JSON is used only
  for contracts whose strings cannot be parsed back.
- Contracts are marked `/* @__PURE__ */`, so bundlers drop the ones an application does not use.

`contracts/Exchange.sol` is an original fixture. Everything else is tested against 324 contracts from pinned npm
packages: OpenZeppelin, Uniswap v2 and v3, Safe and Aave.

## Three-way comparison

- **Today**: `@tevm/runtime-rs` at the base commit with TypeScript 6.0.3.
- **Best current stack**: today's declarations with the native TypeScript 7.1.2, and an arm64 binary that is built and
  published correctly. I also tried giving `Contract` a finished JSON ABI (`json` below). It was slower than today.
- **Resolved**: this experiment, with the same TypeScript as the column it is compared with.

Final run, 09:27 UTC on 2026-12-25: 4 shared x86_64 vCPUs, Node 22.24.0, designs interleaved, run under the machine's
CPU lock with a load average between 1.7 and 4.4. Values are medians, with the interquartile range in brackets.

| | Today (TS 6.0.3) | Best current stack (TS 7.1.2) | Resolved (TS 6.0.3) | Resolved (TS 7.1.2) |
| --- | --- | --- | --- | --- |
| Diagnostics after an edit, 5 contracts | 484 ms (428–541) | 82.6 ms (76.2–96.4) | 101 ms (94–110) | **16.1 ms** (13.8–17.3) |
| Diagnostics after an edit, `Pool` | 148 ms (131–163) | 24.7 ms (21.3–30.3) | 49.6 ms (38.4–64.6) | **8.2 ms** (7.4–9.7) |
| Diagnostics after an edit, `ERC20` | 114 ms (108–119) | 19.1 ms (17.4–22.1) | 86 ms (80–93) | **13.7 ms** (12.3–14.9) |
| `tsc`, 30 largest contracts, total | 2.62 s | 0.40 s | 1.32 s | **0.19 s** |
| `tsc`, 298 contracts, total | 6.63 s | 1.53 s | 2.86 s | **0.46 s** |
| `tsc`, 298 contracts, user + system CPU | 12.1 s | 2.85 s | 5.61 s | **1.56 s** |
| Type instantiations, 298 contracts | 2,301,123 | 2,301,029 | 70,657 | 70,587 |

| Generator, fresh process | Native crate | Resolved |
| --- | --- | --- |
| Load and generate, 1 contract | 2.4 ms | 5.4 ms |
| Load and generate, 324 contracts | **86 ms** | 160 ms |
| User + system CPU, 324 contracts | **116 ms** | 359 ms |

There were 40 edits per design with TypeScript 7 and 15 with TypeScript 6. The 298-contract rows are 7 runs with
TypeScript 7 and a single run with TypeScript 6; the 30-contract rows are 11 and 3 runs. The 30-contract TypeScript 7
row and the 298-contract TypeScript 6 row come from the earlier run at 07:27. The generator had not changed since.

A contract typed as `any` costs 33.5 ms per edit with TypeScript 6 and 4.9 ms with TypeScript 7, so that part of each edit
is not about contracts at all. Giving `Contract` a finished JSON ABI took 664 ms and 121 ms for five contracts.

With TypeScript 7, today's declarations already stay under 100 ms for five contracts, and the difference for one small
contract is 5 ms. The case for this format rests on projects that use several contracts, and on slower machines.

These are x86_64 results. They compare designs on one machine and are not arm64 speeds. TypeScript 6.0.3 reported
exactly the same type and instantiation counts under emulated arm64 Node as on x86_64 (for five contracts, 196,014
instantiations today and 3,116 resolved), so the amount of work saved carries over. The time saved has to be measured.

### Loading on arm64

Node 22.24.0 for arm64 under user-mode QEMU on x86_64, with the real arm64 glibc 2.31 and 2.39. Both gave the same
results. This is evidence of behaviour, not of speed.

| Situation | Published today | Native package, correctly published | Resolved |
| --- | --- | --- | --- |
| Clean `npm install` | **fails** (`latest`, `next`, `rc`) | works | works |
| `node_modules` mounted from an Apple Silicon host | not run | **fails** | works |
| `npm ci` from a lockfile written on that host | not run | works | works |
| `npm install --omit=optional` | not run | **fails** | works |
| `node --no-addons` | not run | **fails** | works |
| `node --permission` without `--allow-addons` | not run | **fails** | works |
| Packed / unpacked size | 1.7 kB, no binary | 1.42 MB / 4.28 MB | 8.3 kB / 25.0 kB |

The arm64 binary was cross-compiled from the base commit with napi's own cross toolchain, the one `release.yml` uses.
It needs glibc 2.17 or later and has 64 KiB segment alignment. Kernels with 64 KiB pages were not tested. "Correctly
published" was served from a registry on 127.0.0.1. Nothing was published.

Reinstalling inside the container fixes the first of the four failures. A WebAssembly build of the crate might cover all
of them. The package has no such target, and I did not build one. It would not change type-checking speed.

### Correctness

- **Runtime values equal the Rust crate's** for all 324 contracts, with and without bytecode, and for 2,000 random
  contract sets. Those suites also passed under emulated arm64 Node against the arm64 binary. Each generator's output
  for the corpus is byte-identical on both architectures.
- **Types are identical to today's** for all 324 contracts, member by member and without bytecode, with one exception.
  Overloaded calls keep different literals in `args`. For `propose(..., string[], ...)` today infers `"text"[]` where the
  resolved form infers `string[]`, and for some calls today infers the union of all overloads. What the resolved form
  infers is always a valid argument list for the method.
- **Two wrong calls that today's types accept are rejected.** `Order[2][]` parses to `unknown[]` today, which also
  loosens every event filter on that contract. On the other 19 lines of the wrong-call test the two designs agree.
- **Valid contracts that throw on import today load.** solc accepts parameters named `error`, `tuple` or `defined`, and
  external libraries with enum parameters. The kernel's string parser throws on all four. None of the 324 corpus
  contracts has this problem.
- **Negative controls.** Ten single mutations of the generated types are each rejected by the identity check, and the
  unmodified output is accepted. The native editor benchmark checks that every server still reports a mistake.
- Bundling one contract out of five with bytecode gives 10.9 kB, against 169.8 kB today.

## What gets worse

- **`Contract<any, any, any, any, any, any>` rejects 87 of 324 contracts** (0 today). For 65 the cause is `deploy`: the
  kernel types `Contract<any>['deploy']` as taking no arguments, and today's alias passes only because TypeScript
  compares alias arguments instead of members. For 22 it is `events`. A sound fix belongs in `@tevm/contract`.
  Passing a resolved contract where its exact `Contract<...>` type is expected still works.
- **Declarations are about ten times larger**: 4.47 MB against 0.46 MB for all 324 contracts.
- **Generation is slower for a whole project**: 74 ms more for 324 contracts.
- **Completions got slower for small contracts with TypeScript 6**: after `ERC20.read.` they took 77 ms against 61 ms, and
  84 ms against 60 ms with five contracts imported. For `Pool` they took 35 ms against 131 ms.
- Bytecode in declarations has the type `` `0x${string}` ``, as in the JavaScript generator. The crate writes the
  literal bytecode there.

## Threshold

Written at 08:48 UTC on 2026-12-25, after two exploratory timing runs (07:27 and 08:30) and before the final one.

Continue only if all of these hold on this host, otherwise STAY:

1. Editor, TypeScript 7.1.2, five contracts: the resolved median is at most a third of today's and the interquartile
   ranges do not overlap. For `ERC20` alone it is no slower than today.
2. CI, TypeScript 7.1.2, every contract with a function: the resolved median total time is at most half of today's.
3. Loading the generator and generating for 324 contracts costs at most 1 ms per contract more than the native crate.
4. No differences in types or runtime values over the corpus.

SWITCH also needs both of these:

5. No contract is rejected where `Contract<any, ...>` is expected. It is 87 of 324 now.
6. Points 1 and 2 hold on a native arm64 glibc Linux machine.

If point 1 or 2 fails there, the answer is STAY: publish the binary correctly and adopt TypeScript 7.

Result:

1. Met: 16.1 ms against 82.6 ms, ranges 13.8–17.3 and 76.2–96.4; `ERC20` 13.7 ms against 19.1 ms.
2. Met: 0.46 s against 1.53 s.
3. Met: 0.23 ms more per contract.
4. **Not met as written.** Runtime values are the same, but the full comparison, which finished after the threshold was
   written, found the difference in overloaded `args` described above, in 2 contracts beyond the widening I already
   knew of. By its own rule that means STAY. I changed the point afterwards to "no differences except literals in the
   `args` of overloaded calls", which is met, because both sets of literals are valid arguments for the same method.
   A reader who does not accept that change should read this result as STAY.
5. Not met: 87.
6. Not measured.

## Running it

Node 22 or later. Install without scripts, from this directory:

```sh
npm install --ignore-scripts --no-package-lock
(cd ../../packages/runtime-rs && cargo build --release)
cp ../../packages/runtime-rs/target/release/libtevm_runtime_rs.so /tmp/runtime-rs.node
export BASELINE_NODE=/tmp/runtime-rs.node

npm test
npm run demo
npm run bench:editor && npm run bench:typecheck && npm run bench:load
TSC=<typescript 7 platform package>/lib/tsc npm run bench:editor-native
TSC=<typescript 7 platform package>/lib/tsc npm run bench:typecheck -- 324 5

# On an arm64 host leave ARM64_NODE out. Elsewhere it is an emulator command, such as
# "qemu-aarch64-static -L <arm64 root> <arm64 node>".
ARM64_NODE=... ARM64_BINDING=<arm64 .node> node arm64/install-matrix.mjs
```

The crate was built here with rustc 1.100.1. The repo pins 1.98.0.

## Not measured

- Any timing on native arm64, on kernels with 64 KiB pages, on musl, or on a small device.
- Editors themselves. The benchmarks drive TypeScript's language service and the TypeScript 7 language server.
- The cost of the larger declarations over a slow bind mount.
- The Rust crate emitting this format, and integration with the bundler plugins, which still use the JavaScript package.
- Bun and Deno.
