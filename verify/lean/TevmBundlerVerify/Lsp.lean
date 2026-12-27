import TevmBundlerVerify.Basic
import TevmBundlerVerify.VirtualModule

/-!
# LSP snapshot versioning and language routing

Model of `hashText` in `packages/lsp/src/hashText.ts` and of the `.sol` routing in
`packages/lsp/src/language.ts`. `SolFile` reports `hashText(snapshot)` as the `mtimeMs` of the
open document. The bundler cache compares `mtimeMs`, so a changed hash invalidates the cached
artifacts that feed TypeScript diagnostics for the document.

Text is a list of UTF-16 code units. JavaScript evaluates `hash * 31 + unit` in float64.
`hashStep_exact` shows the value stays below 2^53, so float64 arithmetic is exact and `>>> 0`
equals reduction modulo 2^32.
-/

namespace TevmBundler

/-- `(hash * 31 + unit) >>> 0`. -/
def hashStep (h unit : Nat) : Nat := (h * 31 + unit) % 4294967296

/-- `hashText` over UTF-16 code units. -/
def hashUnits (units : List Nat) : Nat := units.foldl hashStep 0

/-- `hashText` on a string of Basic Multilingual Plane characters. -/
def hashText (s : Str) : Nat := hashUnits (s.map Char.toNat)

theorem hashStep_lt (h unit : Nat) : hashStep h unit < 4294967296 := by
  unfold hashStep
  omega

/-- **Exactness.** No intermediate value reaches 2^53, the float64 integer limit. -/
theorem hashStep_exact {h unit : Nat} (hh : h < 4294967296) (hu : unit < 65536) :
    h * 31 + unit < 9007199254740992 := by
  omega

theorem foldl_hashStep_lt (units : List Nat) (acc : Nat) (h : acc < 4294967296) :
    units.foldl hashStep acc < 4294967296 := by
  induction units generalizing acc with
  | nil => simpa using h
  | cons u us ih =>
    simp only [List.foldl_cons]
    exact ih _ (hashStep_lt acc u)

/-- The hash is always an unsigned 32-bit integer, a valid `mtimeMs`. -/
theorem hashUnits_lt (units : List Nat) : hashUnits units < 4294967296 :=
  foldl_hashStep_lt units 0 (by omega)

theorem hashUnits_snoc (units : List Nat) (u : Nat) :
    hashUnits (units ++ [u]) = hashStep (hashUnits units) u := by
  simp [hashUnits, List.foldl_append]

/-- **Edit detection.** Changing the last code unit of a document always changes its hash. -/
theorem hashUnits_last_edit_detected (units : List Nat) {a b : Nat} (ha : a < 65536)
    (hb : b < 65536) (hab : a ≠ b) : hashUnits (units ++ [a]) ≠ hashUnits (units ++ [b]) := by
  rw [hashUnits_snoc, hashUnits_snoc]
  unfold hashStep
  omega

/-- `getLanguageId`: a URI path ending in `.sol` is Solidity. -/
def isSolidityUri (path : Str) : Bool := endsWith path solSuffix

/-- `createVirtualCode` builds a `SolFile` for the Solidity language ID or a `.sol` path. -/
def createsVirtualCode (languageIsSolidity : Bool) (path : Str) : Bool :=
  languageIsSolidity || endsWith path solSuffix

/-- Every document `getLanguageId` labels as Solidity gets virtual TypeScript code. -/
theorem solidityUri_creates_virtualCode {path : Str} (h : isSolidityUri path = true)
    (languageIsSolidity : Bool) : createsVirtualCode languageIsSolidity path = true := by
  unfold isSolidityUri at h
  simp [createsVirtualCode, h]

/-! ## Non-vacuity -/

#guard hashText "".toList == 0
#guard hashText "a".toList == 97
#guard hashText "ab".toList == 97 * 31 + 98
#guard hashText "contract A {}".toList != hashText "contract B {}".toList
#guard isSolidityUri "/p/A.sol".toList == true
#guard isSolidityUri "/p/A.ts".toList == false

/-- Without a Solidity language override, the router accepts exactly the paths with the suffix. -/
theorem virtual_auto_iff (path : Str) :
    createsVirtualCode false path = true ↔ ∃ base, path = base ++ solSuffix := by
  simpa [createsVirtualCode] using endsWith_iff path solSuffix

/-- A generated declaration file is routed only by an explicit language override. -/
theorem declaration_routing (base : Str) (language : Bool) :
    createsVirtualCode language (base ++ dtsExt) = language := by
  simp [createsVirtualCode, endsWith, dtsExt, solSuffix, startsWith]

/-- Every module the build plugin compiles also gets an editor document. -/
theorem compiled_uses_editor {fs : Str → Bool} {id : Str} (h : loadInclude fs id = true)
    (language : Bool) : createsVirtualCode language id = true :=
  solidityUri_creates_virtualCode (loadInclude_requires_sol h) language

/-- Runtime sidecars suppress compilation but do not disable the editor for the source. -/
theorem sidecar_editor_split {fs : Str → Bool} {id e : Str}
    (src : isSolidityUri id = true) (he : e ∈ sidecarExts) (existsOnDisk : fs (id ++ e) = true) :
    loadInclude fs id = false ∧ createsVirtualCode false id = true :=
  ⟨loadInclude_sidecar_suppresses he existsOnDisk, solidityUri_creates_virtualCode src false⟩

end TevmBundler
