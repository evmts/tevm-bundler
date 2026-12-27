[**@tevm/effect**](../../README.md)

***

[@tevm/effect](../../modules.md) / [resolve](../README.md) / CouldNotResolveImportError

# Class: CouldNotResolveImportError

Defined in: [resolve.js:11](https://github.com/evmts/tevm-bundler/blob/main/packages/effect/src/resolve.js#L11)

Error raised when module resolution fails.

## Extends

- `Error`

## Constructors

### Constructor

> **new CouldNotResolveImportError**(`importPath`, `absolutePath`, `cause`): `CouldNotResolveImportError`

Defined in: [resolve.js:26](https://github.com/evmts/tevm-bundler/blob/main/packages/effect/src/resolve.js#L26)

#### Parameters

| Parameter | Type | Description |
| ------ | ------ | ------ |
| `importPath` | `string` | - |
| `absolutePath` | `string` | - |
| `cause` | `Error` | - |

#### Returns

`CouldNotResolveImportError`

#### Overrides

`Error.constructor`

## Properties

| Property | Type | Default value | Overrides | Defined in |
| ------ | ------ | ------ | ------ | ------ |
| <a id="_tag"></a> `_tag` | `"CouldNotResolveImportError"` | `'CouldNotResolveImportError'` | - | [resolve.js:15](https://github.com/evmts/tevm-bundler/blob/main/packages/effect/src/resolve.js#L15) |
| <a id="name"></a> `name` | `"CouldNotResolveImportError"` | `'CouldNotResolveImportError'` | `Error.name` | [resolve.js:20](https://github.com/evmts/tevm-bundler/blob/main/packages/effect/src/resolve.js#L20) |
