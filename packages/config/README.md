# @tevm/config

Load the Solidity compiler settings used by TEVM's bundlers and editor tools.
Pass a **project directory** to `loadConfig`. It returns an Effect that resolves
the configuration when you run it.

## Read a project

After [building the workspace](../../README.md#development), run this ES module
in `packages/config` against the [sample project](./src/fixtures/basic/tevm.json).

```js
import { resolve } from 'node:path'
import { loadConfig } from '@tevm/config'
import { runPromise } from 'effect/Effect'

const config = await runPromise(loadConfig(resolve('src/fixtures/basic')))
console.log(config.cacheDir, config.libs[0]) // .cache mylib
```

For your project, replace the fixture path with its root directory. Put options
such as `"cacheDir": ".tevm"` and `"libs": ["lib"]` in `tevm.config.json`.

## Where settings come from

1. The loader tries `tevm.config.json`, then `tevm.json` if the first file
   is missing. Unreadable or malformed files raise errors.
2. If both files are missing, the loader looks for an `@tevm/ts-plugin` entry
   in `compilerOptions.plugins`. It reads `jsconfig.json` when present, otherwise
   `tsconfig.json`.
3. Foundry settings apply when `foundryProject` is enabled. Entries in
   `remappings.txt` override matching keys from either source. The file can
   stand alone, even when the TypeScript project omits `compilerOptions`.
   The file is optional. If Tevm cannot read it, check its permissions and
   make sure it is a regular file.

If loading fails, check that you passed the directory and that it contains one
of these configurations. To bypass file discovery, use `defaultConfig` for the
built-in settings or run `defineConfig(() => ({ libs: ['lib'] })).configFn(root)`
with `runPromise` to resolve programmatic options.

[MIT license](./LICENSE)
