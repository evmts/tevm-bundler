# PORT-4230: edit deployed contracts in a running webpack app

An experiment next to `@tevm/webpack-plugin`. It changes no published package.

Today, saving a `.sol` file reloads the page, and an app that runs its chain in memory loses its deployments, balances and position in a flow. Here the accounts that run the old code get the new code, and their storage and immutables stay. An edit that would misread existing storage is refused with the reason.

## Use

```js
// webpack.config.js, instead of WebpackPluginTevm
plugins: [new LiveContractsPlugin()]
```

```js
// once, in development, where the app creates its chain
import { connectLiveChain } from 'tevm-live' // alias for src/runtime.js
connectLiveChain({ accounts, getCode, setCode })
```

Without `HotModuleReplacementPlugin` the plugin emits the same bytes as the current one.

## Run

From the repository root, with Node.js 26:

```sh
pnpm install --ignore-scripts --filter '@tevm/webpack-plugin...'
pnpm --filter '@tevm/webpack-plugin...' run build
cd experiments/PORT-4230
npm test
npm run demo
OPENZEPPELIN=/path/to/@openzeppelin/contracts npm run bench
```

The benchmark compares four engines on the same files:

- `current`: the published design, one solc run per imported file.
- `improved`: still one run per file, but generating code only for that file, watching imports after an error, and reporting file, line and column.
- `session`: one solc in a worker, one run per burst of requests.
- `live`: `session` plus the data for live swaps.

## Limits

- Constructors and initial values are not run again. If they changed, the swap event says so.
- Storage reached through assembly is invisible to the check. ERC-7201 namespaces are checked when annotated, but not structs nested inside them.
- Adding an immutable is refused, because only a constructor can set it.
- A contract is recognised by its runtime code. One that no imported module exports, such as a child created with `new` from a file the app never imports, is left alone and listed as `untracked`.
- Only the bundled solc version is supported. The plugin's `solc` option is not.
- Tested with an in-process `@ethereumjs/evm` under webpack's Node.js hot-update runtime. A browser, webpack-dev-server, `tevm` clients and Rspack are untested.
