[**@tevm/effect**](../../README.md)

***

[@tevm/effect](../../modules.md) / [logAllErrors](../README.md) / logAllErrors

# Function: logAllErrors()

> **logAllErrors**(`e`): `Effect`\<`void`, `never`, `never`\>

Defined in: [logAllErrors.js:20](https://github.com/evmts/tevm-bundler/blob/main/packages/effect/src/logAllErrors.js#L20)

**`Internal`**

Logs each cause once, starting with the deepest cause.

## Parameters

| Parameter | Type | Description |
| ------ | ------ | ------ |
| `e` | `unknown` | - |

## Returns

`Effect`\<`void`, `never`, `never`\>

## Example

```typescript
import { logAllErrors } from '@tevm/effect'
import { Effect } from 'effect'

const program = Effect.fail(new Error('Unable to load configuration')).pipe(
  Effect.tapError(logAllErrors)
)
const result = await Effect.runPromiseExit(program)
console.log(result._tag) // 'Failure'
```
