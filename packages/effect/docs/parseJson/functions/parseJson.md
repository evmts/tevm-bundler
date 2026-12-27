[**@tevm/effect**](../../README.md)

***

[@tevm/effect](../../modules.md) / [parseJson](../README.md) / parseJson

# Function: parseJson()

> **parseJson**(`jsonStr`): `Effect`\<`unknown`, [`ParseJsonError`](../classes/ParseJsonError.md), `never`\>

Defined in: [parseJson.js:36](https://github.com/evmts/tevm-bundler/blob/main/packages/effect/src/parseJson.js#L36)

**`Internal`**

Parses a json string

## Parameters

| Parameter | Type | Description |
| ------ | ------ | ------ |
| `jsonStr` | `string` | - |

## Returns

`Effect`\<`unknown`, [`ParseJsonError`](../classes/ParseJsonError.md), `never`\>

## Example

```ts
import { parseJson } from '@tevm/effect'
import { runSync } from 'effect/Effect'

const jsonEffect = parseJson('{ "compilerOptions": { "plugins": [{ "name": "@tevm/ts-plugin" }] } }')
console.log(runSync(jsonEffect))
```
