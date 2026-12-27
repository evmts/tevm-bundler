# @tevm/unplugin

Build a Solidity import adapter with `createUnplugin(tevmUnplugin)`.
The shared hooks load project configuration, compile Solidity, cache the
artifacts and generate JavaScript modules with named contract exports.

For an existing build, you can use the dedicated
[Vite](../vite/README.md), [Rollup](../rollup/README.md),
[esbuild](../esbuild/README.md), [webpack](../webpack/README.md) or
[Rspack](../rspack/README.md) adapter directly.

## Create an adapter

In a Vite project next to a [built checkout](../../README.md#development)
named `tevm-bundler`, link the shared implementation and install the runtime.

```sh
pnpm add -D '@tevm/unplugin@link:../tevm-bundler/packages/unplugin'
pnpm add @tevm/contract
```

Select the host on the object returned by `createUnplugin`. Call its factory
to get the plugin instance for the host configuration.

```js
// vite.config.mjs
import { createUnplugin, tevmUnplugin } from '@tevm/unplugin'
import { defineConfig } from 'vite'

const adapters = createUnplugin(tevmUnplugin)

export default defineConfig({
	plugins: [adapters.vite()],
})
```

Save this as `src/Counter.sol`.

```solidity
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

contract Counter {
    uint256 public count;
}
```

Import it in the entry module your Vite page loads.

```js
// src/main.js
import { Counter } from './Counter.sol'

console.log(Counter.read.count().functionName)
```

Run `pnpm exec vite` and open the local page. Expect `count` in the browser
console. The read helper describes the call without executing it.

## How the hooks choose the module

- Start the build from the project root. The plugin reads configuration
  and resolves `tevm/contract` or `@tevm/contract` from the working directory.
  Solidity imports from sibling workspaces use the project's runtime. Other
  package names and subpaths follow the build tool's normal resolution.
- To select a compiler, pass an exact supported release such as
  `adapters.vite({ solc: '0.8.30' })`. Omit `solc` to use the bundled version.
- For `Counter.sol`, the plugin checks `Counter.sol.ts`, `Counter.sol.js`,
  `Counter.sol.mjs` and `Counter.sol.cjs` in that order. If an edit to the
  Solidity file has no effect, check which runtime file is taking precedence.
  A `.sol.d.ts` declaration permits compilation.
- A plain `.sol` import supplies the contract ABI. Use `.s.sol` to request
  creation and deployed bytecode as well.

[Factory API](./docs/functions/tevmUnplugin.md) · [Pipeline tests](./src/e2e.spec.ts) · [MIT license](./LICENSE)
