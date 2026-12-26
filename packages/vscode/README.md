# @tevm/vscode

Tevm Language Features connects VS Code to the [Tevm language server](../lsp/README.md).
This private workspace package bundles the client and server together.

## Try a local build

Use VS Code 1.82 or a compatible newer 1.x release. Follow the
[workspace setup](../../README.md#development), then run these commands
from the repository root in a POSIX shell with the `code` CLI on your path.

```sh
pnpm --dir packages/vscode run build
code --extensionDevelopmentPath="$PWD/packages/vscode" .
```

Open a TypeScript, JavaScript or Solidity document in the development window.
In **Developer: Show Running Extensions**, look for **Tevm Language Features**.
For Solidity, check that the editor's language mode is Solidity.

## If the server does not start

The [build script](scripts/build.js) writes `dist/client.js` and
`dist/server.js` inside this package. The extension loads the latter over
Node IPC. Rebuild both files after changing the server, then reload the
development window. A globally installed language server has no effect on
this bundled copy.
