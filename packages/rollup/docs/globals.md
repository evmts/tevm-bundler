[**@tevm/rollup-plugin**](README.md)

***

# @tevm/rollup-plugin

## Example

```javascript
// rollup.config.mjs
import { defineConfig } from 'rollup'
import { rollupPluginTevm } from '@tevm/rollup-plugin'

export default defineConfig({
  input: 'src/main.js',
  output: { file: 'dist/main.mjs', format: 'es' },
  external: ['@tevm/contract', 'tevm/contract'],
  plugins: [rollupPluginTevm()],
})
```

## Variables

- [rollupPluginTevm](variables/rollupPluginTevm.md)
