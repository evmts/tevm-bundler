[**@tevm/rollup-plugin**](../README.md)

***

[@tevm/rollup-plugin](../globals.md) / rollupPluginTevm

# Variable: rollupPluginTevm

> `const` **rollupPluginTevm**: (`options?`) => `Plugin`\<`any`\>

Defined in: [rollupPluginTevm.js:41](https://github.com/evmts/tevm-bundler/blob/main/packages/rollup/src/rollupPluginTevm.js#L41)

Creates a Rollup plugin that compiles Solidity imports into named Tevm
contract exports. Set `solc` to an exact compiler release or omit it to
use the bundled compiler.

## Parameters

| Parameter | Type |
| ------ | ------ |
| `options?` | \{ `solc?`: `SolcVersions`; \} |
| `options.solc?` | `SolcVersions` |

## Returns

`Plugin`\<`any`\>

## Examples

```javascript
// rollup.config.mjs
import { rollupPluginTevm } from '@tevm/rollup-plugin'

export default {
  input: 'src/main.js',
  output: { file: 'dist/main.mjs', format: 'es' },
  external: ['@tevm/contract', 'tevm/contract'],
  plugins: [rollupPluginTevm({ solc: '0.8.39' })],
}
```

Import a contract by name to access the ABI and call helpers.
```javascript
import { Counter } from './Counter.sol'

console.log(Counter.read.count().functionName)
```

For deployment bytecode, rename the file to `Counter.s.sol` and update the import.
```javascript
import { Counter } from './Counter.s.sol'

console.log(Counter.bytecode)
```

## See

[Rollup plugin development](https://rollupjs.org/plugin-development/)
