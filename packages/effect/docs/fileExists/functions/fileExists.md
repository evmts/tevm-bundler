[**@tevm/effect**](../../README.md)

***

[@tevm/effect](../../modules.md) / [fileExists](../README.md) / fileExists

# Function: fileExists()

> **fileExists**(`path`): `Effect`\<`boolean`, `never`, `never`\>

Defined in: [fileExists.js:19](https://github.com/evmts/tevm-bundler/blob/main/packages/effect/src/fileExists.js#L19)

**`Internal`**

Checks if a file exists at the given path

## Parameters

| Parameter | Type | Description |
| ------ | ------ | ------ |
| `path` | `string` | path to check |

## Returns

`Effect`\<`boolean`, `never`, `never`\>

true if the file exists, false otherwise

## Example

```typescript
import { fileExists } from '@tevm/effect'
import { Effect } from 'effect'

const exists = await Effect.runPromise(fileExists('./someFile.txt'))
console.log(exists)
```
