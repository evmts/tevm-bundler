# @tevm/runtime-rs

Generate JavaScript, TypeScript or declarations from Solidity contract
artifacts. The Rust addon returns source text. The caller decides where to
write it and how to load the generated module.

## Generate a module

Install the [workspace dependencies](../../README.md#development) and the
[pinned Rust toolchain](../../rust-toolchain.toml). From `packages/runtime-rs`,
run `pnpm run build:napi`, then run this example in a CommonJS file in that
directory.

```js
const { generateRuntimeJs } = require('./index.js')

const artifacts = JSON.stringify({ Counter: { abi: [] } })
const source = generateRuntimeJs(artifacts, 'mjs', false, '@tevm/contract')
console.log(source.includes('export const Counter =')) // true
```

The generated module imports `createContract` from `@tevm/contract`. Install that
dependency in the consuming project before running the generated module.

## Choose the output

The [binding](index.d.ts) takes four arguments in order.

1. JSON text encoding a contract-name map or an array of name and artifact pairs.
2. The output format, one of `mjs`, `cjs`, `ts` or `dts`.
3. Whether to include available bytecode and deployed bytecode.
4. The import path, either `@tevm/contract` or `tevm/contract`.

For an invalid module type or contract package, check the second and fourth
arguments. If Node cannot load the binding, rebuild on the target platform
with `pnpm run build:napi`. The Rust tests run separately with `cargo test --locked`.

[MIT license](../../LICENSE)
