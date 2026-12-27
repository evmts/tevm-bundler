[**@tevm/esbuild-plugin**](README.md)

***

# @tevm/esbuild-plugin

## Example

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

Import the contract from the package README in your entry point.
```javascript
// src/main.js
import { Counter } from './Counter.sol'

console.log(Counter.abi)
console.log(Counter.bytecode)
```

## Variables

- [esbuildPluginTevm](variables/esbuildPluginTevm.md)
