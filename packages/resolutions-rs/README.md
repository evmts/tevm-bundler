# @tevm/resolutions-rs

Resolve the imports in one Solidity source or load its entire dependency graph
from Node.js. The Rust addon exposes two asynchronous functions through
[the CommonJS loader](index.js). The [JavaScript resolver](../resolutions/README.md)
has a separate API.

## Try a local import

Install the [workspace dependencies](../../README.md#development) and the
[Rust toolchain](../../rust-toolchain.toml). From `packages/resolutions-rs`, run

```sh
pnpm run build:napi
pnpm run example
node --test test/usage.test.js
```

[The example](examples/usage.js) creates a temporary contract importing
`./Base.sol`. Look for that path in the direct imports and a module count of
two (the entry file and its dependency). The directory is removed on exit.

Run `node test/index.js` to check a remapped import and a shared dependency.
It verifies the same three modules on five runs and reports the average time.

## Load a project

Pass an absolute path for the entry file and its source text. The entry
source can include unsaved edits. Imported files must exist on disk.

```js
const { readFile } = require('node:fs/promises')
const { join } = require('node:path')
const { moduleFactoryJs, resolveImportsJs } = require('./index.js')

async function inspect(file, libraryRoot) {
	const code = await readFile(file, 'utf8')
	const remappings = [['@lib/', join(libraryRoot, 'contracts') + '/']]
	const direct = await resolveImportsJs(file, code, remappings, [libraryRoot])
	const graph = await moduleFactoryJs(file, code, remappings, [libraryRoot])
	return { direct, dependencies: graph[file].importedIds }
}
```

`resolveImportsJs` returns each import's original, absolute and rewritten
paths. `moduleFactoryJs` returns a record keyed by file path. Each module
contains `id`, `code`, `rawCode` and `importedIds`. See [the declarations](index.d.ts).

If the loader cannot find a native binding, build it for the Node.js process's
OS and architecture. A plain Cargo build produces a shared library. The
`build:napi` script creates the platform-specific `.node` file the loader needs.

[MIT license](../../LICENSE)
