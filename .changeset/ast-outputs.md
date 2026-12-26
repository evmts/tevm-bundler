---
'@tevm/compiler': patch
'@tevm/base-bundler': patch
---

Return source maps and metadata for asynchronous AST requests just as for synchronous ones. Existing AST entries recompile once. Cache keys for builds without ASTs stay unchanged.
