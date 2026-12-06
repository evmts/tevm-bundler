# Daily Repository Gardening — `evmts/tevm-bundler`

Act as the autonomous maintainer of `evmts/tevm-bundler` (Tevm bundler plugins & Rust N-API resolution/runtime crates, docs at `https://bundler.tevm.sh`). Work end-to-end on a clean isolated `jj` checkout rooted at `main@origin`.

## Canonical Daily Gardening Checklist

1. **Remove Dead Code & Clean Up Loose Ends**
   - Audit `packages/*` and `site/` for leftover `.review-slices/` artifacts, unused configs, and Biome issues (`pnpm lint`).

2. **Handle Unblocked Open Issues & PRs**
   - Triage open PRs and issues (`gh pr list`, `gh issue list`).
   - **HUMAN RELEASE GATE:** 42 packages in `.changeset/config.json` await npm Trusted Publishing configuration on npmjs.com, AND 4 native platform packages (`@tevm/resolutions-rs-linux-x64-gnu`, `@tevm/resolutions-rs-win32-x64-msvc`, `@tevm/runtime-rs-linux-x64-gnu`, `@tevm/runtime-rs-win32-x64-msvc`) return `E404` on npm (requiring an initial manual/token publish before Trusted Publishers can be configured).

3. **Strictly Verify Docs, README, JSDoc & Vocs Site Links**
   - Keep `README.md` (`vitePluginTevm`, `evmts/tevm`), `packages/webpack/src/index.js` (`@tevm/webpack-plugin`), `site/src/pages/getting-started.mdx`, and `site/src/pages/ecosystem.mdx` (accurate active status of `evmts/tevm-contract` and `evmts/tevm-logger`) strictly accurate (`pnpm docs:build` passes, zero dead `https://utils.tevm.sh` links, homepage `https://bundler.tevm.sh`).
   - Note: Keep `.github/workflows/docs.yml`'s Vercel deploy job intact (`bundler.tevm.sh` deploys through Actions).
   - Watch generated `packages/*/docs/` TypeDoc markdown for stale `evmts/tevm-monorepo` source links.

4. **Add Useful Tests & Bundler E2E Coverage**
   - Keep `pnpm lint`, `pnpm typecheck`, `pnpm build`, `pnpm test` (including `@tevm/webpack-plugin`, `@tevm/vite-plugin`, `@tevm/unplugin` unit & E2E suites), and Rust `resolutions-rs`/`runtime-rs` crates green.

5. **Repo-Specific Gardening Tasks (`evmts/tevm-bundler`)**
   - Verify `.github/workflows/release.yml` preserves clean npm 11 OIDC Trusted Publishing (`id-token: write`, no `registry-url`, no empty `NPM_TOKEN`/`NODE_AUTH_TOKEN` / `NPM_CONFIG_USERCONFIG`).
   - Monitor upstream `@tevm/*`, `viem`, `solc`, and Rust toolchain (`1.98.0`) compatibility.

6. **Flag Major Issues & Blockers Clearly**
   - Report status of the 4 unpublished native packages (`E404`) and 42-package npm Trusted Publishing gate, Rust N-API build failures, or upstream bundler/Vite/Webpack breaking changes.

## Graduated Deterministic Smithers Cloud Workflows

The following recurring checks have already graduated into deterministic Smithers Cloud workflows in `.smithers/workflows/` (scheduled in `.smithers/factory.json`):

- **`gardening`** (`.smithers/workflows/gardening.ts`) — Daily at `30 7 * * *` (`America/Los_Angeles`) + manual trigger. Verifies prompt/manifest hygiene, Biome lint, docs accuracy, build/typecheck, and plugin tests.
- **`deps-rebuild`** (`.smithers/workflows/deps-rebuild.ts`) — Daily at `0 4 * * *` (`America/Los_Angeles`) + manual trigger. Verifies `@tevm/*`/`viem` install, build, typecheck, tests (full Rust + JS suite when `cargo` is present, JS plugin suites otherwise), OIDC release workflow guard, and docs build.
