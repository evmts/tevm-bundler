import TevmBundlerVerify.Basic

/-!
# Virtual module filtering and sidecar precedence

Model of `loadInclude` in `packages/unplugin/src/tevmUnplugin.js` and of `isSolidity` in
`packages/resolutions/src/utils/isSolidity.js` (AGENTS.md invariant 4).

Proved here:
- an executable runtime sidecar (`.ts`, `.js`, `.mjs`, `.cjs`) suppresses compilation
- a `.sol.d.ts` declaration file never changes the decision
- a `.sol.d.ts` file is never itself compiled as Solidity
-/

namespace TevmBundler

def solSuffix : Str := ['.', 's', 'o', 'l']
def hiddenSol : Str := ['/', '.', 's', 'o', 'l']
def tsExt : Str := ['.', 't', 's']
def jsExt : Str := ['.', 'j', 's']
def mjsExt : Str := ['.', 'm', 'j', 's']
def cjsExt : Str := ['.', 'c', 'j', 's']
def dtsExt : Str := ['.', 'd', '.', 't', 's']

/-- `runtimeSidecarExtensions`. -/
def sidecarExts : List Str := [tsExt, jsExt, mjsExt, cjsExt]

/-- `loadInclude(id)` against a file system given by `fileExists`. -/
def loadInclude (fileExists : Str → Bool) (id : Str) : Bool :=
  endsWith id solSuffix && !(sidecarExts.any (fun e => fileExists (id ++ e)))

/-- `isSolidity(fileName)`. -/
def isSolidity (f : Str) : Bool :=
  endsWith f solSuffix && !endsWith f hiddenSol && f != solSuffix

theorem loadInclude_requires_sol {fileExists : Str → Bool} {id : Str}
    (h : loadInclude fileExists id = true) : endsWith id solSuffix = true := by
  unfold loadInclude at h
  by_cases h1 : endsWith id solSuffix = true
  · exact h1
  · simp [h1] at h

/-- **Sidecar precedence.** Any runtime sidecar suppresses compilation. -/
theorem loadInclude_sidecar_suppresses {fileExists : Str → Bool} {id e : Str}
    (he : e ∈ sidecarExts) (hx : fileExists (id ++ e) = true) : loadInclude fileExists id = false := by
  have hany : sidecarExts.any (fun e => fileExists (id ++ e)) = true :=
    List.any_eq_true.mpr ⟨e, he, hx⟩
  simp [loadInclude, hany]

/-- **Declarations do not count.** Two file systems that differ only at `<id>.d.ts` agree. -/
theorem loadInclude_dts_irrelevant (f g : Str → Bool) (id : Str)
    (h : ∀ p, p ≠ id ++ dtsExt → f p = g p) : loadInclude f id = loadInclude g id := by
  have hne : ∀ e ∈ sidecarExts, id ++ e ≠ id ++ dtsExt := by
    intro e he hc
    have hed := append_left_cancel' id hc
    subst hed
    revert he
    decide
  have e1 := h _ (hne tsExt (by decide))
  have e2 := h _ (hne jsExt (by decide))
  have e3 := h _ (hne mjsExt (by decide))
  have e4 := h _ (hne cjsExt (by decide))
  simp [loadInclude, sidecarExts, e1, e2, e3, e4]

/-- A `.sol.d.ts` path is never loaded as a Solidity module. -/
theorem loadInclude_rejects_dts_file (fileExists : Str → Bool) (id : Str) :
    loadInclude fileExists (id ++ dtsExt) = false := by
  have h : endsWith (id ++ dtsExt) solSuffix = false := by
    simp [endsWith, dtsExt, solSuffix, startsWith]
  simp [loadInclude, h]

/-- A Solidity file name has a non-empty base name: `.sol` alone is rejected. -/
theorem isSolidity_length {f : Str} (h : isSolidity f = true) : 5 ≤ f.length := by
  unfold isSolidity at h
  by_cases h1 : endsWith f solSuffix = true
  · by_cases h3 : f = solSuffix
    · simp [h3] at h
    · obtain ⟨pre, hpre⟩ := (endsWith_iff f solSuffix).mp h1
      cases pre with
      | nil => exact absurd (by simpa using hpre) h3
      | cons c cs =>
        have hlen : f.length = cs.length + 5 := by
          rw [hpre]
          simp [solSuffix]
        omega
  · simp [h1] at h

theorem isSolidity_not_hidden {f : Str} (h : isSolidity f = true) : endsWith f hiddenSol = false := by
  unfold isSolidity at h
  by_cases h2 : endsWith f hiddenSol = true
  · simp [h2] at h
  · simpa using h2

/-! ## Non-vacuity -/

private def str (s : String) : Str := s.toList

#guard loadInclude (fun _ => false) (str "/p/A.sol") == true
#guard loadInclude (fun p => p == str "/p/A.sol.d.ts") (str "/p/A.sol") == true
#guard loadInclude (fun p => p == str "/p/A.sol.ts") (str "/p/A.sol") == false
#guard loadInclude (fun _ => false) (str "/p/A.sol.d.ts") == false
#guard isSolidity (str "A.sol") == true
#guard isSolidity (str ".sol") == false
#guard isSolidity (str "dir/.sol") == false

end TevmBundler
