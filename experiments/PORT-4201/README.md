# PORT-4201: which contracts does this edit change?

An experiment for the job behind `@tevm/resolutions-rs`. It changes no production package.

## The unmet job

A developer saves a `.sol` file and waits for the TypeScript side to be current. The resolver reads the import graph
in milliseconds. The wait comes from what happens next: when any file in a contract's import closure changes, the
bundler runs solc again for that contract, once per importing contract.

Most of those runs change nothing. For a `.sol` import the pipeline asks solc only for the ABI and user documentation,
so a new comment or a changed function body gives the same module.

`@tevm/resolutions-rs` does not help with this today:

- No workspace package imports it. `@tevm/compiler` uses the JavaScript `@tevm/resolutions`.
- The published `1.0.0-rc.151` cannot load. Its platform packages contain a README, a license and a manifest, but no
  binary. The `linux-x64-gnu` and `win32-x64-msvc` packages are not on npm at all.
- Built locally, it resolves faster than the JavaScript package, but that time is a small part of the wait.

## The candidate

`engine.mjs` keeps the import graph in memory and works at the level of declarations. After an edit it gives each
contract file one of three verdicts:

| Verdict | Meaning |
| --- | --- |
| `same` | The generated module cannot differ if the project compiles. Keep it, without solc. |
| `changed` | It may differ. The verdict names the declarations responsible. |
| `unknown` | An import is missing or a file does not parse. The verdict names the import chain and line. |

Function bodies matter to an ABI only through the errors and events they can reach. The engine follows those by name.
Where a name could mean two things (overloads, overrides, aliases, shadowing locals, user-defined operators), it
compares the whole body instead.

It also remembers where it looked for each import, so a new file that takes priority over a library is noticed. The
current cache misses this case and serves the old module; `engine.test.mjs` reproduces it.

The engine has no dependencies and no imports. There is no binary to build or install per platform.

## Run it

Build the baseline packages first, from the repository root:

```bash
pnpm install --frozen-lockfile
for p in config resolutions solc runtime bundler-cache compiler base-bundler; do pnpm --filter "./packages/$p" build:dist; done
```

Then, in this directory:

```bash
node demo.mjs                    # in-memory files, no dependencies
node --test engine.test.mjs
node fuzz.mjs dense 10000 77     # generated projects, every verdict checked against solc
node controls.mjs 1000 1         # removes one safety rule at a time; each must be caught
node fuzz.mjs real 250 11 <empty directory> <@openzeppelin/contracts directory>
node bench.mjs <empty directory> <@openzeppelin/contracts directory> <native .node file, or -> 24 5
```

For the native file, run `cargo build --release --locked` in `packages/resolutions-rs` and copy the shared library to
a name that ends in `.node`. The benchmark was run with `@openzeppelin/contracts@5.4.0`.

`bench.mjs` fails if any bundler's modules differ from the others after any step.

## Limits

- Only the default `.sol` output is covered. `.s.sol` modules contain bytecode, and their metadata hash changes with
  every source byte. Go-to-definition uses AST offsets. Both still need solc on every edit.
- `same` does not mean the edit compiles. `check()` type-checks the touched contracts and reports errors afterwards.
- One solc run for many contracts needs the bundler to know them together. The current plugin loads one at a time.
- The proof is empirical: solc 0.8.39 on generated and mutated code. There is no formal argument yet.
- Imports resolve like `@tevm/resolutions` for paths that name a `.sol` file. `package.json` entry points and symlink
  resolution are not implemented.
- Windows paths and browsers have not been tested.
