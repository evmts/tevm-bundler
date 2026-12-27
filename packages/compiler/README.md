# @tevm/compiler

Compile Solidity source into contract ABIs, bytecode and syntax trees. Use
`compileSource` for a snippet or `resolveArtifacts` for a bundler that needs to
follow imports from an entry file.

## Compile a getter

After [building the workspace](../../README.md#development), run this as an
ES module in `packages/compiler`. The public variable creates a getter, so
the example prints `count`.

```js
import { compileSource } from '@tevm/compiler'

const source = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
contract Counter { uint256 public count; }`

const { compilationResult } = await compileSource(source, {
	compilationOutput: ['abi'],
	throwOnCompilationError: true,
})
console.log(compilationResult.contract.Counter.abi[0].name)
```

## Choose the input

- `compileSources` accepts a map of filenames to sources. `compileFiles` reads
  files from disk. Both key `compilationResult` by source path before the
  `contract` lookup. Supply every source needed by the compilation.
- `createCompiler()` shares settings across calls. Await `compiler.loadSolc()`
  before calling the instance's synchronous `compileSource` unless you supplied
  a compiler instance.
- `resolveArtifacts` and `resolveArtifactsSync` use the project's remappings and
  return the module graph and artifacts for [code generation](../runtime/README.md).
  An entry file that defines no contracts returns empty `artifacts`. AST requests
  include source maps. If generating those maps hits the Solidity stack limit
  and bytecode is optional, compilation retries without the maps.

By default, compilation errors can leave the contract map empty. Inspect
`result.errors` for entries with severity `error` or enable the option above.
If the pragma requires another compiler, check the [available releases and
network requirements](../solc/README.md).

[MIT license](./LICENSE)
