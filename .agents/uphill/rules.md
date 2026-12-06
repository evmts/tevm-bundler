# Rules

Uphill writes these rules from each metric's `description`. Write code that meets them. `uphill` scores each metric against its target, and `uphill --compare HEAD --compact` lists what a change made worse.

## Verification & Fuzzing

Lean 4 proofs, SMT-LIB2 proofs, source pins, and fuzz suites that cover the bundler's confinement and parity invariants.

- Never commit `sorry`, `admit`, `axiom`, or `native_decide` in verify/lean/**/*.lean; close every proof.
- Add Lean 4 theorems in verify/lean/ for path confinement, remapping precedence, import-graph traversal, and cache parity. At least 90.
- Add SMT-LIB2 proofs in verify/smt/run_smt_suite.py for string, bit-vector, and arithmetic facts the production code relies on. At least 16.
- Pin every production declaration that a Lean or SMT model describes in verify/smt/model_pins.json. At least 21.
- Add a seeded fuzz suite for every package that parses or resolves untrusted input. At least 11.

## Safety Audit

Zero-drift audit of filesystem, process, loader, and Rust FFI operations in SAFETY.md.

- Keep SAFETY.md in exact agreement with production source; update the registry entry whenever an audited file gains or loses an operation.
- Never use eval, new Function, or node:vm in production source under packages/*/src.
- Keep unsafe blocks out of the Rust N-API crates; wrap any unavoidable libc call in one audited function. At most 1.
- Replace unwrap and expect in production Rust with Result propagation so no panic reaches the N-API boundary. At most 0.
