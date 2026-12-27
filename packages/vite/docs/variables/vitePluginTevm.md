[**@tevm/vite-plugin**](../README.md)

***

[@tevm/vite-plugin](../globals.md) / vitePluginTevm

# Variable: vitePluginTevm

> `const` **vitePluginTevm**: (`options?`) => `Plugin`\<`any`\>

Defined in: [vitePluginTevm.js:45](https://github.com/evmts/tevm-bundler/blob/main/packages/vite/src/vitePluginTevm.js#L45)

Compile Solidity imports into named Tevm contract exports with Vite.
Set `solc` to an exact supported release or omit it to use the bundled
compiler. A `.sol` import provides the ABI. Use `.s.sol` for bytecode too.

During development, Vite invalidates a Solidity module when its source
changes. Whether hot module replacement (HMR) updates the page in place
depends on how the importing application accepts updates.

## Parameters

| Parameter | Type |
| ------ | ------ |
| `options?` | \{ `solc?`: `SolcVersions`; \} |
| `options.solc?` | `SolcVersions` |

## Returns

`Plugin`\<`any`\>

## Examples

```javascript
// vite.config.mjs
import { defineConfig } from 'vite'
import { vitePluginTevm } from '@tevm/vite-plugin'

export default defineConfig({
  plugins: [vitePluginTevm({ solc: '0.8.39' })],
})
```

For editor support, install the TypeScript plugin and add it to `tsconfig.json`.
```json
{
  "compilerOptions": {
    "plugins": [{ "name": "@tevm/ts-plugin" }]
  }
}
```

Import the contract by its Solidity name.
```javascript
import { Counter } from './Counter.sol'

console.log(Counter.read.count().functionName)
```

## See

[Vite Plugin API](https://vite.dev/guide/api-plugin.html)
