---
'@tevm/resolutions': minor
'@tevm/base-bundler': patch
---

Expose `resolveImports` and use it to recheck direct and transitive import targets before reusing cached artifacts. Installing a nearer package or adding a higher-priority library now updates the generated ABI automatically.

Reuse the supplied entry source across import cycles and read shared dependencies once per graph. Synchronous resolution now returns successful compilations even when the cache cannot be written.
