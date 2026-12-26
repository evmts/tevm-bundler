# @tevm/lsp

The Tevm language server uses Volar to present Solidity contracts to the
TypeScript language service. It powers the [VS Code extension](../vscode/README.md).
For editors that load plugins through `tsconfig.json`, see the separate
[TypeScript plugin](../ts-plugin/README.md).

## Start the server

After [installing and building the workspace](../../README.md#development),
check the executable from `packages/lsp`.

```sh
node bin/tevm-lsp.cjs --version
```

The command prints the package version. It reads the manifest without starting
the server. Configure your LSP client to launch `tevm-lsp --stdio`, or use
`node` with the absolute path to `bin/tevm-lsp.cjs` and `--stdio`. The process
waits for the client's initialization request. If `dist/index.js` is missing,
run `pnpm run build` in this package.

## Diagnose stale results

The server searches upward from the Solidity file for the nearest project
configuration. Relative library paths and remappings start there, even when
the editor opened a different directory. Without a configuration, defaults
apply in the contract's directory.

A malformed configuration does not fall back to the parent project. A failed
recompile keeps the last successful TypeScript view, which may be empty on
first open. Check the server log, correct the nearest config or source error
and edit the document again. See [configuration loading](src/loadProjectConfig.ts)
and [document updates](src/SolFile.ts).
