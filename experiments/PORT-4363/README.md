# solgraph: a content-addressed Solidity import graph for Linux x86_64 (glibc)

An experiment for `packages/resolutions-rs/npm/linux-x64-gnu`. It answers one question for a whole project:
**which contracts have to be compiled again, and which imports are broken?** `REPORT.md` has the measurements
and the decision. Nothing in production imports this directory.

```js
import { openGraph } from './src/index.mjs'

const graph = openGraph({ root: process.cwd(), entries: ['contracts'], remappings: { '@kit/': '/abs/lib/kit/src/' } })
const { snapshot, affected, engine } = graph.update()

affected // entries whose closure changed since the previous update()
snapshot.digest(entry) // identifies everything the compiler would read, or undefined if an import is broken
snapshot.closure(entry) // the files behind that digest
snapshot.problems // every broken import, as file:line:column with the reason
```

| Part | What it is |
|---|---|
| `native/solgraph.c` | The engine: scanner, resolver, and digests. It links to no library, so it has no glibc requirement of its own. SHA-256 comes from the OpenSSL inside Node. |
| `src/reference.mjs` | The same engine in JavaScript, written separately. It is the test oracle and the fallback where the addon does not load (for example Bun). |
| `src/digestCache.mjs` | A `Cache` for `@tevm/base-bundler`, keyed by digest instead of modification time. |
| `stack-best/` | The comparison: the best result I could get from the existing Rust crate, which it uses unchanged. |

## Run it

Needs Node 22 or later and a C compiler on Linux x86_64.

```sh
node native/build.mjs                    # writes native/solgraph.linux-x64.node (not committed)
node demo.mjs                            # a small project with a cycle and three broken imports
node demo.mjs <project> contracts        # your own project
node --test test/graph.test.mjs test/fuzz.test.mjs
node --test test/mutants.test.mjs        # seeds 14 faults into the engine, all must be caught (minutes)
```

The next commands compare with production. They need this workspace built, or `TEVM_PACKAGES` set to a copy of
`packages/`, and `SOLGRAPH_CORPUS` set to a directory with real packages:

```sh
npm install --ignore-scripts --prefix <corpus> @openzeppelin/contracts@5.6.1 @openzeppelin/contracts-upgradeable@5.6.1 \
  @uniswap/v4-core@1.0.2 @uniswap/v4-periphery@1.0.3 solady@0.1.27 @chainlink/contracts@2.0.0
(cd stack-best && cargo build --release) # STACK_BEST=<path of the library, renamed to .node>

node --test test/parity.test.mjs test/cache.test.mjs
node bench/graph.mjs 9                   # time to know the graph, five designs
node bench/ci.mjs 24 7                   # a CI job with the real bundler and solc, four caches
node bench/compat.mjs <node,...> <glibc dir,...> <addon>...
```

| Variable | Meaning |
|---|---|
| `TEVM_PACKAGES`, `SOLGRAPH_CORPUS` | see above |
| `RESOLUTIONS_RS` | directory with the production crate's `index.js` and its `.node` file |
| `SOLGRAPH_ADDON` | another build of the engine, for example with sanitizers |
| `SOLGRAPH_TMP` | where tests write. They never delete anything there. Allow about 200 MB for the first run |
| `FUZZ_RUNS`, `FUZZ_STEPS`, `FUZZ_SEED` | size and seed of the differential fuzzer |

## Behaviour to know about

- **A digest covers resolution, not only contents.** If a new file shadows a package, the digest changes although
  no source did. The digest does not depend on where the project lives or on file times.
- **No digest without a complete closure.** An entry with a broken import is never cached. The first `update()` lists
  such entries as affected, and so does every later one until they are fixed.
- **When a file is trusted.** An unchanged device, inode, size, mtime, and ctime means the file is not read again. A file
  that changed within the last 50 ms (2 s where timestamps have whole seconds) is always read again.
- **Two resolvers exist today, and they differ.** `semantics: 'resolutions'` (default) follows the TypeScript package that
  the bundler uses. `semantics: 'resolutions-rs'` follows the Rust crate. They disagree on symbolic links (pnpm), on
  remapping targets without a final slash, and on remappings that start with `./`.
- **`refresh()` is synchronous.** It blocks the event loop for the times given in `REPORT.md`.
- **The digest cache is per directory.** solc writes absolute paths into its output, so the entry path is part of the key.
