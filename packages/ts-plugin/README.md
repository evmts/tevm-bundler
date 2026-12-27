# @tevm/ts-plugin

Provide TypeScript editor support for imports from Solidity files. The
language-service plugin handles resolution and definitions in the editor.
A [bundler plugin](../unplugin/README.md) or generated source handles the
runtime import.

## Enable the plugin

Use TypeScript 5 or later. After [building the workspace](../../README.md#development),
link this package into the consuming project or add it as a workspace dependency.
Add this entry to the project's `tsconfig.json`.

```json
{
  "compilerOptions": {
    "plugins": [{ "name": "@tevm/ts-plugin" }]
  }
}
```

Select the workspace version of TypeScript in your editor and restart its
TypeScript server. In a project with a contract named `Counter`, try
`import { Counter } from './Counter.sol'` next to the Solidity file. Check
that the editor offers a definition for the import. The plugin loads Tevm
configuration from the TypeScript project's working directory. It uses
existing `.sol.ts` or `.sol.d.ts` files when available and refreshes generated
types when the editor reports changes to imported Solidity sources.

If the plugin cannot read the configuration, it uses defaults and writes
`[tevm-ts-plugin] warning: Unable to read Tevm configuration. Using defaults.`
to the TypeScript server log. Check that your project configuration is
readable from the working directory, then restart the TypeScript server.
Malformed configuration still fails to load.

## Generate TypeScript files

The package also supplies `tevm-gen`. Its generated bindings import
`@tevm/contract`, so add that dependency to the consuming project.
From the project root with Tevm configured, run

```sh
pnpm exec tevm-gen --help
pnpm exec tevm-gen . 'src/**/*.sol'
```

The second command writes a file next to each contract. For example,
`src/Counter.sol` produces `src/Counter.sol.ts`. Existing generated files
are overwritten. If you see `No files found`, check the first argument
(the working directory) and quote the glob so the shell passes it intact.
Separate multiple patterns with commas. A quoted brace pattern such as
`'src/{Box,Asset}.sol'` selects both files. Absolute globs also work.

[Generator source](src/bin/tevm-gen.ts) · [MIT license](../../LICENSE)
