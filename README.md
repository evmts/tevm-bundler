# TEVM Bundler

TEVM Bundler is the compiler and tooling workspace behind Solidity imports in
JavaScript and TypeScript. It contains the shared configuration, compiler,
resolution, `solc`, runtime, cache, and base-bundler pipeline; plugins for Bun,
esbuild, RequireJS, Rollup, Rspack, Vite, and webpack; the universal unplugin;
the TEVM language server and TypeScript plugin; the VS Code extension; and
`@tevm/effect`.

This repository is maintained independently from
[`tevm`](https://github.com/evmts/tevm). Applications install `tevm`
for the in-process Ethereum node and install one of the packages here to compile
and load Solidity. Keeping the bundler pipeline separate lets its packages
release without forcing a release of the core node.

## Install

For a Vite app, add the adapter and the runtime used by generated modules.

```sh
pnpm add -D @tevm/vite-plugin
pnpm add @tevm/contract
```

```ts
// vite.config.ts
import { defineConfig } from 'vite'
import { vitePluginTevm } from '@tevm/vite-plugin'

export default defineConfig({
	plugins: [vitePluginTevm()],
})
```

See the [Vite example](packages/vite/README.md) for a complete Solidity
import. For changes ahead of the published packages, follow the workspace
instructions in the individual guides.

## Package guides

| Task | Guides |
| --- | --- |
| Load a Solidity import | [Bun](packages/bun/README.md), [esbuild](packages/esbuild/README.md), [RequireJS](packages/requirejs/README.md), [Rollup](packages/rollup/README.md), [Rspack](packages/rspack/README.md), [Vite](packages/vite/README.md), [webpack](packages/webpack/README.md) |
| Build an integration | [Unplugin](packages/unplugin/README.md), [base bundler](packages/base-bundler/README.md), [artifact cache](packages/bundler-cache/README.md) |
| Compile and emit code | [Configuration](packages/config/README.md), [resolution](packages/resolutions/README.md), [compiler](packages/compiler/README.md), [solc](packages/solc/README.md), [runtime](packages/runtime/README.md), [Effect helpers](packages/effect/README.md) |
| Build native tools | [Rust resolver](packages/resolutions-rs/README.md), [Rust runtime generator](packages/runtime-rs/README.md), [Rust solc wrapper](packages/solc-rs/README.md) |
| Work in an editor | [TypeScript plugin](packages/ts-plugin/README.md), [language server](packages/lsp/README.md), [VS Code](packages/vscode/README.md) |

For the full compilation, bundler-plugin, LSP, TypeScript-plugin, and security
confinement architecture, see [`docs/architecture.md`](./docs/architecture.md).
Contributor and agent conventions live in [`AGENTS.md`](./AGENTS.md).

## Development

Use the versions in [`.nvmrc`](.nvmrc) and [`package.json`](package.json).
The native packages also require the [pinned Rust toolchain](rust-toolchain.toml).

```sh
npm install --global pnpm@12.30.1
pnpm install
pnpm lint
pnpm typecheck
pnpm build
pnpm test
```

### Tests, fuzzing, and benchmarks

| Command | What it runs |
| --- | --- |
| `pnpm test` | Every unit, end-to-end, and fuzz spec (`vitest run`) plus `cargo test` for the Rust crates |
| `pnpm test:fuzz` | Only the property fuzz suites |
| `pnpm bench` | `vitest bench --run` in every package with a `bench/` directory (the Bun plugin bench needs `bun`) |
| `pnpm bench:parity` | Warm/cold interleaved benchmarks behind a zero-tolerance parity gate |
| `pnpm verify` | Safety audit linter, Lean hygiene linter, and the Z3 SMT suite with source pins |
| `scripts/quality-gates.sh` | Every gate in one command |

`pnpm bench:parity` defaults to 30 measured rounds and 3 warmup rounds.
Set `BENCH_ROUNDS` (minimum 5) and `BENCH_WARMUP` (minimum 1) to decimal
integers. Invalid counts stop the run before the parity gate or report.
Run `node --test bench/rounds.test.mjs` to check the configuration rules.

Fuzz suites are seeded and deterministic. A failure prints the seed and the
counterexample. Reproduce it or widen the search with environment variables:

```sh
FUZZ_SEED=42 FUZZ_RUNS=1000 pnpm --filter @tevm/compiler test:fuzz
```

| Package | Fuzz target |
| --- | --- |
| `@tevm/config` | `remappings.txt` and Foundry remapping parsing |
| `@tevm/resolutions` | Import graphs, cycles, remapping resolution, and traversal escape rejection |
| `@tevm/bundler-cache` | Virtual module ID & cache path confinement (zero path traversal outside `cacheRoot`) |
| `@tevm/unplugin` | Virtual module ID filtering, runtime sidecar precedence, and `@tevm/contract` resolution |
| `@tevm/compiler` | Compiling random import DAGs with the real `solc` |
| `@tevm/runtime` | Generated code for arbitrary ABIs and contract names |
| `@tevm/base-bundler` | Sync, async, and cached resolution for every module format |
| `resolutions-rs`, `runtime-rs`, `solc-rs` | `proptest` suites (`cargo test fuzz_`) |

`packages/unplugin/src/e2e.spec.ts` is the end-to-end test: it builds a project
on disk through config loading, import resolution, `solc`, code generation, and
the cache, then imports the generated module against the real `@tevm/contract`.

### Verification, testing, safety audit, and benchmarks

Except for the safety audit row, which repeats the counts CI enforces in [`SAFETY.md`](./SAFETY.md), every number below comes from one run of `scripts/quality-gates.sh` in a 4-vCPU Linux container (Node v26.5.0, AMD EPYC x4). Rerun the command in the last column to reproduce a row.

| Gate | Result | Command |
| --- | --- | --- |
| Unit, end-to-end, and fuzz specs (Vitest) | 1672 passed, 21 skipped, 0 failed in 163 files | `pnpm test` |
| Rust unit tests and `proptest` suites | 78 passed, 0 failed | `pnpm test` |
| Lean 4.35.0 proofs | 90 theorems in 8 proof modules, 34 `#guard` checks, 38 axiom-audited theorems, 0 `sorry`, 0 warnings | `cd verify/lean && lake build --wfail` |
| SMT-LIB2 proofs (Z3) | 18 of 18 theorems `unsat`, 11 of 11 vacuity checks `sat` | `python3 verify/smt/run_smt_suite.py` |
| Source pins | 21 production declarations hashed, 0 drift | `python3 verify/smt/run_smt_suite.py --check` |
| Lean-to-TypeScript differential fuzz | 120,000 vectors over 6 targets, 0 mismatches | `DIFF_RUNS=20000 pnpm verify:differential` |
| Safety audit | 46 audited files, 171 operations, 206 files scanned, 0 drift | `python3 scripts/check-safety-audit.py` |
| Fail-closed mutation checks | 18 of 18 mutations rejected | `scripts/check-fail-closed.sh` |
| Benchmark parity gate | 20 of 20 checks passed at tolerance 0 | `pnpm bench:parity` |

What the proofs cover:

| Invariant | Lean theorem | SMT theorem |
| --- | --- | --- |
| A cache path never leaves `cacheRoot` | `entryDir_confined`, `filePath_confined` | `cache_outside_predicate_is_first_segment` |
| Two modules never share a cache directory | `entryDir_injective` | `cache_escape_never_external` |
| The longest remapping prefix wins in any declaration order | `select_longest`, `select_order_independent` | `remap_longest_prefix_unique` |
| A remapped import cannot leave its target | `clean_resolveFormatted`, `isWithin_directory_confined` | `remap_directory_target_requires_separator` |
| Import-graph traversal terminates and resolves exactly the reachable modules | `resolve_terminates`, `resolve_exact` | `module_graph_visit_step_decreases_measure` |
| A `.sol.d.ts` file never suppresses compilation | `loadInclude_dts_irrelevant` | `sidecar_dts_probe_disjoint` |
| The LSP snapshot hash is exact in float64 and detects edits | `hashStep_exact`, `hashUnits_last_edit_detected` | `hash_text_step_exact_in_float64` |

The audit found and fixed two defects: a cache directory collision between `<cwd>/__external__/...` and out-of-workspace modules, and a remapping confinement bypass through backslash `..` segments on POSIX. [`SAFETY.md`](./SAFETY.md) describes both.

Benchmarks run each variant once per round in shuffled order and discard warm-up rounds. The parity gate runs first: variants of one benchmark must return byte-identical output or no timing is reported. Results from the same run (30 measured rounds, recorded in [`bench/results/latest.json`](./bench/results/latest.json)):

| Benchmark | Variant | Median | p95 | p99 | IQR |
| --- | --- | ---: | ---: | ---: | ---: |
| resolveEsmModule (solc, 3 files) | cold cache (async) | 14.86 ms | 22.50 ms | 26.60 ms | 2.02 ms |
| resolveEsmModule (solc, 3 files) | warm cache (async) | 951.33 µs | 1.52 ms | 8.59 ms | 340.80 µs |
| resolveEsmModule (solc, 3 files) | warm cache (sync) | 370.95 µs | 510.48 µs | 518.67 µs | 174.40 µs |
| resolveDts (solc, 3 files) | cold cache (sync) | 3.55 ms | 4.43 ms | 4.81 ms | 750.95 µs |
| resolveDts (solc, 3 files) | warm cache (sync) | 196.28 µs | 313.95 µs | 331.77 µs | 56.75 µs |
| resolveDts (solc, 3 files) | warm cache (async) | 739.38 µs | 2.77 ms | 5.18 ms | 210.90 µs |
| moduleFactory (64-module cyclic graph) | sync | 825.81 µs | 2.67 ms | 3.83 ms | 339.32 µs |
| moduleFactory (64-module cyclic graph) | async | 1.04 ms | 3.35 ms | 4.67 ms | 294.95 µs |
| resolveImportPath (78 imports, 26 remappings) | declared order | 2.46 µs | 2.73 µs | 2.82 µs | 0.16 µs |
| resolveImportPath (78 imports, 26 remappings) | reversed order | 2.44 µs | 3.41 µs | 18.83 µs | 0.32 µs |
| scanSolidityImports (30813 chars) | first pass | 167.90 µs | 293.96 µs | 317.98 µs | 42.46 µs |
| scanSolidityImports (30813 chars) | repeat pass | 183.20 µs | 290.52 µs | 862.32 µs | 35.21 µs |
| cache path (256 module IDs) | getArtifactsPath | 3.35 µs | 4.72 µs | 6.87 µs | 0.66 µs |
| cache path (256 module IDs) | getMetadataPath | 3.58 µs | 5.58 µs | 6.50 µs | 0.98 µs |

More detail: [`verify/README.md`](./verify/README.md) for the proof suites, [`SAFETY.md`](./SAFETY.md) for the audit registry, and `.agents/uphill/` for the tracked quality metrics.

The Rust crates need the toolchain pinned in `rust-toolchain.toml`. Each crate
builds its own `target/` directory (1 to 2 GB); run `cargo clean` in a crate to
reclaim the space.

Packages are versioned and published from changesets after changes merge to
`main`. Documentation is hosted at [bundler.tevm.sh](https://bundler.tevm.sh).

## License

MIT

## Tested behavior

The benchmark uses `BENCH_SEED` to shuffle the workload order. The default is `0xbe7c4a11`. Both zero and `0xffffffff` are valid. Empty, fractional or out-of-range seeds fail before the benchmark runs.

The [round count tests](bench/rounds.test.mjs) check the benchmark defaults of 30 measured rounds and 3 warmups. Set `BENCH_ROUNDS` to at least 5 and `BENCH_WARMUP` to at least 1. Empty strings and fractional values produce errors. The [release tests](scripts/release-tags.test.mjs) check the separate `legacy` tag for the Effect 1.x line.

Run from the repository root.

```sh
pnpm install --frozen-lockfile --ignore-scripts
node --test --test-concurrency=1 bench/rounds.test.mjs scripts/release-tags.test.mjs
```

If you change a linked test, update this guide in the same change. [How Smithers checks changes](https://github.com/smithersai/action/blob/201f5da6e2334d60b13ad220f33c391a5403cbab/docs/impact.md)
