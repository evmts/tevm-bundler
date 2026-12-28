# @tevm/runtime

Generate JavaScript, TypeScript or declaration **source text** from Solidity
artifacts. The bundler calls `generateRuntime` after compilation. Your build
tool decides where to write or load the resulting module.

## Generate an ES module

After [building the workspace](../../README.md#development), run this ES module
in `packages/runtime`. A contract with an empty ABI still gets a named export.

```js
import { generateRuntime } from '@tevm/runtime'
import { runSync } from 'effect/Effect'

const artifacts = { Empty: { contractName: 'Empty', abi: [] } }
const code = runSync(generateRuntime(artifacts, 'mjs', false, '@tevm/contract'))
console.log(code.includes('export const Empty = createContract(')) // true
```

For compiled contracts, pass the `artifacts` field from
[`resolveArtifacts`](../compiler/README.md). Each key names a contract.
If a contract is itself named `artifacts`, it keeps that export and the
generator omits the aggregate artifacts export.

## Select the output

- Use `mjs` for ES modules, `cjs` for CommonJS, `ts` for TypeScript source
  or `dts` for declarations. An unsupported format or an empty artifact map
  fails when the Effect runs.
- Set the third argument to `true` to include available bytecode in contract
  bindings. Request bytecode during compilation too.
- The final argument is the import specifier in the emitted module. If that
  import fails, verify the consuming project can resolve the chosen package.

## API reference

The [API index](./docs/README.md) links to `generateRuntime` and `ModuleType`.
To refresh it, run these commands from the workspace root after installing
dependencies. The first builds the compiler declarations that TypeDoc needs.

```sh
pnpm --filter @tevm/compiler... run build
pnpm --filter @tevm/runtime run generate:docs
```

[MIT license](./LICENSE)
