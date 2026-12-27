[**@tevm/requirejs-plugin**](README.md)

***

# @tevm/requirejs-plugin

## Example

```javascript
const requirejs = require('requirejs')
const { requirejsPluginTevm } = require('@tevm/requirejs-plugin')
const runtime = require('@tevm/contract')

requirejs.config({ baseUrl: __dirname })
requirejs.define('@tevm/contract', [], () => runtime)
requirejs.define('tevm-sol', [], () => requirejsPluginTevm())

requirejs(['tevm-sol!contracts/Counter.sol'], ({ Counter }) => {
  console.log(Counter.name, Counter.read.count().functionName)
})
```

## Variables

- [requirejsFileAccessObject](variables/requirejsFileAccessObject.md)

## Functions

- [requirejsPluginTevm](functions/requirejsPluginTevm.md)
