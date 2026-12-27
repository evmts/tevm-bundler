# @tevm/vscode

Tevm Language Features connects VS Code to the [Tevm language server](https://github.com/evmts/tevm-bundler/blob/main/packages/lsp/README.md).
This private workspace package bundles the client and server together. It registers
`.sol` files in Solidity mode and activates for Solidity, JavaScript and TypeScript
documents. Syntax highlighting requires a separate grammar.

## Try a local build

Follow the [workspace setup](https://github.com/evmts/tevm-bundler/blob/main/README.md#development).
From the repository root, run the package script to build a development VSIX.

```sh
pnpm --filter @tevm/vscode run pack
```

To try it in a separate VS Code profile, use a POSIX shell with the `code` CLI on
your path. The following commands create a temporary profile and extension directory.

```sh
profile="$(mktemp -d)"
code --user-data-dir "$profile/data" --extensions-dir "$profile/extensions" \
  --install-extension "$PWD/packages/vscode/dist/tevm-language-features-dev.vsix"
code --user-data-dir "$profile/data" --extensions-dir "$profile/extensions" .
```

Open a `.sol` file. Check that VS Code shows Solidity mode and lists
**Tevm Language Features (Development)** under **Developer: Show Running Extensions**.
After closing the development window, remove the temporary directory printed by
`echo "$profile"` to discard that installation.

## Development package

The [packaging script](https://github.com/evmts/tevm-bundler/blob/main/packages/vscode/scripts/pack-dev.js)
stages a private runtime manifest with ID `tevm.tevm-language-features-dev`.
VSCE requires an unscoped extension name and rejects the workspace's newer
development-only VS Code typings against the declared engine. The staged manifest
omits build dependencies and scripts because both entry points are already bundled.
The workspace name, version, engine and release script stay unchanged.

This unsigned VSIX is for local development only. The manifest targets VS Code
`^1.82.0`, but typechecking against newer definitions alone cannot establish
compatibility with 1.82. Marketplace publication still requires an approved
extension ID, compatible typings and a numeric Marketplace version.

## If the server does not start

The [build script](https://github.com/evmts/tevm-bundler/blob/main/packages/vscode/scripts/build.js)
writes `dist/client.js` and `dist/server.js` inside this package. The extension
loads the latter over Node IPC. Rebuild and reinstall the local VSIX after
changing the server. A globally installed language server has no effect on
this bundled copy.
