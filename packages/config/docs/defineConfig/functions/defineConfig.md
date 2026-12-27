[**@tevm/config**](../../README.md)

***

[@tevm/config](../../modules.md) / [defineConfig](../README.md) / defineConfig

# Function: defineConfig()

> **defineConfig**(`configFactory`): `object`

Defined in: [defineConfig.js:48](https://github.com/evmts/tevm-bundler/blob/main/packages/config/src/defineConfig.js#L48)

Creates a typed Tevm configuration from a factory.

## Parameters

| Parameter | Type |
| ------ | ------ |
| `configFactory` | [`ConfigFactory`](../../types/type-aliases/ConfigFactory.md) |

## Returns

`object`

### configFn

> **configFn**: (`configFilePath`) => `Effect`\<[`ResolvedCompilerConfig`](../../types/type-aliases/ResolvedCompilerConfig.md), [`DefineConfigError`](../classes/DefineConfigError.md), `never`\>

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `configFilePath` | `string` |

#### Returns

`Effect`\<[`ResolvedCompilerConfig`](../../types/type-aliases/ResolvedCompilerConfig.md), [`DefineConfigError`](../classes/DefineConfigError.md), `never`\>

## Example

```ts
import { defineConfig } from '@tevm/config'

export default defineConfig(() => ({
	libs: ['lib'],
	remappings: {
	  'foo': 'foo/bar'
	}
}))
```
