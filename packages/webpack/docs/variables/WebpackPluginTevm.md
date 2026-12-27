[**@tevm/webpack-plugin**](../README.md)

***

[@tevm/webpack-plugin](../globals.md) / WebpackPluginTevm

# Variable: WebpackPluginTevm

> `const` **WebpackPluginTevm**: [`WebpackPluginConstructor`](../interfaces/WebpackPluginConstructor.md)

Defined in: [WebpackPluginTevm.js:60](https://github.com/evmts/tevm-bundler/blob/main/packages/webpack/src/WebpackPluginTevm.js#L60)

Compile Solidity imports into named Tevm contract exports with Webpack.
Set `solc` to an exact release or omit it to use the bundled compiler.

## Examples

```javascript
// webpack.config.cjs
const { WebpackPluginTevm } = require('@tevm/webpack-plugin')

module.exports = {
  target: 'node',
  externalsType: 'commonjs',
  externals: ['@tevm/contract', 'tevm/contract'],
  entry: './src/main.mjs',
  plugins: [new WebpackPluginTevm({ solc: '0.8.39' })],
}
```

For editor support, install the TypeScript plugin and add it to `tsconfig.json`.
```json
{
  "compilerOptions": {
    "plugins": [{ "name": "@tevm/ts-plugin" }]
  }
}
```

For a Counter with a public count variable, inspect the call descriptor
without deploying the contract or making a network request.
```javascript
import { Counter } from './Counter.sol'

console.log(Counter.name, Counter.read.count().functionName)
```

## See

 - [Tevm Solidity Import Documentation](https://tevm.sh/learn/solidity-imports)
 - [Webpack Plugin System](https://webpack.js.org/concepts/plugins/)
