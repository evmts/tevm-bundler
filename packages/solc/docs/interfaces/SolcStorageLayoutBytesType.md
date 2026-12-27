[**@tevm/solc**](../README.md)

***

[@tevm/solc](../globals.md) / SolcStorageLayoutBytesType

# Interface: SolcStorageLayoutBytesType

Defined in: [solcTypes.ts:553](https://github.com/evmts/tevm-bundler/blob/main/packages/solc/src/solcTypes.ts#L553)

A storage layout type that is laid out in a single slot or keccak-256 hash-based depending on the data size.

## Extends

- [`SolcStorageLayoutTypeBase`](SolcStorageLayoutTypeBase.md)

## Properties

| Property | Type | Description | Overrides | Inherited from | Defined in |
| ------ | ------ | ------ | ------ | ------ | ------ |
| <a id="encoding"></a> `encoding` | `"bytes"` | How the data is encoded in storage - inplace: data is laid out contiguously in storage - mapping: keccak-256 hash-based method - dynamic_array: keccak-256 hash-based method - bytes: single slot or keccak-256 hash-based depending on the data size | [`SolcStorageLayoutTypeBase`](SolcStorageLayoutTypeBase.md).[`encoding`](SolcStorageLayoutTypeBase.md#encoding) | - | [solcTypes.ts:554](https://github.com/evmts/tevm-bundler/blob/main/packages/solc/src/solcTypes.ts#L554) |
| <a id="label"></a> `label` | `string` | The canonical type name | - | [`SolcStorageLayoutTypeBase`](SolcStorageLayoutTypeBase.md).[`label`](SolcStorageLayoutTypeBase.md#label) | [solcTypes.ts:534](https://github.com/evmts/tevm-bundler/blob/main/packages/solc/src/solcTypes.ts#L534) |
| <a id="numberofbytes"></a> `numberOfBytes` | `string` | The number of used bytes (as a decimal string) Note: if numberOfBytes > 32 this means that more than one slot is used | - | [`SolcStorageLayoutTypeBase`](SolcStorageLayoutTypeBase.md).[`numberOfBytes`](SolcStorageLayoutTypeBase.md#numberofbytes) | [solcTypes.ts:540](https://github.com/evmts/tevm-bundler/blob/main/packages/solc/src/solcTypes.ts#L540) |
