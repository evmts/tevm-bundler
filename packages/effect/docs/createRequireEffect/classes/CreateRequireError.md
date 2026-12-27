[**@tevm/effect**](../../README.md)

***

[@tevm/effect](../../modules.md) / [createRequireEffect](../README.md) / CreateRequireError

# Class: CreateRequireError

Defined in: [createRequireEffect.js:5](https://github.com/evmts/tevm-bundler/blob/main/packages/effect/src/createRequireEffect.js#L5)

## Extends

- `Error`

## Constructors

### Constructor

> **new CreateRequireError**(`url`, `options?`): `CreateRequireError`

Defined in: [createRequireEffect.js:16](https://github.com/evmts/tevm-bundler/blob/main/packages/effect/src/createRequireEffect.js#L16)

**`Internal`**

#### Parameters

| Parameter | Type | Description |
| ------ | ------ | ------ |
| `url` | `string` | - |
| `options?` | \{ `cause?`: `unknown`; \} | - |
| `options.cause?` | `unknown` | - |

#### Returns

`CreateRequireError`

#### Overrides

`Error.constructor`

## Properties

| Property | Type | Default value | Defined in |
| ------ | ------ | ------ | ------ |
| <a id="_tag"></a> `_tag` | `"CreateRequireError"` | `'CreateRequireError'` | [createRequireEffect.js:9](https://github.com/evmts/tevm-bundler/blob/main/packages/effect/src/createRequireEffect.js#L9) |
