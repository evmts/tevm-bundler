**@tevm/esbuild-plugin**

***

# @tevm/esbuild-plugin

Use esbuild's asynchronous JavaScript API to bundle Solidity imports.
The plugin compiles each imported `.sol` file into a module with named
contract exports.

## Build and run a script

[Build this workspace](https://github.com/evmts/tevm-bundler/blob/main/README.md#development) at `../tevm-bundler`.
Run the following in your project directory.

```sh
pnpm add -D esbuild '@tevm/esbuild-plugin@link:../tevm-bundler/packages/esbuild'
pnpm add @tevm/contract
```

Save this contract as `src/Counter.sol`.

```solidity
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

contract Counter {
    uint256 public count;
}
```

```js
// src/main.js
import { Counter } from './Counter.sol'

console.log(Counter.read.count().functionName)
```

Enable bundling so esbuild follows the Solidity import. This example lets
Node load the installed contract runtime.

```js
// build.mjs
import { esbuildPluginTevm } from '@tevm/esbuild-plugin'
import { build } from 'esbuild'

await build({
	entryPoints: ['src/main.js'],
	bundle: true,
	platform: 'node',
	format: 'esm',
	external: ['@tevm/contract', 'tevm/contract'],
	outfile: 'dist/main.mjs',
	plugins: [esbuildPluginTevm()],
})
```

```sh
node build.mjs
node dist/main.mjs
```

Expect `count`. If esbuild rejects plugins in a synchronous call, switch from
`buildSync` to `await build(...)`. If Node sees an unresolved `.sol` import,
check that bundling is on and that the contract file is outside the
`external` list.

If your build filters esbuild diagnostics by `pluginName`, match
`@tevm/esbuild-plugin`. Earlier versions reported `@tevm/rollup-plugin`.

[Plugin options](https://github.com/evmts/tevm-bundler/blob/main/packages/esbuild/docs/variables/esbuildPluginTevm.md) · [MIT license](_media/LICENSE)
