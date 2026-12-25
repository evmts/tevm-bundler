# solmap: Solidity types that keep up with typing

An experiment for PORT-4368, `@tevm/runtime-rs-darwin-arm64`, at `d967a8fc2cb4131ea44c42ede222133ba9324f7b`.

**Decision: EXPERIMENT with the Solidity front end. Do not build a platform package for it.** Reading declarations instead of compiling makes types about 7 times faster to update than the best version of today's stack. Native code adds almost nothing to that: the same front end as WebAssembly was within 1 ms per edit. No Mac was available, so every macOS claim here is unmeasured.

## The unmet job

A developer edits `Vault.sol` and calls it from `index.ts`. They need TypeScript to know the contract as it is on screen, while they type, with the TypeScript version that `npm install typescript` gives them.

They cannot have that today:

- `typescript@latest` is 7.1.2, a native program without a JavaScript API. `@tevm/ts-plugin` cannot load in it, so `.sol` imports have no types.
- On TypeScript 6 the types follow saved files, after a full solc compile. One half-typed function makes the plugin serve `export {}`, and every type from that file disappears.
- The platform package does not help. It generates code from ABIs that solc has already produced, no production TypeScript package imports it, and the published `@tevm/runtime-rs-darwin-arm64` versions (0.1.0 and 1.0.0-rc.151) contain no binary. For the demo contract the x64 build took 0.27 ms where the JavaScript generator took 0.10 ms, because its input crosses the boundary as JSON.

## Three designs

| | Today | Best improvement on the current stack | This experiment |
| --- | --- | --- | --- |
| Types from | solc-js and `@tevm/runtime` | the same, behind TypeScript 7's content mapper protocol, keeping the last good types on error | a Solidity declaration reader in Rust that tolerates errors, and also keeps the last good types |
| Delivered as | tsserver plugin | Node process | native executable, or WebAssembly in Node |
| Source | [`packages/ts-plugin`](../../packages/ts-plugin) | [`bench/solc-mapper`](bench/solc-mapper) | [`src`](src), [`mapper`](mapper), [`bench/wasm-mapper`](bench/wasm-mapper) |

solc stays the authority for bytecode and for Solidity errors. solmap only answers what TypeScript asks: names, types, documentation and positions.

## Results

Linux x64, 4 shared Xeon cores at 2.30 GHz, Node 26.15.1, TypeScript 7.1.2, load average 1.9 to 3.4. The demo contract is an ERC-4626 vault with 22 source files. These are not macOS numbers.

**From a change in Solidity to TypeScript's answer**

| | Today, TypeScript 6 | solc mapper | solmap | solmap as WebAssembly |
| --- | ---: | ---: | ---: | ---: |
| Works with TypeScript 7 | no | yes | yes | yes |
| Starts on | save | keystroke | keystroke | keystroke |
| Change to types, median | 464 ms | 214 ms | 31 ms | 30 ms |
| Change to types, p95 | 627 ms | 284 ms | 42 ms | 41 ms |
| Server start to first types | 2541 ms | 1085 ms | 197 ms | 211 ms |
| Mapper memory | in tsserver | 282 MB | 4 MB | 68 MB |

n = 60 edits, and 20 saves for today's design. Its time includes tsserver's own delay before it reacts to a changed file.

**Types while typing.** 152 states sampled from seven edits to the contract, every fifth keystroke:

| Edit | Today: states without types | solc mapper | solmap |
| --- | ---: | ---: | ---: |
| New function | 63 of 66 | 0 | 0 |
| New struct and getter | 22 of 24 | 0 | 0 |
| Extra parameter on a used function | 3 of 5 | 0 | 0 |
| New field in a used struct | 4 of 4 | 0 | 0 |
| Retype an import | 33 of 34 | 0 | 0 |
| Retype the base contracts | 12 of 13 | 0 | 0 |
| Retype a parameter | 2 of 6 | 0 | 0 |
| **All** | **139 of 152** | **0** | **0** |

Today's column assumes a save after every keystroke. Keeping types during an edit is therefore not an advantage of solmap: the current stack can do it too. solmap's advantage is time, and that a new function can be called from TypeScript after about 110 of its 326 keystrokes, once its header is complete, where solc needs all but the last.

**`tsc --noEmit`, median of 7**

| | 1 contract, wall | 1 contract, CPU | 20 contracts, wall | 20 contracts, CPU |
| --- | ---: | ---: | ---: | ---: |
| solmap, no cache | 270 ms | 646 ms | 256 ms | 851 ms |
| solmap as WebAssembly, no cache | 312 ms | 682 ms | 320 ms | 1005 ms |
| solc mapper, every contract changed | 1120 ms | 1725 ms | 3740 ms | 5531 ms |
| solc mapper, warm cache | 762 ms | 1285 ms | 725 ms | 1480 ms |

## Correctness

- **ABI.** solc 0.8.39 is the oracle, for all 2,763 contracts it accepts in 24 npm packages. 2,756 are identical, including names, internal types and `humanReadableAbi`. No entry is missing. The other 7 list 8 errors that solc does not.
- **Before tuning.** 18 of the packages were first run after solmap had been written against the other 6. That run matched 1,776 of 1,789 contracts, missed nothing, and listed 14 library functions and 8 errors too many. The library rule was then fixed, so those packages no longer count as unseen.
- **Types.** For the demo contract, names, ABI types, arguments and returned actions agree with what `@tevm/runtime` generates today. Event argument types are not compared, only event names.
- **Damaged input.** 60,000 randomly damaged contracts across four seeds each got an answer with all positions in range.

Negative controls, each of which must fail and does: six wrong uses are rejected by both mappers; without a mapper the import has no types; 189 contracts with one corrupted solc entry are all noticed; changing or removing one function in today's types breaks exactly the matching comparisons; a build from before the library fix fails the fixture; and one flipped byte breaks the macOS signature check.

Bugs that testing found in this experiment, all fixed and covered: types were lost when existing code was edited rather than added to; files importing a name from each other exhausted the stack; and the first fix of the library rule dropped events.

## What macOS changes

- The arm64 executable was linked on Linux and only inspected. It is a Mach-O executable for macOS 13 or later, needs only `libSystem`, and has an ad-hoc signature whose 150 page hashes are correct. **It has never been run.**
- macOS on Apple Silicon refuses to run unsigned code, so stripping or patching the binary after linking would break it. A separate executable is not subject to the editor's library validation, which can apply to a loaded `.node` file.
- WebAssembly has none of these concerns, which is one more reason to prefer it.

## Decision and threshold

These were written down before the final timing runs, after small trial runs (n = 4), and not changed since. They are to be judged on an Apple Silicon Mac. The last column shows Linux, which only says whether it is worth going on.

| | Condition | Linux |
| --- | --- | --- |
| SWITCH needs all of | 1. No missing ABI entry in any tested package, and extra errors or events in at most 1% of contracts | 0 missing, 0.25% |
| | 2. Edit to types: p95 at most 100 ms, and a median at least 3 times lower than the solc mapper's | 42 ms, 6.9 times |
| | 3. No sampled state without types, and never more than the solc mapper | first run 1 of 118, **failed**; after the fix 0 of 152 |
| | 4. 20 contracts without a cache no slower than the solc mapper with a warm one | 256 ms against 725 ms |
| STAY if | 1 fails, the signed binary does not start, or the solc mapper's median edit takes 50 ms or less | 214 ms |
| No platform package if | WebAssembly is within 10 ms per edit and within 50 ms for `tsc` on one contract | **met**: 1 ms and 42 ms (37 ms in the first run) |

The first run also covered only three of the seven edits. The four harder ones were added after it, because the first three only added code.

If a Mac confirms the last row, ship one WebAssembly package for every platform. Native then only saves memory.

## Limits

- solmap is not a compiler. It gives types for Solidity that parses and does not compile; a test pins this.
- While a file is unfinished, members of its last finished version stay, so a function deleted during a broken edit remains until the file is complete.
- A change in one Solidity file reaches the files that import it on save. Changes within a file arrive per keystroke.
- It follows calls by name and argument count, so it can list an error or event that solc leaves out.
- solc 0.8.39 rejected 836 files of the 24 packages. solmap is unverified there.
- abitype `Register` overrides are ignored, and emitting `.sol` modules without `noEmit` is untested.
- Native solc was not evaluated, because the proxy refused `binaries.soliditylang.org`. It would shorten the solc mapper's compile time and is the strongest untested alternative. VibeLang/AOT was not evaluated either.

## Run it

Tested with Rust 1.100.1 (the repository pins 1.98.0), Node 22.24.0 for the tests and Node 26.15.1 for the timings. Needs a `node_modules` with `ts7@npm:typescript@7.1.2`, `typescript@6.0.3`, `solc@0.8.39`, `@tevm/contract@1.0.1`, `abitype@1.3.0`, `@openzeppelin/contracts@5.6.1`, `esbuild`, and the dependencies of this repository's packages.

```sh
cd experiments/PORT-4368
cargo test --release && cargo build --release
node bench/build-baseline.mjs --modules <node_modules>
MODULES=<node_modules> node --test test/typescript.test.mjs
node test/differential.mjs --modules <node_modules> test/fixtures @openzeppelin/contracts
node test/differential.mjs --control --modules <node_modules> @openzeppelin/contracts
node test/damage.mjs --modules <node_modules> --cases 15000 --seed 1
node bench/today.mjs --modules <node_modules> --rounds 20
node bench/build.mjs --modules <node_modules> --rounds 7
node bench/editor.mjs --modules <node_modules> --rounds 60
node bench/keystrokes.mjs --modules <node_modules> --step 5
```

The WebAssembly rows appear once `sh bench/cross.sh wasm32-wasip1 <unpacked rust-std>` has run.

On an Apple Silicon Mac, one command runs these steps and refuses any other machine. It has not been run:

```sh
sh bench/apple-silicon.sh <node_modules>
```

To use solmap in a project, add `"contentMappers": [{ "package": "tevm-solmap" }]` to `tsconfig.json` and run `tsc --runExternalCode`. Editors set `runExternalCode` in the language server's initialization options.
