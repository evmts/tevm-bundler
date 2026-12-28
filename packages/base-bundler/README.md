# @tevm/base-bundler

Use `bundler` to implement a build-tool adapter or editor integration. It
resolves Solidity imports, compiles the source graph, caches artifacts and
generates a module for the requested format. Applications can start with a
[build-tool plugin](../../README.md#install).

## Resolve a contract to JavaScript

After [building the workspace](../../README.md#development), run this ES module
in `packages/base-bundler`. It compiles the
[SimpleStorage fixture](../resolutions/src/fixtures/noimports/Contract.sol)
and checks the generated export without executing the generated code.

```js
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { bundler } from '@tevm/base-bundler'
import { createCache } from '@tevm/bundler-cache'
import { defaultConfig } from '@tevm/config'
import solc from 'solc'

const root = resolve('../resolutions/src/fixtures/noimports')
const files = { ...fs, ...fs.promises, exists: async path => fs.existsSync(path) }
const cacheDir = fs.mkdtempSync(join(tmpdir(), 'tevm-example-'))
try {
	const cache = createCache(cacheDir, files, root)
	const config = { ...defaultConfig, cacheDir }
	const adapter = bundler(config, console, files, solc, cache, '@tevm/contract')
	const { code } = adapter.resolveEsmModuleSync('./Contract.sol', root, false, false)
	console.log(code.includes('export const SimpleStorage =')) // true
} finally {
	fs.rmSync(cacheDir, { recursive: true })
}
```

## Integrate with a loader

Use `resolveEsmModule`, `resolveCjsModule`, `resolveTsModule` or `resolveDts`.
Each takes a module path, base directory, `includeAst` and `includeBytecode`.
Append `Sync` to run synchronously. Asynchronous resolution can finish before
the [cache](../bundler-cache/README.md) finishes writing. Both modes log
cache write failures and return the generated module. Compilation and code
generation errors still fail resolution.

Before reusing cached artifacts, the bundler checks whether each source's
imports still resolve to the same files. Installing a nearer package or adding
a file to an earlier `libs` directory triggers recompilation even if the old
files are unchanged. Existing cache entries need no manual migration.

Use `getContractPath(projectRoot)` to choose the generated import. Relative
paths resolve from the current working directory.
It checks `tevm/contract` before `@tevm/contract`. If neither resolves, it
warns and returns `tevm/contract`. Ensure the consuming project can load
the selected package before executing generated JavaScript.

[MIT license](./LICENSE)
