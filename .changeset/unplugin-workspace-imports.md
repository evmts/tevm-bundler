---
'@tevm/unplugin': patch
---

Resolve the app's contract runtime for imports from sibling workspaces, including esbuild builds. Leave aliases and package subpaths to the host. Register imported Solidity sources for rebuilds after a failed compilation.
