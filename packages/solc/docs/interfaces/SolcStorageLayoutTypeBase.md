[**@tevm/solc**](../README.md)

***

[@tevm/solc](../globals.md) / SolcStorageLayoutTypeBase

# Interface: SolcStorageLayoutTypeBase

Defined in: [solcTypes.ts:521](https://github.com/evmts/tevm-bundler/blob/main/packages/solc/src/solcTypes.ts#L521)

The base type for all storage layout types.

## Extended by

- [`SolcStorageLayoutBytesType`](SolcStorageLayoutBytesType.md)
- [`SolcStorageLayoutDynamicArrayType`](SolcStorageLayoutDynamicArrayType.md)
- [`SolcStorageLayoutInplaceType`](SolcStorageLayoutInplaceType.md)
- [`SolcStorageLayoutMappingType`](SolcStorageLayoutMappingType.md)

## Properties

| Property | Type | Description | Defined in |
| ------ | ------ | ------ | ------ |
| <a id="encoding"></a> `encoding` | `"inplace"` \| `"mapping"` \| `"dynamic_array"` \| `"bytes"` | How the data is encoded in storage - inplace: data is laid out contiguously in storage - mapping: keccak-256 hash-based method - dynamic_array: keccak-256 hash-based method - bytes: single slot or keccak-256 hash-based depending on the data size | [solcTypes.ts:530](https://github.com/evmts/tevm-bundler/blob/main/packages/solc/src/solcTypes.ts#L530) |
| <a id="label"></a> `label` | `string` | The canonical type name | [solcTypes.ts:534](https://github.com/evmts/tevm-bundler/blob/main/packages/solc/src/solcTypes.ts#L534) |
| <a id="numberofbytes"></a> `numberOfBytes` | `string` | The number of used bytes (as a decimal string) Note: if numberOfBytes > 32 this means that more than one slot is used | [solcTypes.ts:540](https://github.com/evmts/tevm-bundler/blob/main/packages/solc/src/solcTypes.ts#L540) |
