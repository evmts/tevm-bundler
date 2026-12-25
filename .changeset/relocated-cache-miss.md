---
'@tevm/bundler-cache': patch
---

Do not reuse cached artifacts after a project directory is copied or moved together with its `.tevm` cache. The metadata lists absolute source paths, so a copied cache was validated against the original directory and could return the original contract for an edited copy. A cache entry is now a miss unless its metadata lists the entry module being read.
