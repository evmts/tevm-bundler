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

## Find the exports

Each contract is exported under its own name. The generated module also exports
`artifacts`, an object keyed by the original contract names.

A name that cannot be used as an export is exported as `Tevm$` followed by the
lowercase hex of its UTF-8 bytes. This applies to names that are not JavaScript
identifiers, strict-mode reserved words, `eval`, `arguments`, `artifacts`,
`createContract` and `__proto__`. For example, a contract named `artifacts` is
exported as `Tevm$617274696661637473`. If another contract already has the
encoded name, `$` is appended until the export is unique.

Names in an array of pairs must be unique. A repeated name is an error.

[MIT license](../../LICENSE)
