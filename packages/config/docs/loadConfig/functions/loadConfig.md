[**@tevm/config**](../../README.md)

***

[@tevm/config](../../modules.md) / [loadConfig](../README.md) / loadConfig

# Function: loadConfig()

> **loadConfig**(`configFilePath`): `Effect`\<[`ResolvedCompilerConfig`](../../types/type-aliases/ResolvedCompilerConfig.md), [`LoadConfigError`](../classes/LoadConfigError.md), `never`\>

Defined in: [loadConfig.js:54](https://github.com/evmts/tevm-bundler/blob/main/packages/config/src/loadConfig.js#L54)

Loads the Tevm configuration from a project directory.

## Parameters

| Parameter | Type | Description |
| ------ | ------ | ------ |
| `configFilePath` | `string` | Project directory |

## Returns

`Effect`\<[`ResolvedCompilerConfig`](../../types/type-aliases/ResolvedCompilerConfig.md), [`LoadConfigError`](../classes/LoadConfigError.md), `never`\>

## Example

```ts
import { runPromise } from 'effect/Effect'
import { loadConfig } from '@tevm/config'

const config = await runPromise(loadConfig('.'))
console.log(config)
```
