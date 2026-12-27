**@tevm/rollup-plugin**

***

# @tevm/rollup-plugin

Compile Solidity imports as part of a Rollup build. A contract named
`Counter` becomes a named JavaScript export with an ABI and helpers for
constructing contract calls.

## Build a Node.js entry point

[Build this workspace](https://github.com/evmts/tevm-bundler/blob/main/README.md#development) in `../tevm-bundler`
next to your project. From the project root, link the local adapter and
install Rollup 4 and the contract runtime.

```sh
pnpm add -D rollup@4 '@tevm/rollup-plugin@link:../tevm-bundler/packages/rollup'
pnpm add @tevm/contract
```

Leave the runtime external so Node can load it from the installed dependencies.

```js
// rollup.config.mjs
import { rollupPluginTevm } from '@tevm/rollup-plugin'

export default {
	input: 'src/main.js',
	output: { file: 'dist/main.mjs', format: 'es' },
	external: ['@tevm/contract', 'tevm/contract'],
	plugins: [rollupPluginTevm()],
}
```

Create `src/Counter.sol`.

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

```sh
pnpm exec rollup -c rollup.config.mjs
node dist/main.mjs
```

Expect `count`. The helper builds a call description without contacting a node.

If Rollup leaves a Solidity import in the output, check your `external` rules.
Rollup must pass the `.sol` file to the plugin. To include deployment bytecode,
rename both the file and its import to `Counter.s.sol`.

```js
import { Counter } from './Counter.s.sol'

console.log(Counter.bytecode)
```

[Plugin options](https://github.com/evmts/tevm-bundler/blob/main/packages/rollup/docs/variables/rollupPluginTevm.md) · [MIT license](_media/LICENSE)
