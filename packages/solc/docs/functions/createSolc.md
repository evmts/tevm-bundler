[**@tevm/solc**](../README.md)

***

[@tevm/solc](../globals.md) / createSolc

# Function: createSolc()

> **createSolc**(`release`): `Promise`\<[`Solc`](../interfaces/Solc.md)\>

Defined in: [solc.js:212](https://github.com/evmts/tevm-bundler/blob/main/packages/solc/src/solc.js#L212)

Loads a specific Solidity compiler release.

The release that matches the bundled `solc` package loads locally. Every other
release downloads `soljson-<id>.js` from binaries.soliditylang.org on first use,
so that call requires network access. The returned instance's `compile`
accepts either a [SolcInputDescription](../type-aliases/SolcInputDescription.md) object
(returning a parsed output object) or a JSON string (returning a JSON string).
Both forms accept optional solc-js callbacks such as `{ import: readSource }`.

If you do not need a specific version, use the `solc` package directly — that
path involves no download.

## Parameters

| Parameter | Type | Description |
| ------ | ------ | ------ |
| `release` | keyof [`Releases`](../type-aliases/Releases.md) | A version string present in [releases](../variables/releases.md), e.g. `'0.8.30'` |

## Returns

`Promise`\<[`Solc`](../interfaces/Solc.md)\>

An instance of solc

## Throws

`Unknown solc release <release>` if `release` is not a key of [releases](../variables/releases.md)

## Throws

If the remote compiler version could not be loaded

## Example

```javascript
import { createSolc, releases } from '@tevm/solc'

console.log(releases['0.8.39']) // 'v0.8.39+commit.ce47f2c8'

const solc = await createSolc('0.8.39')
console.log(solc.version())
```
