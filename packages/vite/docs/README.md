**@tevm/vite-plugin**

***

# @tevm/vite-plugin

Import a Solidity contract by name from a Vite app. The plugin compiles the
source during development and production builds. Foundry is optional.

## Try it in a Vite 7 or 8 app

For the code on this branch, [build the workspace](https://github.com/evmts/tevm-bundler/blob/main/README.md#development)
in `../tevm-bundler` next to your app. Run these commands in the app root.

```sh
pnpm add -D '@tevm/vite-plugin@link:../tevm-bundler/packages/vite'
pnpm add @tevm/contract
```

Add the plugin alongside any existing framework plugins.

```js
// vite.config.mjs
import { vitePluginTevm } from '@tevm/vite-plugin'
import { defineConfig } from 'vite'

export default defineConfig({
	plugins: [vitePluginTevm()],
})
```

Save this contract as `src/Counter.s.sol`.

```solidity
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

contract Counter {
    uint256 public count;
}
```

Add this to the entry module loaded by your page.

```js
// src/main.js
import { Counter } from './Counter.s.sol'

console.log(Counter.name, Counter.bytecode.startsWith('0x'))
```

Run `pnpm exec vite` and open the local URL. The browser console should show
`Counter true`. The `.s.sol` suffix requests deployment bytecode. For an ABI-only
import, use `Counter.sol` and inspect `Counter.abi` instead.

If importing the contract returns a string, remove any `?raw` suffix from the
import. The plugin looks for an ID ending in `.sol`.

[Plugin options](https://github.com/evmts/tevm-bundler/blob/main/packages/vite/docs/variables/vitePluginTevm.md) · [MIT license](_media/LICENSE)
