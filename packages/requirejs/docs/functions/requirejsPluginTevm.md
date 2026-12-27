[**@tevm/requirejs-plugin**](../README.md)

***

[@tevm/requirejs-plugin](../globals.md) / requirejsPluginTevm

# Function: requirejsPluginTevm()

> **requirejsPluginTevm**(`options?`): `object`

Defined in: [requirejsPluginTevm.js:49](https://github.com/evmts/tevm-bundler/blob/main/packages/requirejs/src/requirejsPluginTevm.js#L49)

Creates a RequireJS loader for Solidity files in Node.js. Register the
returned object under an AMD name, then prefix resource IDs with that
name and `!`. The callback receives a module keyed by contract name.
Only `.s.sol` resources request deployment bytecode.

Each instance initializes its compiler and cache on the first load.
Concurrent loads share initialization. After an initialization failure,
the next load tries again. Load failures go to `onload.error`.

## Parameters

| Parameter | Type | Description |
| ------ | ------ | ------ |
| `options?` | \{ `solc?`: `SolcVersions`; \} | Plugin configuration options |
| `options.solc?` | `SolcVersions` | Exact Solidity release. Defaults to the bundled release. |

## Returns

A RequireJS loader with `load` and `normalize` methods.

### load

> **load**: (`name`, `req`, `onload`, `_config`) => `Promise`\<`void`\>

Loads a Solidity file and returns the compiled module code.
This is the main method called by RequireJS when a module is requested.

#### Parameters

| Parameter | Type | Description |
| ------ | ------ | ------ |
| `name` | `string` | The normalized resource name (path to .sol file) |
| `req` | \{ `toUrl`: (`path`) => `string`; \} | RequireJS local require function with toUrl method |
| `req.toUrl` | (`path`) => `string` | - |
| `onload` | \{ `error`: (`err`) => `void`; `fromText`: (`text`) => `void`; \} | Callback to call with the loaded value or error |
| `onload.error` | (`err`) => `void` | - |
| `onload.fromText` | (`text`) => `void` | - |
| `_config` | `unknown` | RequireJS configuration object (unused) |

#### Returns

`Promise`\<`void`\>

### normalize

> **normalize**: (`name`, `normalize`) => `string`

Normalizes the resource name for optimal caching and optimization.
This is called by RequireJS to normalize module names before loading.

#### Parameters

| Parameter | Type | Description |
| ------ | ------ | ------ |
| `name` | `string` | The resource name to normalize |
| `normalize` | (`name`) => `string` | RequireJS normalize function for resolving relative paths |

#### Returns

`string`

The normalized resource name

## Examples

```javascript
const requirejs = require('requirejs')
const { requirejsPluginTevm } = require('@tevm/requirejs-plugin')
const runtime = require('@tevm/contract')

requirejs.config({ baseUrl: __dirname })
requirejs.define('@tevm/contract', [], () => runtime)
requirejs.define('tevm-sol', [], () => requirejsPluginTevm({ solc: '0.8.39' }))

requirejs(['tevm-sol!contracts/Counter.sol'], ({ Counter }) => {
  console.log(Counter.name, Counter.read.count().functionName)
})
```

To load an installed package with the same loader, map its scope relative to `baseUrl`.
```javascript
requirejs.config({ paths: { '@openzeppelin': 'node_modules/@openzeppelin' } })
requirejs(['tevm-sol!@openzeppelin/contracts/token/ERC20/ERC20.sol'], ({ ERC20 }) => {
  console.log(ERC20.name, ERC20.read.name().functionName)
})
```

## See

[RequireJS Loader Plugin API](https://requirejs.org/docs/plugins.html)
