[**@tevm/effect**](../../README.md)

***

[@tevm/effect](../../modules.md) / [parseJson](../README.md) / ParseJsonError

# Class: ParseJsonError

Defined in: [parseJson.js:8](https://github.com/evmts/tevm-bundler/blob/main/packages/effect/src/parseJson.js#L8)

**`Internal`**

Error thrown when the tsconfig.json file is not valid json

## Extends

- `Error`

## Constructors

### Constructor

> **new ParseJsonError**(`options?`): `ParseJsonError`

Defined in: [parseJson.js:17](https://github.com/evmts/tevm-bundler/blob/main/packages/effect/src/parseJson.js#L17)

#### Parameters

| Parameter | Type | Description |
| ------ | ------ | ------ |
| `options?` | \{ `cause?`: `unknown`; \} | - |
| `options.cause?` | `unknown` | - |

#### Returns

`ParseJsonError`

#### Overrides

`Error.constructor`

## Properties

| Property | Type | Default value | Defined in |
| ------ | ------ | ------ | ------ |
| <a id="_tag"></a> `_tag` | `"ParseJsonError"` | `'ParseJsonError'` | [parseJson.js:12](https://github.com/evmts/tevm-bundler/blob/main/packages/effect/src/parseJson.js#L12) |
