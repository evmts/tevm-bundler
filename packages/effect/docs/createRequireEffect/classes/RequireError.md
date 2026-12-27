[**@tevm/effect**](../../README.md)

***

[@tevm/effect](../../modules.md) / [createRequireEffect](../README.md) / RequireError

# Class: RequireError

Defined in: [createRequireEffect.js:21](https://github.com/evmts/tevm-bundler/blob/main/packages/effect/src/createRequireEffect.js#L21)

## Extends

- `Error`

## Constructors

### Constructor

> **new RequireError**(`url`, `options?`): `RequireError`

Defined in: [createRequireEffect.js:30](https://github.com/evmts/tevm-bundler/blob/main/packages/effect/src/createRequireEffect.js#L30)

**`Internal`**

#### Parameters

| Parameter | Type | Description |
| ------ | ------ | ------ |
| `url` | `string` | - |
| `options?` | \{ `cause?`: `unknown`; \} | - |
| `options.cause?` | `unknown` | - |

#### Returns

`RequireError`

#### Overrides

`Error.constructor`

## Properties

| Property | Type | Default value | Defined in |
| ------ | ------ | ------ | ------ |
| <a id="_tag"></a> `_tag` | `"RequireError"` | `'RequireError'` | [createRequireEffect.js:23](https://github.com/evmts/tevm-bundler/blob/main/packages/effect/src/createRequireEffect.js#L23) |
