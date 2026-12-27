[**@tevm/webpack-plugin**](../README.md)

***

[@tevm/webpack-plugin](../globals.md) / WebpackPluginConstructor

# Interface: WebpackPluginConstructor

Defined in: [TevmWebpackConstructor.ts:29](https://github.com/evmts/tevm-bundler/blob/main/packages/webpack/src/TevmWebpackConstructor.ts#L29)

Constructor interface for the Tevm Webpack plugin.

This interface defines the constructor signature for the WebpackPluginTevm class,
which enables direct Solidity imports in JavaScript and TypeScript code within
Webpack projects.

## Example

```typescript
// webpack.config.ts
import { WebpackPluginTevm } from '@tevm/webpack-plugin'
import type { Configuration } from 'webpack'

const config: Configuration = {
  target: 'node',
  externalsType: 'commonjs',
  externals: ['@tevm/contract', 'tevm/contract'],
  entry: './src/main.mjs',
  output: { filename: 'bundle.cjs' },
  plugins: [new WebpackPluginTevm()],
}

export default config
```

## Constructors

### Constructor

> **new WebpackPluginConstructor**(`options?`): `WebpackPluginInstance`

Defined in: [TevmWebpackConstructor.ts:36](https://github.com/evmts/tevm-bundler/blob/main/packages/webpack/src/TevmWebpackConstructor.ts#L36)

Creates a new instance of the Tevm Webpack plugin.

#### Parameters

| Parameter | Type | Description |
| ------ | ------ | ------ |
| `options?` | \{ `solc?`: `SolcVersions`; \} | Optional configuration options for the plugin |
| `options.solc?` | `SolcVersions` | - |

#### Returns

`WebpackPluginInstance`

A webpack plugin instance that handles Solidity imports
