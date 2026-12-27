[**@tevm/esbuild-plugin**](../README.md)

***

[@tevm/esbuild-plugin](../globals.md) / esbuildPluginTevm

# Variable: esbuildPluginTevm

> `const` **esbuildPluginTevm**: (`options?`) => `Plugin`

Defined in: [esbuildPluginTevm.js:82](https://github.com/evmts/tevm-bundler/blob/main/packages/esbuild/src/esbuildPluginTevm.js#L82)

Creates an esbuild plugin for Tevm that enables direct Solidity imports in JavaScript
and TypeScript code.

This plugin integrates with esbuild to transform imports of .sol files into JavaScript
modules that export Tevm Contract instances. These instances include the contract's ABI,
bytecode, and type information, allowing you to interact with them in a type-safe way.

## Parameters

| Parameter | Type |
| ------ | ------ |
| `options?` | \{ `solc?`: `SolcVersions`; \} |
| `options.solc?` | `SolcVersions` |

## Returns

`Plugin`

An esbuild plugin that handles Solidity imports

## Example

#### Basic Configuration

Bundle the Counter example from the package README.

```javascript
// build.mjs
import { esbuildPluginTevm } from '@tevm/esbuild-plugin'
import { build } from 'esbuild'

await build({
  entryPoints: ['src/main.js'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  external: ['@tevm/contract', 'tevm/contract'],
  outfile: 'dist/main.mjs',
  plugins: [esbuildPluginTevm()],
})
```

#### TypeScript Configuration

For editor support, install `@tevm/ts-plugin` as a development dependency
and add it to `tsconfig.json`.

```json
{
  "compilerOptions": {
    "plugins": [{ "name": "@tevm/ts-plugin" }]
  }
}
```

#### Using Imported Contracts

The plugin converts the Solidity import to a JavaScript module with a named
export for each contract. Read the ABI or prepare a call without connecting
to a network.

```javascript
// src/main.js
import { Counter } from './Counter.sol'

console.log(Counter.abi)
console.log(Counter.read.count().functionName)
```

#### Custom Configuration

Customize the compiler in `tevm.config.json` in your project root.

```json
{
  "libs": ["lib"],
  "remappings": { "foo": "vendored/foo" },
  "cacheDir": ".tevm"
}
```

## See

 - [Tevm Solidity Import Documentation](https://tevm.sh/learn/solidity-imports)
 - [esbuild Plugins Documentation](https://esbuild.github.io/plugins/)
