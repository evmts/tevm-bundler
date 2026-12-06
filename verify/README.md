# Verification

Machine-checked models of the bundler's security and parity invariants, tied to production source by hashes and by differential fuzzing.

```text
production source ──hash──▶ verify/smt/model_pins.json ◀── reviewed by ── Lean + SMT models
        │                                                        │
        └────────── verify/differential (same inputs) ───────────┘
                    production answer == Lean oracle answer
```

## Layout

| Path | Contents |
| --- | --- |
| `lean/TevmBundlerVerify/` | Lean 4.35.0 proofs. No dependencies, no `sorry`, no axioms beyond `propext`, `Quot.sound`, `Classical.choice`. |
| `lean/Oracle/Main.lean` | `tevm-bundler-oracle`, the executable form of the models. |
| `smt/run_smt_suite.py` | Generates and solves the SMT-LIB2 theorems. Checks source pins. |
| `smt/proofs/` | One `.smt2` file per theorem (expected `unsat`) and `vacuity/` companions (expected `sat`). |
| `smt/model_pins.json` | SHA-256 prefix of every production declaration a model describes. |
| `differential/lean-ts-differential.mjs` | Runs production TypeScript and the Lean oracle on the same seeded inputs. |

## Lean modules

| Module | Production code | Headline theorems |
| --- | --- | --- |
| `Path` | `node:path` `resolve` and `relative` on POSIX | `clean_normalize`, `normalize_idem`, `relative_inside` |
| `CacheConfinement` | `getCacheEntryDir`, `getArtifactsPath`, `getMetadataPath` | `entryDir_confined`, `filePath_confined`, `entryDir_injective`, `entryDir_external`, `entryDir_internal_not_external` |
| `Remapping` | `resolveImportPath`, `isWithinRemappingTarget`, `formatPath` | `select_longest`, `select_order_independent`, `clean_resolveFormatted`, `isWithin_directory_confined` |
| `ImportGraph` | `moduleFactory` worklist loop | `resolve_exact`, `resolve_nodup`, `resolve_terminates`, `run_deterministic` |
| `Scanner` | `scanSolidityImports` | `skipComment_ge`; the scanner is checked mainly by differential fuzzing |
| `VirtualModule` | `loadInclude`, `isSolidity` | `loadInclude_dts_irrelevant`, `loadInclude_sidecar_suppresses` |
| `Lsp` | `hashText`, `language` | `hashStep_exact`, `hashUnits_lt`, `hashUnits_last_edit_detected` |
| `AxiomAudit` | | `#audit_proof` over every headline theorem |

## Commands

```sh
cd verify/lean && lake build --wfail              # proofs, #guard checks, axiom audit, oracle
python3 verify/smt/run_smt_suite.py               # pins, regenerate proofs, solve with z3
python3 verify/smt/run_smt_suite.py --check       # pins and committed proofs only, no solver
python3 verify/smt/run_smt_suite.py --list        # theorems and pins
DIFF_SEED=7 DIFF_RUNS=20000 node verify/differential/lean-ts-differential.mjs
scripts/check-fail-closed.sh                      # every gate must reject a mutation
```

## When a pin drifts

`run_smt_suite.py` reports `source drifted` when a pinned declaration changes.

1. Read the diff of the production function.
2. Update the Lean model and the SMT theorem it names so they describe the new code. Rebuild and solve.
3. Run `python3 verify/smt/run_smt_suite.py --update-pins`, then `--emit-only` if a theorem changed.
4. Run the differential fuzzer. It is the check that the model and the code still agree.

## Scope

The models describe POSIX path semantics and Basic Multilingual Plane strings. They do not model `solc`, the JavaScript engine, or the file system. The differential fuzzer covers the link between model and code empirically, not by proof.
