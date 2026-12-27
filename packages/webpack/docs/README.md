**@tevm/webpack-plugin**

***

# @tevm/webpack-plugin

Use `new WebpackPluginTevm()` in webpack's `plugins` array to turn Solidity
files into modules with named contract exports.

## Bundle a contract with webpack 5

This example uses a [built workspace](https://github.com/evmts/tevm-bundler/blob/main/README.md#development) at
`../tevm-bundler`. Run the following in your application directory.

```sh
pnpm add -D webpack@5 webpack-cli '@tevm/webpack-plugin@link:../tevm-bundler/packages/webpack'
pnpm add @tevm/contract
```

The CommonJS config below targets Node and leaves the contract
runtime in your installed dependencies. Node loads it when you run the bundle.

```js
// webpack.config.cjs
const { WebpackPluginTevm } = require('@tevm/webpack-plugin')

module.exports = {
	mode: 'development',
	target: 'node',
	externalsType: 'commonjs',
	externals: ['@tevm/contract', 'tevm/contract'],
	entry: './src/main.mjs',
	output: { filename: 'bundle.cjs' },
	plugins: [new WebpackPluginTevm()],
}
```

Save this file as `src/Counter.sol`.

```solidity
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

contract Counter {
    uint256 public count;
}
```

```js
// src/main.mjs
import { Counter } from './Counter.sol'

console.log(Counter.name, Counter.read.count().functionName)
```

```sh
pnpm exec webpack --config webpack.config.cjs
node dist/bundle.cjs
```

The bundle should print `Counter count`. If webpack reports a missing named
export, check the Solidity declaration and any `Counter.sol.js` or
`Counter.sol.ts` beside it. A runtime file takes precedence over compilation.
A `Counter.sol.d.ts` file only supplies types.

[Constructor](https://github.com/evmts/tevm-bundler/blob/main/packages/webpack/docs/variables/WebpackPluginTevm.md) · [MIT license](_media/LICENSE)
