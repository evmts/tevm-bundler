# PORT-4357: Solidity import graphs on Apple Silicon without a native addon

`@tevm/resolutions-rs-darwin-arm64` exists to carry one file, the Mac build of the
Rust import resolver. This experiment replaces the need for it: one 8 KB package
with the same two functions, `moduleFactoryJs` and `resolveImportsJs`, that runs
wherever Node or Bun runs.

**Decision: EXPERIMENT.** The Linux results favour a switch. No part of this has run
on a Mac yet, and the addon rejects files with syntax errors while this engine
does not. Production code is unchanged.

## What a Mac user gets

| | Published addon (all 3 versions) | `main` once released | This experiment |
| --- | --- | --- | --- |
| Loads after `npm install` on a Mac | no, the binary is missing | expected, not run | yes |
| Optional packages omitted | no | no | yes |
| x64 Node under Rosetta, same `node_modules` | no | no | yes |
| Same `node_modules` mounted in Linux x64 | no | no | yes |
| Lockfile from a Mac, `npm ci` on Linux x64 | no | yes | yes |
| Download on a Mac | 4 KB, unusable | 961 KB | 8 KB |
| `./token.sol` when the file is `Token.sol` | not reached | two modules, solc fails | one module, and a report |

The `main` column was built from the sources at `d967a8f` and installed from a
loopback registry. The Mac rows run on Linux with `process.platform` changed, so
they test which file the loader asks for, not Mac code.

The last row matters because a default Mac volume ignores case and Linux does not.
The addon returns the file twice and solc stops with `Identifier already declared`.
Here the graph is right and `graph.aliases` names the import that Linux CI rejects.
On Linux the error says which file is on disk.

## Speed

Median milliseconds, 31 rounds, Node 22.24.0, Linux x64, 4 cores at 2.3 GHz, shared
with other jobs. All engines returned equal graphs. `Reference` is `@tevm/resolutions`.

| Workload | | Portable | Addon | Reference |
| --- | --- | --- | --- | --- |
| OpenZeppelin 5.6.1, 227 files, 1.4 MB | graph | 6.3 | 20.9 | 64.5 |
| | new process | 23.1 | 26.9 | 239.3 |
| One ERC20, 6 files | graph | 0.14 | 0.77 | 0.65 |
| | new process | **4.3** | **3.3** | 149.4 |
| Generated, 2000 small files | graph | 17.8 | 108.2 | 38.8 |
| | new process | 48.0 | 117.9 | 258.9 |
| Adverse, 200 files of 60 KB, read to the end | graph | 29.4 | 50.0 | 319.7 |
| | new process | 58.3 | 97.5 | 536.0 |

After one edit the addon and the reference repeat the whole graph. For the 227 files,
`refresh()` checks the disk in 2.3 ms and `update()` applies unsaved text in 0.02 ms.

A tiny graph in a new process is 1 ms slower than the addon. Finding imports takes
1.3 of the 6.3 ms on OpenZeppelin, so WebAssembly, SIMD or a GPU could save at most
that much and was not pursued.

## Use

```js
const { ImportGraph } = require('./src/index.cjs')

const graph = new ImportGraph({ remappings: [['@oz/', '/app/lib/oz']], libs: ['/app/lib'] })
graph.build('/app/src/Main.sol')
graph.modules // Map of id to { id, code, rawCode, importedIds }
graph.aliases // [{ importer, specifier, resolved, actual }]
graph.update('/app/src/Main.sol', unsavedText) // { changed, removed }
graph.refresh() // after files changed on disk
```

## Run it

```bash
npm test                                   # needs no install
npm run test:mutations                     # breaks 17 lines, each must be noticed
NATIVE_ADDON=<dir> SOLC=<dir> npm test     # also compares with the addon and compiles with solc
npm run bench -- --corpus <dir> --native <dir> --reference <packages/resolutions>
npm run bench:install -- --packages <packages/resolutions-rs> --darwin-arm64 <file> --linux-x64 <file>
node tools/macho.mjs <file.node>           # would this addon load on Apple Silicon?
```

`NATIVE_ADDON` and `--native` name a directory with `packages/resolutions-rs/index.js` and
the `.node` file for the machine. `SOLC` names an installed `solc` package. `--corpus` names
a directory where `@openzeppelin/contracts` is installed. Tests leave their projects in
the temporary directory.

### On an Apple Silicon Mac

```bash
pnpm install && pnpm --dir packages/resolutions-rs exec napi build --platform --release --no-js
cd experiments/PORT-4357 && npm run verify:mac -- --native ../../packages/resolutions-rs
```

## When to switch

Switch if that command reports, on a Mac with Apple Silicon and a default APFS volume:

- every test passes and none is skipped, and
- the graph is no slower than the addon on all four workloads, and
- a new process loses at most 5 ms to the addon, and
- one edit takes under 1 ms.

One failure means staying with the addon. The 5 ms limit was chosen after the 1 ms loss
was seen on Linux. Maintainers must also accept the first difference below.

## Differences from the addon

- The addon parses whole files and rejects a file with an error anywhere in it. This
  engine reads only imports, so it also works on a file that is being edited. solc
  still reports the error.
- An import path may contain characters outside ASCII without an escape.
- A remapping may name a single file, and a relative target gives absolute ids, as in
  `@tevm/resolutions`.
- `import "package"` does not look up `main` in `package.json`.
- Error messages are worded differently.
- The work runs on the calling thread.
