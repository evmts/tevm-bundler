[**@tevm/solc**](../README.md)

***

[@tevm/solc](../globals.md) / solcCompile

# Function: solcCompile()

> **solcCompile**(`solc`, `input`): [`SolcOutput`](../type-aliases/SolcOutput.md)

Defined in: [solc.js:170](https://github.com/evmts/tevm-bundler/blob/main/packages/solc/src/solc.js#L170)

Typesafe wrapper around solc.compile.

Handles serializing the standard JSON input and parsing the output, so callers
work with objects rather than strings.

Note that solc reports compilation problems in `output.errors` rather than by
throwing, so always inspect it: an output with no `contracts` is a failed
compile, not an empty project.

## Parameters

| Parameter | Type | Description |
| ------ | ------ | ------ |
| `solc` | `any` | A solc instance, e.g. from [createSolc](createSolc.md) or the `solc` package |
| `input` | [`SolcInputDescription`](../type-aliases/SolcInputDescription.md)\<[`SolcLanguage`](../type-aliases/SolcLanguage.md)\> | Solc standard JSON input |

## Returns

[`SolcOutput`](../type-aliases/SolcOutput.md)

The parsed solc standard JSON output

## Throws

If solc returns a string that is not valid JSON

## Example

```javascript
import { createSolc, solcCompile } from '@tevm/solc'

const solc = await createSolc('0.8.39')

const output = solcCompile(solc, {
  language: 'Solidity',
  sources: {
    'Counter.sol': { content: 'contract Counter { uint256 public count; }' },
  },
  settings: {
    outputSelection: { '*': { '*': ['abi'] } },
  },
})

console.log(output.contracts?.['Counter.sol']?.['Counter']?.abi)
console.log(output.errors ?? [])
```
