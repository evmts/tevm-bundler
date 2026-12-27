[**@tevm/solc**](../README.md)

***

[@tevm/solc](../globals.md) / SolcCallbacks

# Type Alias: SolcCallbacks

> **SolcCallbacks** = `object`

Defined in: [solcTypes.ts:939](https://github.com/evmts/tevm-bundler/blob/main/packages/solc/src/solcTypes.ts#L939)

Synchronous callbacks accepted by solc-js during compilation.

## Properties

| Property | Type | Defined in |
| ------ | ------ | ------ |
| <a id="import"></a> `import?` | (`path`) => \{ `contents`: `string`; \} \| \{ `error`: `string`; \} | [solcTypes.ts:940](https://github.com/evmts/tevm-bundler/blob/main/packages/solc/src/solcTypes.ts#L940) |
| <a id="smtsolver"></a> `smtSolver?` | (`query`) => \{ `contents`: `string`; \} \| \{ `error`: `string`; \} | [solcTypes.ts:941](https://github.com/evmts/tevm-bundler/blob/main/packages/solc/src/solcTypes.ts#L941) |
