# PORT-4358: Solidity import resolution on Intel Macs without a native binary

**Decision: EXPERIMENT.** Nothing in this directory is wired into a package. No result here comes from
a Mac: everything was measured on Linux x64, and the last step is a command for someone who has one.

`@tevm/resolutions-rs-darwin-x64` carries the native addon that `@tevm/resolutions-rs` loads on Intel
Macs and in x64 Node under Rosetta 2. This experiment asks whether an Intel Mac user is better served by
a fixed native package or by no native package at all.

## The problem

- Both published versions of the package, 0.1.0 and 1.0.0-rc.151, contain `package.json`, `README.md`
  and `LICENSE`, and no `.node` file. No published version of `@tevm/resolutions-rs` can load on an
  Intel Mac: 0.1.0 gets the empty package, 1.0.0-next.148 asks for one that was never published, and
  1.0.0-rc.151 asks for none.
- The package layout ties an install to one architecture. A correct binary still fails when arm64 Node
  runs the install and x64 Node runs the code, which is what happens with a mixed Rosetta setup.
- The README of `@tevm/resolutions-rs` imports `resolveImports` and `processModule` and passes
  remappings as an object. The addon exports neither name and rejects an object.

Nothing else in this repository depends on `@tevm/resolutions-rs`. `@tevm/compiler` uses the TypeScript
`@tevm/resolutions`, which already works on Intel Macs.

## Three designs

`tools/install-matrix.mjs` runs a real `npm install` for every cell, then loads the package with Node
reporting itself as a Mac. "Loads" means that a Mach-O file with the right architecture is in the right
place. It does not mean that macOS ran it. In the unpublished columns the x64 binary is the original crate,
cross-built on Linux: 2.5 MB, for macOS 10.12 and later, linked only to `libSystem`. The arm64 binary is a
small stand-in.

| Situation | Published today | Next release, as `main` prepares it | Next release with a universal binary | This prototype |
| --- | --- | --- | --- | --- |
| Intel Mac | fails | loads | loads | runs |
| Installed by arm64 Node, run by x64 Node (Rosetta 2) | fails | fails | loads | runs |
| Installed on Intel, run on Apple Silicon | fails | fails | loads | runs |
| Installed in a Linux container, run on an Intel Mac | fails | fails | fails | runs |
| `npm install --omit=optional` | fails | fails | fails | runs |

The universal binary is the best improvement on the current stack. The loader already looks for a
`darwin-universal` package first.

The prototype is 23 KB of JavaScript with no dependencies. It needs no full Solidity parser because
`import` is a reserved word that is only valid at the top level of a file: it lexes up to the last
`import` and stops.

## Correctness

The tests use the original addon, built for Linux from the same source, as the oracle.

- 3,000 generated projects with 28,546 modules, and the 227 modules of OpenZeppelin 5.6.1, give the
  same graph.
- On some of those projects the original returns different graphs from run to run: 68 in one test run, 76
  in another. The prototype matched one of its results each time. Its own result does not vary.
- 24 malformed import statements are rejected by both.
- Ten deliberate defects in the prototype are all noticed by the same comparison.

Known differences:

- A syntax error outside an import statement is left for the compiler to report. The original rejects
  the file, with a message that has no position.
- A reserved word is accepted as an import alias.
- `import "events"` is unresolved. The original returns the name of the Node.js builtin.
- Module keys are in breadth-first order. The original's order changes between runs.
- Only POSIX paths are supported.

## Speed

Linux x64, Node 22.24.0, medians of 30 interleaved rounds, from two separate runs. The native column is
the original crate built for Linux, not the Intel Mac binary.

| Whole graph, ms | Native addon | TypeScript, async | TypeScript, sync | Prototype |
| --- | --- | --- | --- | --- |
| ERC-20 token on OpenZeppelin (22 modules) | 3.2 / 2.3 | 10.4 / 10.5 | 6.2 / 5.9 | 0.5 / 0.5 |
| All of OpenZeppelin (227) | 21.4 / 16.8 | 191 / 217 | 61.1 / 58.7 | 6.9 / 6.8 |
| All of OpenZeppelin Upgradeable (183) | 14.9 / 15.9 | 279 / 288 | 64.5 / 64.5 | 7.2 / 7.5 |
| All of OpenZeppelin, remapped (227) | 18.4 / 17.9 | 147 / 146 | 51.7 / 51.9 | 6.6 / 6.7 |
| Chain of 500 files | 36.2 / 46.0 | 46.8 / 68.8 | 6.0 / 6.2 | 2.9 / 2.9 |
| One 1 MB file, the prototype's worst case | 14.5 / 13.9 | 47.8 / 49.4 | 48.3 / 48.8 | 4.0 / 3.9 |

Where the prototype does not win:

- A fresh process that resolves the ERC-20 graph takes 27.0 / 28.9 ms, against 26.2 / 27.7 ms with the
  addon.
- With the files dropped from the page cache, the full OpenZeppelin graph takes about as long as with
  the addon: 22.2 / 20.9 ms against 22.4 / 23.7 ms.
- It holds the event loop for up to 4.7 ms on that graph, the addon for 1.4 ms.

Speed is not the reason to switch. A user will not notice 7 ms instead of 21 ms.

## The threshold

Switch only if all of these hold on an Intel Mac, and again with x64 Node under Rosetta 2:

1. The prototype loads and builds the graph in all five situations in the first table.
2. It returns the same graphs as the darwin-x64 addon.
3. Its median is not above the addon's on any workload.
4. A fresh process finishes at most 5 ms later than with the addon. This limit was 0 until the Linux
   runs above missed it by about 1 ms.

If one fails, keep the native package and ship it as a universal binary. `tools/mac-check.mjs` decides
2 to 4. Independently of the outcome, `tools/macho.mjs` can stop another empty or mislabelled release:

```sh
node tools/macho.mjs path/to/tevm_resolutions_rs.darwin-x64.node x64
```

## On a Mac

Use x64 Node. On Apple Silicon that starts Rosetta 2, and the first line of the output says so. From the
root of this repository:

```sh
(cd packages/resolutions-rs && cargo build --release --locked --target x86_64-apple-darwin)
addon="$(mktemp -d)/addon.node"
cp "$(find . -path '*x86_64-apple-darwin/release/libtevm_resolutions_rs.dylib' | head -1)" "$addon"

sources="$(mktemp -d)"
npm install --prefix "$sources" --ignore-scripts @openzeppelin/contracts@5.6.1 @openzeppelin/contracts-upgradeable@5.6.1

cd experiments/PORT-4358
npm run check:mac -- --native "$addon" --sources "$sources/node_modules"
```

It exits with 0 if the timing and parity criteria pass, 1 if one fails, and 2 if the machine cannot
decide. For criterion 1, install this directory with one Node architecture and run it with the other:

```sh
node -e "require('@tevm-experiments/port-4358').moduleFactoryJs('/tmp/A.sol', 'contract A {}').then(console.log)"
```

## Elsewhere

```sh
npm test                                              # without the addon, the comparison is skipped
PORT_4358_NATIVE=<addon.node> PORT_4358_SOURCES=<node_modules>/@openzeppelin/contracts npm test
node bench/graph.mjs --native <addon.node> --sources <node_modules> --rounds 30
node tools/install-matrix.mjs --release <packages/resolutions-rs after napi pre-publish>
```

## Rejected

- **Keeping the graph between calls.** A re-check of 227 unchanged modules took about 5 ms instead of
  9 ms, and a filesystem with one-second timestamps could return stale code.
- **WebAssembly, or a faster lexer.** Lexing takes 1.2 ms of the 6.8 ms for the full OpenZeppelin graph.
  The rest is mostly file access, which neither would change.
