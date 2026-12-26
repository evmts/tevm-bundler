# @tevm/bun-plugin

Register this plugin before Bun loads your entry point to import Solidity
contracts from JavaScript or TypeScript.

## Run a Solidity import

Use Bun to run the app. The following commands use pnpm to link a
[built workspace](../../README.md#development) in `../tevm-bundler`.

```sh
pnpm add -D '@tevm/bun-plugin@link:../tevm-bundler/packages/bun'
pnpm add @tevm/contract
```

Create a preload file in your app root. Pass an empty options object to use
the bundled Solidity compiler.

```js
// plugins.js
import { bunPluginTevm } from '@tevm/bun-plugin'
import { plugin } from 'bun'

await plugin(bunPluginTevm({}))
```

Set the preload for both the runtime and the test runner in `bunfig.toml`.

```toml
preload = ["./plugins.js"]

[test]
preload = ["./plugins.js"]
```

Save this contract as `Counter.sol` in the same directory.

```solidity
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

contract Counter {
    uint256 public count;
}
```

```js
// main.js
import { Counter } from './Counter.sol'

console.log(Counter.read.count().functionName)
```

Run `bun run main.js`. It should print `count`. If the import works there
but fails in `bun test`, check the separate `[test]` preload list. If the
contract needs deployment bytecode, use `Counter.s.sol` in both the filename
and the import.

[Plugin options](./docs/functions/bunPluginTevm.md) · [MIT license](./LICENSE)
