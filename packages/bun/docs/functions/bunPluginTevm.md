[**@tevm/bun-plugin**](../README.md)

***

[@tevm/bun-plugin](../globals.md) / bunPluginTevm

# Function: bunPluginTevm()

> **bunPluginTevm**(`options`): `BunPlugin`

Defined in: [bunPluginTevm.js:114](https://github.com/evmts/tevm-monorepo/blob/main/bundler-packages/bun/src/bunPluginTevm.js#L114)

Creates a Bun plugin for Tevm that enables direct Solidity imports in JavaScript and TypeScript.

This plugin allows you to import Solidity contracts directly in your JavaScript/TypeScript code,
where they are automatically compiled and transformed into Tevm `Contract` instances with
fully typed interfaces. It integrates with the Bun build system to provide seamless handling
of .sol files.

## Parameters

| Parameter | Type | Description |
| ------ | ------ | ------ |
| `options` | \{ `solc?`: `SolcVersions`; \} | Plugin configuration options |
| `options.solc?` | `SolcVersions` | Solidity compiler version to use |

## Returns

`BunPlugin`

- A configured Bun plugin

## Example

#### Setup in a plugin.ts file
```typescript
// plugins.ts
import { bunPluginTevm } from '@tevm/bun-plugin'
import { plugin } from 'bun'

// Initialize with default options
await plugin(bunPluginTevm({}))

// Or with a specific Solidity compiler version
// await plugin(bunPluginTevm({ solc: '0.8.20' }))
```

#### Configure in bunfig.toml
```toml
# bunfig.toml
preload = ["./plugins.ts"]
```

#### Configure TypeScript support in tsconfig.json
For editor integration with LSP (code completion, type checking):
```json
{
  "compilerOptions": {
    "plugins": [{ "name": "@tevm/ts-plugin" }]
  }
}
```

#### Using imported Solidity contracts
```typescript
// Import Solidity contracts directly
// Deployment bytecode is only generated for files ending in .s.sol
import { ERC20 } from './contracts/ERC20.s.sol'

// Access contract metadata
console.log('ABI:', ERC20.abi)
console.log('Human-readable ABI:', ERC20.humanReadableAbi)
console.log('Bytecode:', ERC20.bytecode)
```

### How it works

Under the hood, the plugin processes Solidity files and generates JavaScript modules
that create Tevm Contract instances. For example, importing ERC20.s.sol results in code
like:

```typescript
import { createContract } from '@tevm/contract'

export const ERC20 = createContract({
  name: 'ERC20',
  humanReadableAbi: ['function balanceOf(address) view returns (uint256)'],
  bytecode: '0x...',
  deployedBytecode: '0x...',
})
```

### Custom Configuration

For custom configuration of the Tevm compiler, add a `tevm.config.json` file
to your project root:

```json
{
  "foundryProject": true,
  "libs": ["lib"],
  "remappings": {
    "foo": "vendored/foo"
  },
  "debug": true,
  "cacheDir": ".tevm"
}
```

## Throws

If there's an issue loading or processing Solidity files

## See

[Tevm Solidity Import Documentation](https://tevm.sh/learn/solidity-imports/)
