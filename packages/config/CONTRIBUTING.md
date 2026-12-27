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

Effect is used to provide strongly typed error handling and robust functional code. Before getting started it is recomended to spend 5 minutes reviewing what an effect is.

All functions return a type `Effect<never, ErrorType, ValueType>`. You can think of this as a promise but with strongly typed errors.

- See [Why Effect](https://effect.website/docs/why-effect) docs for advantages of effect
- Learn [the basics of the effect type](https://effect.website/docs/essentials/effect-type)
- Learn [how to run an effect](https://effect.website/docs/essentials/effect-type)

Once you understand the basics you should be sufficient to trying to modify or read the code. Extensive jsdoc comments are provided.

#### Logging

All functions use extensive logging with debug mode. As a best practice it's best to always log the return value of an effect. For examples look at other functions

- [Effect logging](https://effect.website/docs/observability/logging)

#### Error handling

All functions export an error type for myFunctionName of of type MyFunctionNameError. This may be a union of many errors.

If a function never returns (is type `never`) there is no interface.

All functions return a type `Effect<never, MyFunctionNameError | never, ReturnType>` giving them strongly typed errors. Effect makes these typesafe so the types will not compile if the error types aren't correct.

#### Return Types

Most apps rely on type infering return types. Because it's important for library code like Tevm to stay stable as a best practice return types of functions are always explicitly typed

#### JavaScript with JSDOC

Typescript is used in Tevm for test code and dev scripts. But any source code is written with JavaScript with 0 build transpilation steps. Sometimes types will also be imported from [src/types.ts](./src/types.ts) which is where types can be placed if they are too tedious to write in jsdoc.

For examples of how to use jsdoc it is recomended to look at other examples.  Ai tools are very good at jsdoc. But here are some basics to get you started

- **Casting a type**

```typescript
const foo = 'foo' as 'foo' | 'bar'
```

With jsdoc you wrap the symbol in `()` and then add `@type {}` syntax

```javascript
const foo = (/** @type {'foo'|'bar'}*/)
```

- **Typing a function**

```typescript
export const isTrue = (foo: unknown) => boolean {
    ...
}
```

With jsdoc use `@param` and `@returns` with an optional description

```javascript
/**
 * @param {unknown} foo - the foo we are testing
 * @returns {boolean} - whether isTrue is true
 */
export const isTrue = foo => {
  ...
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
 * {import("npmlib").SomeType} SomeType
 */
```

## Examples and descriptions

TypeDoc generates the API documentation from JSDoc. Include an executable example with each public function. See [loadConfig](./src/loadConfig.js).

Run `pnpm run generate:docs` from this package to regenerate [the API reference](./docs/README.md) using [typedoc.json](./typedoc.json).

## Package checks

With Bun installed, `bun run all` applies lint and formatting fixes, builds the package and types, runs fixtures and tests, and regenerates documentation. Review the resulting diff before committing.

If build artifacts are stale, `pnpm run clean` removes the package's local dependencies, artifacts, distribution and cache. Run `pnpm install` from the repository root before rebuilding.
