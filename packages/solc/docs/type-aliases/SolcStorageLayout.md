[**@tevm/solc**](../README.md)

***

[@tevm/solc](../globals.md) / SolcStorageLayout

# Type Alias: SolcStorageLayout\<T\>

> **SolcStorageLayout**\<`T`\> = `object`

Defined in: [solcTypes.ts:462](https://github.com/evmts/tevm-bundler/blob/main/packages/solc/src/solcTypes.ts#L462)

The storage layout for a contract.

## Type Parameters

| Type Parameter | Default type |
| ------ | ------ |
| <a id="type-parameter-t"></a> `T` *extends* [`SolcStorageLayoutTypes`](SolcStorageLayoutTypes.md) | [`SolcStorageLayoutTypes`](SolcStorageLayoutTypes.md) |

## Properties

| Property | Type | Description | Defined in |
| ------ | ------ | ------ | ------ |
| <a id="storage"></a> `storage` | [`SolcStorageLayoutItem`](SolcStorageLayoutItem.md)\<`T`\>[] | The list of stored variables with relevant slot information, type and metadata. **See** [SolcStorageLayoutItem](SolcStorageLayoutItem.md) | [solcTypes.ts:467](https://github.com/evmts/tevm-bundler/blob/main/packages/solc/src/solcTypes.ts#L467) |
| <a id="types"></a> `types` | `T` \| `null` | Type encodings for stored variables. solc emits null when there are no stored variables. **See** [SolcStorageLayoutTypes](SolcStorageLayoutTypes.md) | [solcTypes.ts:472](https://github.com/evmts/tevm-bundler/blob/main/packages/solc/src/solcTypes.ts#L472) |
