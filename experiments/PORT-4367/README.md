# PORT-4367: import graphs from directory listings on 64-bit Windows

An experiment for `@tevm/resolutions-rs-win32-x64-msvc`. Nothing here is used by a published package.
[REPORT.md](./REPORT.md) has the question, the measurements and the decision.

On Windows, opening a file is the expensive step: security software inspects every open. Listing a directory is one open,
and it returns the exact name, size and times of every file in it. This resolver answers its questions from listings:

- A warm run opens no unchanged source file.
- A file has one id, however an import spells or reaches it.
- An import that works only on a case-insensitive disk gets a warning with the portable spelling.

```js
const { Project } = require('./solgraph.node')

const project = new Project('C:\\work\\app', {
	remappings: [['solmate/', 'lib/solmate/src']],
	cacheFile: 'C:\\work\\app\\.tevm\\graph',
})
const { modules, errors, warnings } = project.graph('src/Token.sol')
project.save()
```

`modules` has the shape `@tevm/resolutions` returns, so it goes to solc unchanged.

## Contents

| Path | What it is |
| --- | --- |
| `core/` | The resolver. `vfs.rs` defines the file-system questions, `graph.rs` answers imports, `store.rs` keeps file contents between runs |
| `node/` | The resolver as a Node addon |
| `compare/` | One binary that runs today's crate, the best version of its design, and this resolver on the same project |
| `js/` | Scripts that create the measured project and measure it |

## Run the tests

The dependency versions come from the lockfile of `packages/resolutions-rs`. Copy it first, then run everything from this
directory:

```sh
cp ../../packages/resolutions-rs/Cargo.lock Cargo.lock
cargo test                          # the resolver, on a simulated Windows disk and on the host's file system
cargo test --release -p compare     # the import scanner against the solar parser
cargo build --release -p compare -p solgraph_node
node js/mutants.mjs <empty directory>   # breaks the resolver in 13 places; the tests must notice each one
```

To try the addon, copy the built library to `solgraph.node` and run `node js/demo.mjs ./solgraph.node`. The library is
`solgraph_node.dll` on Windows and `libsolgraph_node.so` on Linux, below `target/release`.

## Measure on Windows

No Windows machine was available for this experiment, so these are the runs that decide it. Use a 64-bit Windows 11
machine with the MSVC Rust toolchain, Node 22 and security software in its default state.

```powershell
# In an empty directory outside the repository
npm install --ignore-scripts @openzeppelin/contracts@5.6.1 @chainlink/contracts@2.0.0 solc@0.8.39
$x = "<repository>\experiments\PORT-4367"
$compare = "$x\target\release\compare.exe"
node $x\js\fixture.mjs app node_modules
node $x\js\bench.mjs $compare app --runs 30
node $x\js\staleness.mjs $compare .
node $x\js\cases.mjs $compare .
```

- `bench.mjs` times every design. Add `--packages <repository>\packages` after `pnpm install` to include the TypeScript
  packages that the bundler plugins use today.
- `staleness.mjs` changes files in eight ways and checks which changes a warm run sees. It exits with 1 if the resolver
  misses a change it promises to see. Run it on each kind of volume you use.
- `cases.mjs` runs small projects with awkward paths and prints what each design returns.

To count opens without trusting the program's own counters, run it under Wine with `WINEDEBUG=-all,trace+file` and pass
the trace to `js/opens.mjs`.
