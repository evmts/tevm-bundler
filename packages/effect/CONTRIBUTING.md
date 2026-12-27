# Contributing to @tevm/effect

Follow the [workspace setup](../../README.md#development), then run these commands
from `packages/effect`.

```sh
pnpm run lint:check
pnpm run typecheck
pnpm run test:run
pnpm run build
pnpm run generate:docs
```

The tests use Vitest. For a focused run, use
`pnpm exec vitest run src/effect.integration.spec.ts`. For coverage, run
`pnpm run test:coverage`. Keep new tests beside the implementation in
[`src/`](./src/). Exercise both the success path and the typed failure.
Use real dependencies to check behavior such as module lookup or cause traversal.

## Public API and documentation

Export each helper and its error types from [`src/index.js`](./src/index.js).
Implement helpers in JavaScript with JSDoc types. Use TypeScript for tests.
Keep the success type, failure type and required environment in that order
in `Effect<Success, Failure, Requirements>`. Give each tagged error a literal
`_tag` so that `Effect.catchTag` can narrow the error channel.

For example, [`resolveSync`](./src/resolve.js) returns an Effect. Run it to
perform the lookup. This example uses the built package.

```ts
import { resolveSync } from '@tevm/effect'
import { runSync } from 'effect/Effect'

console.log(runSync(resolveSync('node:path', {}))) // node:path
```

The build writes JavaScript and CommonJS declarations to `dist/` and ES module
declarations to `types/`. Check both module formats when changing public types.
Declare packages referenced by the published types as dependencies.

Update the examples in the source JSDoc, regenerate [the API pages](./docs/)
using [typedoc.json](./typedoc.json), and review the generated diff. The
[README](./README.md) has a smoke test for the local package.
