[**@tevm/resolutions**](../../README.md)

***

[@tevm/resolutions](../../modules.md) / [moduleFactory](../README.md) / moduleFactory

# Function: moduleFactory()

> **moduleFactory**(`absolutePath`, `rawCode`, `remappings`, `libs`, `fao`, `sync`): `Effect`\<`Map`\<`string`, [`ModuleInfo`](../../types/interfaces/ModuleInfo.md)\>, [`ModuleFactoryError`](../type-aliases/ModuleFactoryError.md), `never`\>

Defined in: [moduleFactory.js:43](https://github.com/evmts/tevm-bundler/blob/main/packages/resolutions/src/moduleFactory.js#L43)

Creates a module from the given module information.
This includes resolving all imports and creating a dependency graph.

The graph uses the supplied entry path as its key, including for imports
back to the entry. Rewriting imports changes source offsets, so use rawCode
for the original text and code for compilation.

## Parameters

| Parameter | Type | Description |
| ------ | ------ | ------ |
| `absolutePath` | `string` | - |
| `rawCode` | `string` | - |
| `remappings` | `Record`\<`string`, `string`\> | - |
| `libs` | readonly `string`[] | - |
| `fao` | [`FileAccessObject`](../../types/type-aliases/FileAccessObject.md) | - |
| `sync` | `boolean` | Whether to run this synchronously or not |

## Returns

`Effect`\<`Map`\<`string`, [`ModuleInfo`](../../types/interfaces/ModuleInfo.md)\>, [`ModuleFactoryError`](../type-aliases/ModuleFactoryError.md), `never`\>

## Example

```ts
import { existsSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { runPromise } from 'effect/Effect'
import { moduleFactory } from '@tevm/resolutions'

const entry = resolve('Contract.sol')
const source = await readFile(entry, 'utf8')
const files = { readFile, readFileSync, existsSync, exists: async (file: string) => existsSync(file) }
const modules = await runPromise(moduleFactory(entry, source, {}, [], files, false))
console.log(modules.get(entry)?.importedIds)
```
