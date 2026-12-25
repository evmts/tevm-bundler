---
'@tevm/unplugin': patch
'@tevm/vite-plugin': patch
'@tevm/rollup-plugin': patch
'@tevm/esbuild-plugin': patch
'@tevm/webpack-plugin': patch
'@tevm/rspack-plugin': patch
---

Load runtime sidecars such as the `Contract.sol.ts` files written by `tevm-gen`. The plugins skipped compiling a Solidity file with a sidecar but left the import on the `.sol` path, so the bundler parsed Solidity source as JavaScript and the build failed. The import now resolves to the sidecar, as the Bun and RequireJS plugins already did. With webpack and Rspack this covers relative and absolute imports. Aliased and package imports of a file with a sidecar still fail there, because unplugin does not expose their resolver.
