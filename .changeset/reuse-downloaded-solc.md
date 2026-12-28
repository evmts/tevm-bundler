---
'@tevm/solc': patch
---

`createSolc` downloads each compiler release once per process, as documented. Concurrent and later calls reuse it, and a failed download can be retried.
