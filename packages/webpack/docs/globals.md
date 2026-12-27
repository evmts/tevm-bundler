[**@tevm/webpack-plugin**](README.md)

***

# @tevm/webpack-plugin

## Examples

```javascript
// webpack.config.cjs
const { WebpackPluginTevm } = require('@tevm/webpack-plugin')

module.exports = {
  target: 'node',
  externalsType: 'commonjs',
  externals: ['@tevm/contract', 'tevm/contract'],
  entry: './src/main.mjs',
  plugins: [new WebpackPluginTevm()],
}
```

```javascript
// src/main.mjs
import { Counter } from './Counter.sol'

console.log(Counter.name, Counter.read.count().functionName)
```

## Interfaces

- [WebpackPluginConstructor](interfaces/WebpackPluginConstructor.md)

## Variables

- [WebpackPluginTevm](variables/WebpackPluginTevm.md)
