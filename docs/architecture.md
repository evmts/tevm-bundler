# TEVM Bundler Architecture

TEVM Bundler transforms Solidity (`.sol` and `.s.sol`) imports into typed JavaScript, TypeScript, and `.d.ts` modules backed by `@tevm/contract`, while giving editors go-to-definition, diagnostics, and completions across `.sol` boundaries.

## End-to-End Pipeline

```text
  .sol / .s.sol import
         │
         ▼
  ┌──────────────────┐   tevm.config.json / tsconfig.json / foundry.toml
  │  @tevm/config    │   Loads remappings, include/libs, cacheDir, jsonAsConst
  └────────┬─────────┘
           ▼
  ┌──────────────────┐   packages/resolutions (TS) + packages/resolutions-rs (Rust)
  │@tevm/resolutions │   Parses import DAGs/cycles, applies longest-prefix remappings,
  └────────┬─────────┘   rewrites specifiers to canonical absolute paths, blocks escapes
           ▼
  ┌──────────────────┐   packages/compiler + packages/solc (+ solc-rs)
  │  @tevm/compiler  │   Invokes solc Standard JSON input, preserves ASTs, ABIs, bytecode
  └────────┬─────────┘
           ▼
  ┌──────────────────┐   packages/runtime (+ runtime-rs)
  │  @tevm/runtime   │   Emits ESM (.mjs), CJS (.cjs), TS (.ts), and declaration (.d.ts)
  └────────┬─────────┘   modules wrapping compiled artifacts in createContract(...)
           ▼
  ┌──────────────────┐   packages/bundler-cache
  │@tevm/bundler-cache│  Content/mtime cache under .tevm/ with strict cacheRoot confinement
  └────────┬─────────┘
           ▼
  ┌──────────────────┐   packages/base-bundler
  │@tevm/base-bundler│   Orchestrates sync/async resolution, cache invalidation, and codegen
  └────────┬─────────┘
           │
     ┌─────┴─────────────────────────────┬────────────────────────────┐
     ▼                                   ▼                            ▼
Bundler Plugins                    TypeScript Plugin              Language Server
(@tevm/unplugin -> Vite,           (@tevm/ts-plugin + tevm-gen)   (@tevm/lsp + vscode)
 Rollup, esbuild, webpack,
 Rspack; @tevm/bun-plugin;
 @tevm/requirejs-plugin)
```

## Layer Breakdown

### 1. Configuration (`@tevm/config`)

Loads `tevm.config.json`, `tsconfig.json` compiler options, and Foundry `remappings.txt` / `foundry.toml` settings into a normalized `ResolvedCompilerConfig`. Remapping order is normalized so resolution is deterministic regardless of declaration order.

### 2. Solidity Import Resolution (`@tevm/resolutions` & `resolutions-rs`)

- **`resolveImports` / `resolveImportPath`**: Scans Solidity source while ignoring line comments (`//`), block comments (`/* ... */`), NatSpec (`///`), and string literals.
- **Longest-Prefix Remappings**: When multiple remapping prefixes match an import specifier, the longest matching prefix always wins. Remapping targets are substituted literally (`$&`, `$1`, `$$` are never interpreted as regex replacement tokens).
- **Path-Traversal Confinement**: Remapped specifiers that attempt to climb above their remapping target via `..` are rejected with `CouldNotResolveImportError`.
- **`moduleFactory`** traverses DAGs, diamonds, self-imports, and cycles. A per-run map holds the supplied entry text and the first read of each dependency. Every import still enters the stack in source order, preserving duplicate edges and identical sync and async traversal order.

### 3. Compilation & Codegen (`@tevm/solc`, `@tevm/compiler`, `@tevm/runtime`)

- `@tevm/solc` resolves the bundled or pinned `solc` version and exposes a uniform compilation interface.
- `@tevm/compiler` builds the Solidity Standard JSON payload from the resolved module graph, runs `solc`, and surfaces structured diagnostics on failure without polluting the cache.
- `@tevm/runtime` generates `.mjs`, `.cjs`, `.ts`, and `.d.ts` contract bindings (including bytecode for `.s.sol` scripts or when explicitly requested, and NatSpec JSDoc comments).

### 4. On-Disk Cache & Virtual Module ID Confinement (`@tevm/bundler-cache`)

`getArtifactsPath` and `getMetadataPath` map every Solidity module ID (`entryModuleId`) to a deterministic path inside `cacheRoot` (`.tevm/` by default, or `<cacheDir>/__projects__/<hash(cwd)>/` when `cacheDir` is absolute):

- Paths inside `cwd` are stored at `<cacheRoot>/<relativePath>/{artifacts.json,contract.mjs,contract.d.ts,metadata.json}`.
- Paths outside `cwd` (including `..` traversal attempts or external absolute library paths) are stripped of leading drive prefixes and isolated under `<cacheRoot>/__external__/...`.
- Both `dir` and `path` are strictly guaranteed to remain inside `cacheRoot`—no crafted module ID can escape to overwrite arbitrary filesystem paths.

After file and fingerprint checks, `@tevm/base-bundler` runs `resolveImports` on the original source of every cached importer and compares the ordered targets to `importedIds`. A changed or missing target triggers a fresh compilation. This covers newly installed packages and higher-priority library files that were absent when the cache was written. Both modes log persistence errors and return the compiled result.

### 5. Bundler Adapters (`@tevm/unplugin` & Tool-Specific Plugins)

- `@tevm/unplugin` wraps `@tevm/base-bundler` with `enforce: 'pre'` so Solidity imports compile before downstream JS/TS transforms.
- `loadInclude(id)` accepts `.sol` files unless a runtime sidecar (`.ts`, `.js`, `.mjs`, `.cjs`) exists alongside the contract (`.sol.d.ts` declarations never suppress compilation).
- `resolveId` redirects `@tevm/contract` imports emitted by virtual modules to the workspace's installed `@tevm/contract` package while returning `null` for unrelated specifiers. It also redirects a `.sol` import that has a runtime sidecar to that sidecar (relative and absolute imports only on webpack and Rspack); esbuild does this in a native `onResolve` hook because unplugin moves `resolveId` results out of the `file` namespace.
- Thin adapters re-export `unplugin` for Vite (`@tevm/vite-plugin`), Rollup (`@tevm/rollup-plugin`), esbuild (`@tevm/esbuild-plugin`), webpack (`@tevm/webpack-plugin`), and Rspack (`@tevm/rspack-plugin`), while `@tevm/bun-plugin` and `@tevm/requirejs-plugin` integrate with Bun's plugin API and Node's CJS loader.

### 6. Editor & TypeScript Integration (`@tevm/ts-plugin`, `@tevm/lsp`, `packages/vscode`)

- **`@tevm/ts-plugin`** decorates the TypeScript Language Service (`getScriptSnapshot`, `getScriptKind`, `resolveModuleNameLiterals`, `getDefinitionAtPosition`) so `.sol` imports type-check natively in `tsserver` and jump directly to Solidity contract definitions via `solc` AST source maps. It also ships the `tevm-gen` CLI for ahead-of-time `.sol.ts` generation. Each generated file is a runtime sidecar, so the bundler plugins load it instead of compiling the contract.
- **`@tevm/lsp`** implements a Volar-based language server (`SolFile`, `language.ts`, `plugin.ts`) mapping virtual TypeScript snapshots back to `.sol` files.
- **`packages/vscode`** packages the editor extension consuming `@tevm/lsp` and `@tevm/ts-plugin`.

## Verification & Fuzzing Strategy

- **Unit & E2E (`pnpm test`)**: Full Vitest suites across all TS packages, Rust `cargo test` across `*-rs` crates, and disk-based e2e compilation/import in `packages/unplugin/src/e2e.spec.ts`.
- **Property & Confinement Fuzzing (`pnpm test:fuzz`)**:
  - `@tevm/config`: Foundry/remapping parser fuzzing
  - `@tevm/resolutions`: Random import graphs (DAGs, diamonds, cycles), longest-prefix remappings, and remapping-escape rejection
  - `@tevm/bundler-cache`: Adversarial virtual module ID and path-traversal confinement fuzzing
  - `@tevm/unplugin`: Virtual module ID filtering, sidecar precedence, and `@tevm/contract` resolution fuzzing
  - `@tevm/compiler`, `@tevm/runtime`, `@tevm/base-bundler`: Real-`solc` DAG compilation, ABI codegen, and cache invalidation fuzzing
  - `resolutions-rs`, `runtime-rs`, `solc-rs`: Rust `proptest` suites (`cargo test fuzz_`)
- **Formal Verification (`verify/`)**: Lean 4 proofs of cache confinement and injectivity, remapping precedence and confinement, import-graph termination and exactness, sidecar precedence, and the LSP snapshot hash. A Z3 SMT-LIB2 suite proves the string and bit-vector facts the code relies on. `verify/smt/model_pins.json` hashes every modeled production declaration, so source drift fails CI. See [`verify/README.md`](../verify/README.md).
- **Differential Fuzzing (`pnpm verify:differential`)**: Runs production TypeScript and the Lean oracle on the same seeded inputs for cache paths, remapping resolution, import scanning, `isSolidity`, `hashText`, and module-graph traversal.
- **Safety Audit ([`SAFETY.md`](../SAFETY.md))**: Every filesystem, process, loader, and Rust FFI operation in production source, with proofs and a safety argument per file, enforced by `scripts/check-safety-audit.py`.
- **Parity Benchmarks (`pnpm bench:parity`)**: Warm/cold interleaved timing behind a zero-tolerance gate: cold cache, warm cache, sync, and async must produce byte-identical output.
- **Fail-Closed Checks (`scripts/check-fail-closed.sh`)**: Mutates sources, pins, proofs, and the audit, and requires every gate to reject the mutation.
