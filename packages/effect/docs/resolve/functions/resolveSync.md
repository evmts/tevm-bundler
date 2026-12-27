[**@tevm/effect**](../../README.md)

***

[@tevm/effect](../../modules.md) / [resolve](../README.md) / resolveSync

# Function: resolveSync()

> **resolveSync**(`importPath`, `options`): `Effect`\<`string`, [`CouldNotResolveImportError`](../classes/CouldNotResolveImportError.md), `never`\>

Defined in: [resolve.js:44](https://github.com/evmts/tevm-bundler/blob/main/packages/effect/src/resolve.js#L44)

Resolves a module synchronously, relative to the current working directory by default.

## Parameters

| Parameter | Type |
| ------ | ------ |
| `importPath` | `string` |
| `options` | `SyncOpts` & `AsyncOpts` |

## Returns

`Effect`\<`string`, [`CouldNotResolveImportError`](../classes/CouldNotResolveImportError.md), `never`\>

## Example

```ts
import { runSync } from 'effect/Effect'
import { resolveSync } from '@tevm/effect'

console.log(runSync(resolveSync('node:path', {}))) // node:path
```
