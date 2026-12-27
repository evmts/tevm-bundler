**@tevm/rspack-plugin**

***

# @tevm/rspack-plugin

Add `rspackPluginTevm()` to Rspack to compile imported Solidity files.
Call the factory directly and pass the returned plugin to Rspack.
Install `@rspack/core` in the host project for the compiler and plugin types.
TypeScript projects also need `@types/node` for Rspack's Node APIs.

## Check an Rspack build

Use a [built checkout](https://github.com/evmts/tevm-bundler/blob/main/README.md#development) at `../tevm-bundler`
and run these commands from your project root.

```sh
pnpm add -D @rspack/core @rspack/cli '@tevm/rspack-plugin@link:../tevm-bundler/packages/rspack'
pnpm add @tevm/contract
```

```js
// rspack.config.mjs
import { rspackPluginTevm } from '@tevm/rspack-plugin'

export default {
	mode: 'development',
	target: 'node',
	entry: './src/main.mjs',
	output: { filename: 'bundle.cjs' },
	plugins: [rspackPluginTevm()],
}
```

Create `src/Counter.sol` and import the contract by its Solidity name.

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

console.log(Counter.read.count().functionName)
```

```sh
pnpm exec rspack build --config rspack.config.mjs
node dist/bundle.cjs
```

Expect `count`, the name of the getter for the public variable.
For deployment bytecode, rename the file to `Counter.s.sol` and change the
import to `./Counter.s.sol`.

If you use a generated `Counter.sol.ts` file and an alias fails to pick it
up, use a relative path such as `./Counter.sol`. The Rspack adapter looks
for these companion files using relative or absolute paths.

[Plugin options](https://github.com/evmts/tevm-bundler/blob/main/packages/rspack/docs/variables/rspackPluginTevm.md) · [MIT license](_media/LICENSE)
