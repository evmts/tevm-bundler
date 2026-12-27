[**@tevm/rspack-plugin**](README.md)

***

# @tevm/rspack-plugin

## Example

```javascript
// rspack.config.mjs
import { rspackPluginTevm } from '@tevm/rspack-plugin'

export default {
  mode: 'development',
  target: 'node',
  entry: './src/main.mjs',
  output: { filename: 'bundle.cjs' },
  plugins: [rspackPluginTevm()],
}
```

## Variables

- [rspackPluginTevm](variables/rspackPluginTevm.md)
