[**@tevm/solc**](../README.md)

***

[@tevm/solc](../globals.md) / Solc

# Interface: Solc

Defined in: [solcTypes.ts:944](https://github.com/evmts/tevm-bundler/blob/main/packages/solc/src/solcTypes.ts#L944)

## Properties

| Property | Type | Defined in |
| ------ | ------ | ------ |
| <a id="features"></a> `features` | `FeaturesConfig` | [solcTypes.ts:949](https://github.com/evmts/tevm-bundler/blob/main/packages/solc/src/solcTypes.ts#L949) |
| <a id="loadremoteversion"></a> `loadRemoteVersion` | (`versionString`, `callback`) => `void` | [solcTypes.ts:952](https://github.com/evmts/tevm-bundler/blob/main/packages/solc/src/solcTypes.ts#L952) |
| <a id="lowlevel"></a> `lowlevel` | `LowLevelConfig` | [solcTypes.ts:948](https://github.com/evmts/tevm-bundler/blob/main/packages/solc/src/solcTypes.ts#L948) |
| <a id="setupmethods"></a> `setupMethods` | (`soljson`) => `void` | [solcTypes.ts:953](https://github.com/evmts/tevm-bundler/blob/main/packages/solc/src/solcTypes.ts#L953) |

## Methods

### compile()

#### Call Signature

> **compile**(`input`, `callbacks?`): `string`

Defined in: [solcTypes.ts:950](https://github.com/evmts/tevm-bundler/blob/main/packages/solc/src/solcTypes.ts#L950)

##### Parameters

| Parameter | Type |
| ------ | ------ |
| `input` | `string` |
| `callbacks?` | [`SolcCallbacks`](../type-aliases/SolcCallbacks.md) |

##### Returns

`string`

#### Call Signature

> **compile**\<`T`\>(`input`, `callbacks?`): [`SolcOutput`](../type-aliases/SolcOutput.md)

Defined in: [solcTypes.ts:951](https://github.com/evmts/tevm-bundler/blob/main/packages/solc/src/solcTypes.ts#L951)

##### Type Parameters

| Type Parameter | Default type |
| ------ | ------ |
| <a id="type-parameter-t"></a> `T` *extends* [`SolcLanguage`](../type-aliases/SolcLanguage.md) | [`SolcLanguage`](../type-aliases/SolcLanguage.md) |

##### Parameters

| Parameter | Type |
| ------ | ------ |
| `input` | [`SolcInputDescription`](../type-aliases/SolcInputDescription.md)\<`T`\> |
| `callbacks?` | [`SolcCallbacks`](../type-aliases/SolcCallbacks.md) |

##### Returns

[`SolcOutput`](../type-aliases/SolcOutput.md)

***

### license()

> **license**(): `string` \| `undefined`

Defined in: [solcTypes.ts:947](https://github.com/evmts/tevm-bundler/blob/main/packages/solc/src/solcTypes.ts#L947)

#### Returns

`string` \| `undefined`

***

### semver()

> **semver**(): `string`

Defined in: [solcTypes.ts:946](https://github.com/evmts/tevm-bundler/blob/main/packages/solc/src/solcTypes.ts#L946)

#### Returns

`string`

***

### version()

> **version**(): `string`

Defined in: [solcTypes.ts:945](https://github.com/evmts/tevm-bundler/blob/main/packages/solc/src/solcTypes.ts#L945)

#### Returns

`string`
