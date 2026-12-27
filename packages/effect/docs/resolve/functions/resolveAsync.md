[**@tevm/effect**](../../README.md)

***

[@tevm/effect](../../modules.md) / [resolve](../README.md) / resolveAsync

# Function: resolveAsync()

> **resolveAsync**(`importPath`, `options`): `Effect`\<`string`, [`CouldNotResolveImportError`](../classes/CouldNotResolveImportError.md), `never`\>

Defined in: [resolve.js:64](https://github.com/evmts/tevm-bundler/blob/main/packages/effect/src/resolve.js#L64)

Resolves a module asynchronously, relative to the current working directory by default.

## Parameters

| Parameter | Type |
| ------ | ------ |
| `importPath` | `string` |
| `options` | `SyncOpts` & `AsyncOpts` |

## Returns

`Effect`\<`string`, [`CouldNotResolveImportError`](../classes/CouldNotResolveImportError.md), `never`\>

## Example

```ts
import { runPromise } from 'effect/Effect'
import { resolveAsync } from '@tevm/effect'

console.log(await runPromise(resolveAsync('node:path', {}))) // node:path
```
