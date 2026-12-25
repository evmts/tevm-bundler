---
'@tevm/lsp': patch
---

Fix `tevm-lsp` exiting when a contract is opened or edited.

- A contract below the project root, such as `src/A.sol`, ended the server. The server now uses the nearest config in the contract's directory or a parent directory, resolves `libs`, `remappings` and `cacheDir` from there, and applies the defaults when there is no config.
- An edit that does not compile, or an invalid config, ended the server. The error is now logged and the last view that compiled is kept.
