**@tevm/solc**

***

# @tevm/solc

Select a Solidity compiler release and compile Standard JSON input. Use this
package when you already have the source contents and compiler settings. For
project import resolution, see [@tevm/compiler](https://github.com/evmts/tevm-bundler/blob/main/packages/compiler/README.md).

## Compile a contract

After [building the workspace](https://github.com/evmts/tevm-bundler/blob/main/README.md#development), run this ES module
in `packages/solc`. The getter for the public variable appears in the ABI.

```js
import { createSolc, solcCompile } from '@tevm/solc'

const solc = await createSolc('0.8.39')
const output = solcCompile(solc, {
	language: 'Solidity',
	sources: {
		'Counter.sol': {
			content: '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.20;\ncontract Counter { uint256 public count; }',
		},
	},
	settings: { outputSelection: { '*': { '*': ['abi'] } } },
})
const error = output.errors?.find(item => item.severity === 'error')
if (error) throw new Error(error.formattedMessage ?? error.message)
console.log(output.contracts['Counter.sol'].Counter.abi[0].name) // count
```

## Resolve additional sources

Use `solc.compile(input, { import: readSource })` to resolve imports during compilation.
The synchronous `readSource(path)` callback returns `{ contents: source }` or `{ error: message }`.
Pass an object for a parsed output or a JSON string for a JSON string result.

## Diagnose a failed compile

`createSolc` accepts version keys from the exported `releases` object, such
as `0.8.39`. The matching local build loads without a download. A different
build requires network access to load the remote compiler.

`solcCompile` serializes the input and returns a parsed object. Solidity
diagnostics appear in `output.errors`, which can also contain warnings.
If the ABI is missing, check the diagnostic severity, filename, contract name
and `outputSelection` before reading the result.

[MIT license](_media/LICENSE)
