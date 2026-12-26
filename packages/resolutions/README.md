# @tevm/resolutions

Build the import graph for a Solidity entry point before compilation. The
package exports `moduleFactory`, which returns an Effect that produces a
`Map` keyed by absolute file path.

## Trace a chain of imports

After [building the workspace](../../README.md#development), run this ES module
in `packages/resolutions`. The [entry contract](./src/fixtures/multilevel/Contract.sol)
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
[@tevm/config](../config/README.md). The last flag selects synchronous reads
when `true`. Use `rawCode` for the original text, `code` for the rewritten
import paths and `importedIds` for direct dependencies. A cycle terminates
after each path has one entry.

If resolution fails, check the longest matching remapping prefix and verify
that the import stays inside its target directory. Every source, including
dependencies, needs a recognized Solidity pragma such as `pragma solidity ^0.8.20;`.

[MIT license](./LICENSE)
