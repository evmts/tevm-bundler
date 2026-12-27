[**@tevm/rspack-plugin**](../README.md)

***

[@tevm/rspack-plugin](../globals.md) / rspackPluginTevm

# Variable: rspackPluginTevm

> `const` **rspackPluginTevm**: (`options?`) => `RspackPluginInstance`

Defined in: [src/rspackPluginTevm.js:48](https://github.com/evmts/tevm-bundler/blob/main/packages/rspack/src/rspackPluginTevm.js#L48)

Creates an Rspack plugin that turns Solidity imports into named Tevm
contracts. Set `solc` to an exact release or omit it to use the bundled
compiler. For deployment bytecode, use a file ending in `.s.sol` and
update its import to match.

## Parameters

| Parameter | Type |
| ------ | ------ |
| `options?` | \{ `solc?`: `SolcVersions`; \} |
| `options.solc?` | `SolcVersions` |

## Returns

`RspackPluginInstance`

## Examples

```javascript
// rspack.config.mjs
import { rspackPluginTevm } from '@tevm/rspack-plugin'

export default {
  mode: 'development',
  target: 'node',
  entry: './src/main.mjs',
  output: { filename: 'bundle.cjs' },
  plugins: [rspackPluginTevm({ solc: '0.8.39' })],
}
```

Import the contract by its Solidity name.
```javascript
// src/main.mjs
import { Counter } from './Counter.sol'

console.log(Counter.read.count().functionName)
```

In Rsbuild, add the plugin to the Rspack config.
```typescript
// rsbuild.config.ts
import { defineConfig } from '@rsbuild/core'
import { rspackPluginTevm } from '@tevm/rspack-plugin'

export default defineConfig({
  tools: {
    rspack: { plugins: [rspackPluginTevm()] },
  },
})
```
