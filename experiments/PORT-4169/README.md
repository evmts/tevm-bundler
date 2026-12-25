# PORT-4169: whole-program Solidity for esbuild

An experimental plugin that runs side by side with `@tevm/esbuild-plugin`. It emits the same module code and
changes nothing under `packages/`.

- **One build, few programs.** All `.sol` imports of a build are compiled together. Files that need only an ABI and
  `.s.sol` files that need bytecode go in separate solc programs, because one bytecode request makes solc generate
  code for every requested file.
- **The compiler is off the main thread and loaded only when a source changed.** A warm start reads a content-hash
  manifest in `.tevm/live`.
- **Errors belong to esbuild.** They carry the `.sol` file, line and column, and every file that was read stays
  watched, so watch mode recovers after a failure.

## Try it in a local esbuild configuration

From the repository root, replace the maintained plugin entry for this build only.

```js
import { liveSolidity } from './experiments/PORT-4169/src/index.mjs'

const plugins = [liveSolidity({ workers: 1 })]
```

Keep the cache local to a trusted workspace. Set `cacheDir: false` to disable it.
Start with one worker. Three improved cold starts on the 41-import fixture but used 810 MB of RSS.
Restore the maintained plugin entry to roll back. No shared cache migration is needed.
See [the benchmark and test evidence](EVIDENCE.md) for full ranges and tradeoffs.

## Run

From the repository root, build the maintained plugin first. It is the oracle for the tests and the benchmark.

```bash
pnpm install --frozen-lockfile --ignore-scripts --filter . --filter '@tevm/esbuild-plugin...'
pnpm -r --filter '@tevm/esbuild-plugin...' run build:dist
pnpm exec biome check experiments/PORT-4169
cd experiments/PORT-4169
node --test test/plugin.test.mjs
node demo/watch.mjs              # then: node demo/watch.mjs maintained
RUNS=3 EDITS=3 SIZES=0,8,40 node bench/bench.mjs
```

Tests and benchmarks leave their projects in the system temporary directory.

## Not supported yet

- The `solc` option. Only the bundled version works.
- Warm starts for `foundryProject`, because `forge config` has inputs that cannot be hashed.
- Reuse of the cache by the TypeScript plugin and the language server. They keep using `.tevm`.
- Detecting a new file that would take precedence over an already resolved import. The maintained cache has the same gap.
