import Lean

/-!
# Axiom audit

`#audit_proof thm₁ thm₂ ...` fails the build when a listed theorem depends on any axiom
outside Lean's three standard ones. `sorryAx` and `Lean.ofReduceBool` (`native_decide`)
are therefore rejected.
-/

open Lean Elab Command

def TevmBundler.allowedAxioms : List Name := [``propext, ``Quot.sound, ``Classical.choice]

elab "#audit_proof " ids:ident+ : command => do
  for id in ids do
    let name ← liftCoreM <| realizeGlobalConstNoOverloadWithInfo id
    let axioms ← collectAxioms name
    for ax in axioms do
      unless TevmBundler.allowedAxioms.contains ax do
        throwErrorAt id "{name} depends on the non-standard axiom {ax}"
