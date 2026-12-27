[**@tevm/bun-plugin**](README.md)

***

# @tevm/bun-plugin

## Example

```typescript
// plugins.ts
import { bunPluginTevm } from '@tevm/bun-plugin'
import { plugin } from 'bun'

// Register the plugin with Bun
await plugin(bunPluginTevm({}))
```

Configure in bunfig.toml:
```toml
preload = ["./plugins.ts"]
```

Once configured, you can import Solidity files directly:
```typescript
// Deployment bytecode is only generated for files ending in .s.sol
import { Counter } from './contracts/Counter.s.sol'

// Access contract metadata
console.log(Counter.abi)
console.log(Counter.bytecode)
```

## Variables

- [bunFileAccesObject](variables/bunFileAccesObject.md)
- [file](variables/file.md)

## Functions

- [bunPluginTevm](functions/bunPluginTevm.md)
