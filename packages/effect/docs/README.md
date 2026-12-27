**@tevm/effect**

***

# @tevm/effect

These are the Node.js Effect helpers used by the TEVM bundler's configuration
loader. Use the workspace package for this API. The separate
[tevm-effect project](https://github.com/evmts/tevm-effect) also publishes
under the name `@tevm/effect`.

## Parse configuration with comments

After [building the workspace](https://github.com/evmts/tevm-bundler/blob/main/README.md#development), run this ES module
in `packages/effect`. The first parse accepts the comment and trailing comma.
The second reports a typed failure.

```js
import { parseJson } from '@tevm/effect'
import { either, runSync } from 'effect/Effect'

const config = runSync(parseJson('{ /* local */ "debug": true, }'))
console.log(config.debug) // true

const result = runSync(either(parseJson('{')))
if (result._tag === 'Left') console.log(result.left._tag) // ParseJsonError
```

`parseJson` returns an unknown value. Validate its shape before using it as
configuration. For project-specific validation, use [@tevm/config](https://github.com/evmts/tevm-bundler/blob/main/packages/config/README.md).

## Other helpers

- `fileExists(path)` yields `false` when the filesystem access check fails.
- `resolveSync(id, { basedir })` and `resolveAsync(id, { basedir })` return
  Effects. When you pass `{}`, lookup starts from the working directory
  at execution time. For `CouldNotResolveImportError`, check the base directory and
  whether the dependency is installed there.
- `createRequireEffect(import.meta.url)` yields a loader whose calls also
  return Effects. `CreateRequireError` identifies a bad base URL and
  `RequireError` a failed load.
- Use `tapError(logAllErrors)` to log an error and its cause chain while
  preserving the failure. Each cause is logged once, even in a cycle.

[MIT license](_media/LICENSE)
