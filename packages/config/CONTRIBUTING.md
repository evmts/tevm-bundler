## Contributing to @tevm/config

[loadConfig](./src/loadConfig.js) reads a project directory. Run this example from the directory containing your `tevm.config.json`.

```typescript
import { runPromise } from 'effect/Effect'
import { loadConfig } from '@tevm/config'

const config = await runPromise(loadConfig('.'))
console.log(config)
```

[defineConfig](./src/defineConfig.js) accepts a factory for programmatic configuration.

```typescript
import { defineConfig } from '@tevm/config'

export default defineConfig(() => ({
  libs: ['path/to/my/lib']
}))
```

## Install and build

Run `pnpm install` from the repository root. Run the commands below from `packages/config`.

- `pnpm run build` builds the ESM and CommonJS entry points and emits declarations. The source entry point is [src/index.js](./src/index.js).
- `pnpm run build:types` builds declarations only. The [package configuration](./tsconfig.json) extends `@tevm/tsconfig/base.json`.
- `pnpm run test:run` runs Vitest once. Use `pnpm run test` for coverage or `pnpm run test:fuzz` for the remapping properties.

## Fixtures

Use `bun run dev` to watch the [fixtures](./src/fixtures/) or `bun run fixture basic` to run one. [The fixture runner](./scripts/runFixture.ts) lists the accepted names and expected failures.

To add a case, copy `src/fixtures/basic` to a new directory in `src/fixtures/`, edit the project, and register its name and expected result in the runner. Run it with `bun run fixture <name>`.

## Lint and format

Use `pnpm run lint:check` and `pnpm run format:check` for read-only checks. The `lint` and `format` scripts write changes.

## Code style

#### Effect

Configuration validates inputs and reports typed errors through Effect.

In `Effect<ValueType, ErrorType, never>`, the first parameter describes a successful result and the second lists possible failures. The third specifies required services. A value of `never` means the caller supplies no services.

- See [Why Effect](https://effect.website/docs/why-effect) docs for advantages of effect
- Learn [the basics of the effect type](https://effect.website/docs/essentials/effect-type)
- Learn [how to run an effect](https://effect.website/docs/essentials/effect-type)

See the JSDoc on each exported function for its return type and a usage example.

#### Logging

All functions use extensive logging with debug mode. As a best practice it's best to always log the return value of an effect. For examples look at other functions

- [Effect logging](https://effect.website/docs/observability/logging)

#### Error handling

For a fallible function such as `loadConfig`, use a named error type for the possible failures.

Use `never` as the error type for effects with no typed failures.

For example, `loadConfig` returns `Effect<ResolvedCompilerConfig, LoadConfigError, never>`.

#### Return Types

Most apps rely on type infering return types. Because it's important for library code like Tevm to stay stable as a best practice return types of functions are always explicitly typed

#### JavaScript with JSDOC

Typescript is used in Tevm for test code and dev scripts. But any source code is written with JavaScript with 0 build transpilation steps. Sometimes types will also be imported from [src/types.ts](./src/types.ts) which is where types can be placed if they are too tedious to write in jsdoc.

For examples of how to use jsdoc it is recomended to look at other examples.  Ai tools are very good at jsdoc. But here are some basics to get you started

- **Casting a type**

```typescript
const foo = 'foo' as 'foo' | 'bar'
```

With jsdoc you wrap the value in `()` and put a `@type {}` comment before it

```javascript
const foo = /** @type {'foo' | 'bar'} */ ('foo')
```

- **Typing a function**

```typescript
export const isTrue = (foo: unknown): boolean => {
  return foo === true
}
```

With jsdoc use `@param` and `@returns` with an optional description

```javascript
/**
 * @param {unknown} foo - the foo we are testing
 * @returns {boolean} - whether foo is true
 */
export const isTrue = (foo) => {
  return foo === true
}
```

- **Exporting a type**

```typescript
export type Foo = {bar: string}
```

To export a type use `@typedef` syntax

```javascript
/**
 * @typedef {{bar: string}} Foo
 */
```

- **Importing a type**

```typescript
export type SomeType = import("npmlib").SomeType
```

To import a type use the same import syntax used here. Generally types are imported inline. Imports can be from npm libraries or relative files

```javascript
/**
 * @typedef {import("npmlib").SomeType} SomeType
 */
```

## Examples and descriptions

TypeDoc generates the API documentation from JSDoc. Include an executable example with each public function. See [loadConfig](./src/loadConfig.js).

Run `pnpm run generate:docs` from this package to regenerate [the API reference](./docs/README.md) using [typedoc.json](./typedoc.json).

## Package checks

With Bun installed, `bun run all` applies lint and formatting fixes, builds the package and types, runs fixtures and tests, and regenerates documentation. Review the resulting diff before committing.

If build artifacts are stale, `pnpm run clean` removes the package's local dependencies, artifacts, distribution, type declarations, TypeScript build info and cache. Run `pnpm install` from the repository root before rebuilding.
