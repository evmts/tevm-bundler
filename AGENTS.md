# AGENTS.md — `evmts/tevm-bundler`

## Repository Role

Compiler, Solidity import-resolution, bundler-plugin, language-server, and editor-tooling workspace for [TEVM](https://tevm.sh). Documentation is hosted at [bundler.tevm.sh](https://bundler.tevm.sh). See [`docs/architecture.md`](./docs/architecture.md) for the end-to-end compilation and tooling pipeline.

## Workspace Map

- **Core Pipeline:** `@tevm/config`, `@tevm/resolutions`, `@tevm/solc`, `@tevm/compiler`, `@tevm/runtime`, `@tevm/bundler-cache`, `@tevm/base-bundler`, `@tevm/effect`
- **Rust N-API Crates:** `packages/resolutions-rs`, `packages/runtime-rs`, `packages/solc-rs` (toolchain pinned in `rust-toolchain.toml`)
- **Bundler Plugins:** `@tevm/unplugin`, `@tevm/vite-plugin`, `@tevm/rollup-plugin`, `@tevm/esbuild-plugin`, `@tevm/webpack-plugin`, `@tevm/rspack-plugin`, `@tevm/bun-plugin`, `@tevm/requirejs-plugin`
- **Editor & TypeScript Tooling:** `@tevm/ts-plugin` (including `tevm-gen`), `@tevm/lsp`, `packages/vscode`
- **Docs Site:** `site/` (`@tevm/bundler-site`)

## Non-Negotiable Invariants

1. **Import-Path & Remapping Confinement:** `@tevm/resolutions` must always apply longest-prefix remapping precedence, treat remapping targets literally (no `$` regex-replacement interpretation), and reject remapped imports that attempt `..` path traversal outside their target root (`CouldNotResolveImportError`).
2. **Cache & Virtual Module ID Confinement:** `@tevm/bundler-cache` (`getArtifactsPath`, `getMetadataPath`) must confine every entry module ID—including `..` traversal segments, external absolute paths, and Windows drive prefixes—strictly inside `cacheRoot` (isolating out-of-workspace files under `__external__/`).
3. **Sync/Async & Cold/Warm Cache Parity:** `@tevm/base-bundler` and `@tevm/resolutions` must produce byte-identical outputs across sync, async, cold, and warm cached resolution, and never serve stale artifacts after Solidity source changes.
4. **Sidecar Precedence:** `@tevm/unplugin` skips `.sol` compilation only when an executable runtime sidecar (`.ts`, `.js`, `.mjs`, `.cjs`) exists—never for `.sol.d.ts` declaration files.
5. **Strict Formatting & Linting:** All TypeScript, JavaScript, and JSON files must pass `pnpm lint` (Biome: tabs, single quotes, trailing commas, semicolons as needed).

## Verification Commands

```bash
pnpm lint               # Biome format + lint check
pnpm typecheck          # Build + TypeScript checks across workspace
pnpm build              # Build all TS packages (and Rust crates where configured)
pnpm test               # Unit, e2e, and fuzz specs (Vitest + cargo test)
pnpm test:fuzz          # Property & confinement fuzz suites (TS + Rust proptest)
pnpm bench              # Vitest benchmarks across packages
```

## VCS Workflow

Use Jujutsu (`jj`) exclusively (never invoke raw `git`):

```bash
jj describe -m "feat: ..."
jj bookmark set main -r @
jj git push --bookmark main
```
