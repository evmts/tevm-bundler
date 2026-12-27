**@tevm/requirejs-plugin**

***

# @tevm/requirejs-plugin

Load Solidity files as AMD modules with RequireJS in Node.js. The loader
uses the local filesystem and the project's working directory, so run it
in Node during development or a build.

## Register a named loader

[Build this workspace](https://github.com/evmts/tevm-bundler/blob/main/README.md#development) in `../tevm-bundler`
next to your project. In the project root, install RequireJS and the
contract runtime and link the loader.

```sh
pnpm add requirejs @tevm/contract
pnpm add -D '@tevm/requirejs-plugin@link:../tevm-bundler/packages/requirejs'
```

Create `contracts/Counter.sol`.

```solidity
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

contract Counter {
    uint256 public count;
}
```

Use the package's public entry point to construct the plugin. Register
the runtime under the AMD name the generated module requests.

```js
// main.cjs
const requirejs = require('requirejs')
const { requirejsPluginTevm } = require('@tevm/requirejs-plugin')
const contractRuntime = require('@tevm/contract')

requirejs.config({ baseUrl: __dirname })
requirejs.define('@tevm/contract', [], () => contractRuntime)
requirejs.define('tevm-sol', [], () => requirejsPluginTevm())

requirejs(['tevm-sol!contracts/Counter.sol'], ({ Counter }) => {
	console.log(Counter.name, Counter.read.count().functionName)
}, (error) => {
	console.error(error)
	process.exitCode = 1
})
```

Run `node main.cjs` in the project root. It should print `Counter count`.
The callback receives a module containing each contract by name. Destructure
`Counter` before accessing its ABI or read helpers.

## Compiler selection

Omit `solc` or use `requirejsPluginTevm({ solc: '0.8.39' })` to use this
version's bundled compiler. A different supported version needs network
access on first use. Each loader instance shares initialization across
concurrent requests and retries on the next load if initialization fails.

## Troubleshooting

- If RequireJS tries to load `tevm-sol.js`, make sure the named loader is
  defined before the first `tevm-sol!` request.
- If the source appears to be ignored, check for a neighboring `.sol.ts`,
  `.sol.js`, `.sol.mjs`, or `.sol.cjs` file. The first match goes directly to
  `onload.fromText`, so it must already be executable by the AMD loader.
- The plugin requests bytecode only for `.s.sol` files. Rename the file and
  update the resource ID together if you need deployment bytecode.

[Loader implementation](https://github.com/evmts/tevm-bundler/blob/main/packages/requirejs/src/requirejsPluginTevm.js) · [MIT license](_media/LICENSE)
