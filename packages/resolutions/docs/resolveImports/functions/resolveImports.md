[**@tevm/resolutions**](../../README.md)

***

[@tevm/resolutions](../../modules.md) / [resolveImports](../README.md) / resolveImports

# Function: resolveImports()

> **resolveImports**(`absolutePath`, `code`, `remappings`, `libs`, `sync`): `Effect`\<readonly [`ResolvedImport`](../../types/type-aliases/ResolvedImport.md)[], [`ResolveImportsError`](../type-aliases/ResolveImportsError.md), `never`\>

Defined in: [resolveImports.js:46](https://github.com/evmts/tevm-bundler/blob/main/packages/resolutions/src/resolveImports.js#L46)

Returns a the import resolutions for the given code

## Parameters

| Parameter | Type | Description |
| ------ | ------ | ------ |
| `absolutePath` | `string` | - |
| `code` | `string` | - |
| `remappings` | `Record`\<`string`, `string`\> | - |
| `libs` | readonly `string`[] | - |
| `sync` | `boolean` | - |

## Returns

`Effect`\<readonly [`ResolvedImport`](../../types/type-aliases/ResolvedImport.md)[], [`ResolveImportsError`](../type-aliases/ResolveImportsError.md), `never`\>

## Example

```ts
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { runPromise } from 'effect/Effect'
import { resolveImports } from './resolveImports.js'

const entry = resolve('Contract.sol')
const code = await readFile(entry, 'utf8')
const imports = await runPromise(resolveImports(entry, code, {}, [], false))
console.log(imports)
```
