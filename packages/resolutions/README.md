# @tevm/resolutions

Build the import graph for a Solidity entry point before compilation. The
package exports `moduleFactory`, which returns an Effect that produces a
`Map` keyed by absolute file path.

## Trace a chain of imports

After [building the workspace](https://github.com/evmts/tevm-bundler/blob/main/README.md#development), run this ES module
in `packages/resolutions`. The [entry contract](https://github.com/evmts/tevm-bundler/blob/main/packages/resolutions/src/fixtures/multilevel/Contract.sol)
has one direct dependency and two more levels of imports.

```js
import { existsSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { moduleFactory } from '@tevm/resolutions'
import { runPromise } from 'effect/Effect'

const entry = resolve('src/fixtures/multilevel/Contract.sol')
const files = { readFile, readFileSync, existsSync, exists: async path => existsSync(path) }
const source = await readFile(entry, 'utf8')
const graph = await runPromise(moduleFactory(entry, source, {}, [], files, false))
console.log(graph.size, graph.get(entry).importedIds.length) // 4 1
```

The third and fourth arguments are remappings and library directories from
[@tevm/config](https://github.com/evmts/tevm-bundler/blob/main/packages/config/README.md). The last flag selects synchronous reads
when `true`. Use `rawCode` for the original text, `code` for the rewritten
import paths and `importedIds` for direct dependencies. A cycle terminates
after each path has one entry. Each run uses the supplied entry text, even
when a cycle points back to an unsaved file, and reads every other source
once. Imports back to the entry point use the original key supplied to
`moduleFactory`, even if it contains redundant path segments.
Use `./` or `../` for relative imports. Names such as `.deps/Token.sol` resolve
through the configured libraries.

The file access object (`files` above) reads dependency sources but does not
locate them. Relative and remapped imports become absolute paths without a disk
lookup, so a custom reader can serve them from memory. Package, library and
absolute imports use Node resolution on the real file system, so those files
must exist on disk even when a custom reader supplies their contents.

For just the direct imports, import `resolveImports` from `@tevm/resolutions`
and run `await runPromise(resolveImports(entry, source, {}, [], false))`.
The result lists each original specifier and its absolute target in declaration
order, including duplicates. This also lets a cache recheck package locations
without reading the dependency sources again.

If resolution fails, check the longest matching remapping prefix and verify
that the import stays inside its target directory. Every source, including
dependencies, needs a recognized Solidity pragma such as `pragma solidity ^0.8.20;`.
Pragmas in comments and strings are ignored. The compiler checks whether its
version satisfies the constraints.

[MIT license](./LICENSE)
