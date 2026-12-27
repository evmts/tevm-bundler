# @tevm/bundler-cache

The [base bundler](../base-bundler/README.md) uses `createCache` to store
compilation artifacts, generated ES modules and TypeScript declarations.
This is an internal API. Keep the cache and bundler on matching workspace
revisions when upgrading.

## Round-trip a declaration

After [building the workspace](../../README.md#development), run this ES module
in `packages/bundler-cache`. It uses a temporary project and removes it after
the check.

```js
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCache } from '@tevm/bundler-cache'

const root = fs.mkdtempSync(join(tmpdir(), 'tevm-cache-'))
const files = { ...fs, ...fs.promises, exists: async path => fs.existsSync(path) }
try {
	const cache = createCache('.tevm', files, root)
	const entry = 'contracts/Counter.sol'
	await cache.writeDts(entry, 'export declare const count: bigint')
	console.log(await cache.readDts(entry)) // export declare const count: bigint
} finally {
	fs.rmSync(root, { recursive: true })
}
```

## Decide when to recompile

- Pair `writeArtifacts` and `readArtifacts` with the same entry ID and compiler
  fingerprint. A missing entry, changed or deleted source, or mismatched
  fingerprint yields `undefined`. Recompile on a miss. Other filesystem errors
  or malformed metadata can throw.
- Use resolved absolute filenames as entry IDs, as the base bundler does.
  A bare package ID and a relative project path with the same spelling can
  otherwise share a cache entry. For example, use the resolved filenames for
  `pkg/Token.sol` and `./pkg/Token.sol` if both exist.
- A bare package entry such as `pkg/Token.sol` records its project root.
  Copying the project and its cache to a different directory causes a miss,
  even if the original sources still exist. Older bare entries without a
  recorded root also miss until you recompile and write fresh artifacts.
- `readDts` and `readMjs` read generated text directly. Check artifact freshness
  before reusing that text. All read and write methods also have `Sync` forms.
- A relative cache directory resolves against the project root. An absolute
  cache directory gets a separate namespace per project. Let the cache map
  entry IDs to paths, including dependencies outside the project.
- On Windows, external entries now keep the drive letter or UNC share in the
  cache path. Clear old Windows caches once when upgrading, then recompile.

[MIT license](./LICENSE)
