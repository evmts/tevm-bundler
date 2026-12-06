import TevmBundlerVerify.Path

/-!
# Cache path confinement and injectivity

Model of `getCacheEntryDir` in `packages/bundler-cache/src/getCacheEntryDir.js`, the single
function behind `getArtifactsPath` and `getMetadataPath`.

Proved here:
- every cache directory and file stays inside `cacheRoot` (AGENTS.md invariant 2)
- a module outside `cwd` lands under `__external__`, and a module inside `cwd` never does
- two different resolved module paths never share a cache directory

The injectivity proof failed for the code before `escapeReservedFirstSegment` existed:
`<cwd>/__external__/lib/T.sol` and `/lib/T.sol` both mapped to `<cacheRoot>/__external__/lib/T.sol`.
-/

namespace TevmBundler

def external : Seg := ['_', '_', 'e', 'x', 't', 'e', 'r', 'n', 'a', 'l', '_', '_']
def projects : Seg := ['_', '_', 'p', 'r', 'o', 'j', 'e', 'c', 't', 's', '_', '_']

/-- The regular expression `/^_*__external__$/`. -/
def isReserved : Seg → Bool
  | [] => false
  | c :: cs => (c :: cs) == external || (c == '_' && isReserved cs)

/-- `escapeReservedFirstSegment` applied to one segment. -/
def escapeSeg (s : Seg) : Seg := if isReserved s then '_' :: s else s

def escapeFirst : List Seg → List Seg
  | [] => []
  | s :: r => escapeSeg s :: r

/-- `normalizedEntryModuleId`: the cache-relative location of a resolved entry path. -/
def normalizedId (cwd entry : List Seg) : List Seg :=
  if (relative cwd entry).head? = some dotdot then external :: entry
  else escapeFirst (relative cwd entry)

/-- `getCacheEntryDir`: `path.resolve(cacheRoot, normalizedEntryModuleId)`. -/
def entryDir (cacheRoot cwd entry : List Seg) : List Seg :=
  normalize (cacheRoot ++ normalizedId cwd entry)

/-- `path.join(dir, fileName)` for `contract.mjs`, `contract.d.ts`, `artifacts.json`, `metadata.json`. -/
def filePath (cacheRoot cwd entry : List Seg) (fileName : Seg) : List Seg :=
  entryDir cacheRoot cwd entry ++ [fileName]

/-- `cacheRoot` for a relative or an absolute `cacheDir`. `hash` is `cacheHash(cwd).slice(0, 16)`. -/
def cacheRoot (cwd : List Seg) (cacheDir : Str) (hash : Seg) : List Seg :=
  if isAbs cacheDir then normalize (splitOn '/' cacheDir) ++ [projects, hash]
  else normalize (cwd ++ splitOn '/' cacheDir)

theorem ordinary_external : Ordinary external := by
  refine ⟨?_, ?_, ?_⟩ <;> decide

theorem ordinary_projects : Ordinary projects := by
  refine ⟨?_, ?_, ?_⟩ <;> decide

theorem clean_cacheRoot (cwd : List Seg) (cacheDir : Str) {hash : Seg} (hh : Ordinary hash) :
    Clean (cacheRoot cwd cacheDir hash) := by
  unfold cacheRoot
  split
  · refine clean_append (clean_normalize _) ?_
    intro s hs
    rcases List.mem_cons.mp hs with h | hs
    · rw [h]; exact ordinary_projects
    · rcases List.mem_cons.mp hs with h | hs
      · rw [h]; exact hh
      · cases hs
  · exact clean_normalize _

theorem isReserved_cons_underscore {s : Seg} (h : isReserved s = true) :
    isReserved ('_' :: s) = true := by
  simp [isReserved, h]

/-- An escaped segment is never the `__external__` namespace. -/
theorem escapeSeg_ne_external (s : Seg) : escapeSeg s ≠ external := by
  unfold escapeSeg
  by_cases h : isReserved s = true
  · rw [ite_eq_left h]
    intro hc
    have hs : s = external.tail := by rw [← hc]; rfl
    subst hs
    exact absurd h (by decide)
  · rw [ite_eq_right h]
    intro hc
    rw [hc] at h
    exact h (by decide)

theorem escapeSeg_injective {a b : Seg} (h : escapeSeg a = escapeSeg b) : a = b := by
  unfold escapeSeg at h
  by_cases ha : isReserved a = true <;> by_cases hb : isReserved b = true
  · rw [ite_eq_left ha, ite_eq_left hb] at h
    exact (List.cons.inj h).2
  · rw [ite_eq_left ha, ite_eq_right hb] at h
    exact absurd (by rw [← h]; exact isReserved_cons_underscore ha) hb
  · rw [ite_eq_right ha, ite_eq_left hb] at h
    exact absurd (by rw [h]; exact isReserved_cons_underscore hb) ha
  · rw [ite_eq_right ha, ite_eq_right hb] at h
    exact h

theorem ordinary_escapeSeg {s : Seg} (h : Ordinary s) : Ordinary (escapeSeg s) := by
  unfold escapeSeg
  by_cases hr : isReserved s = true
  · rw [ite_eq_left hr]
    refine ⟨by simp, ?_, ?_⟩
    · intro hc; simp [dot] at hc
    · intro hc; simp [dotdot] at hc
  · rw [ite_eq_right hr]
    exact h

theorem clean_escapeFirst {l : List Seg} (h : Clean l) : Clean (escapeFirst l) := by
  cases l with
  | nil => exact h
  | cons s r =>
    intro x hx
    have hx' : x ∈ escapeSeg s :: r := hx
    rcases List.mem_cons.mp hx' with hxs | hx'
    · rw [hxs]
      exact ordinary_escapeSeg (h s (by simp))
    · exact h x (List.mem_cons_of_mem _ hx')

theorem escapeFirst_ne_external_cons (l t : List Seg) : escapeFirst l ≠ external :: t := by
  cases l with
  | nil => intro h; simp [escapeFirst] at h
  | cons s r =>
    intro h
    have h' : escapeSeg s :: r = external :: t := h
    exact escapeSeg_ne_external s (List.cons.inj h').1

theorem escapeFirst_injective {a b : List Seg} (h : escapeFirst a = escapeFirst b) : a = b := by
  cases a with
  | nil =>
    cases b with
    | nil => rfl
    | cons s r => simp [escapeFirst] at h
  | cons s r =>
    cases b with
    | nil => simp [escapeFirst] at h
    | cons s' r' =>
      have h' : escapeSeg s :: r = escapeSeg s' :: r' := h
      obtain ⟨h1, h2⟩ := List.cons.inj h'
      rw [escapeSeg_injective h1, h2]

theorem clean_normalizedId {cwd entry : List Seg} (hc : Clean entry) :
    Clean (normalizedId cwd entry) := by
  unfold normalizedId
  by_cases h : (relative cwd entry).head? = some dotdot
  · rw [ite_eq_left h]
    intro x hx
    rcases List.mem_cons.mp hx with hxe | hx
    · rw [hxe]; exact ordinary_external
    · exact hc x hx
  · rw [ite_eq_right h]
    exact clean_escapeFirst (clean_relative_inside hc h)

/-- No `..` survives into the cache-relative path, so `path.resolve` is concatenation. -/
theorem entryDir_eq {cacheRoot cwd entry : List Seg} (hr : Clean cacheRoot) (he : Clean entry) :
    entryDir cacheRoot cwd entry = cacheRoot ++ normalizedId cwd entry :=
  normalize_append_clean hr (clean_normalizedId he)

/-- **Confinement.** The cache directory of every module ID is inside `cacheRoot`. -/
theorem entryDir_confined {cacheRoot cwd entry : List Seg} (hr : Clean cacheRoot)
    (he : Clean entry) : cacheRoot <+: entryDir cacheRoot cwd entry := by
  rw [entryDir_eq hr he]
  exact ⟨normalizedId cwd entry, rfl⟩

/-- **Confinement.** Every cache file is inside `cacheRoot`. -/
theorem filePath_confined {cacheRoot cwd entry : List Seg} (fileName : Seg) (hr : Clean cacheRoot)
    (he : Clean entry) : cacheRoot <+: filePath cacheRoot cwd entry fileName := by
  unfold filePath
  rw [entryDir_eq hr he]
  exact ⟨normalizedId cwd entry ++ [fileName], by simp⟩

/-- Artifact and metadata files of one module share one directory. -/
theorem filePath_parent (cacheRoot cwd entry : List Seg) (fileName : Seg) :
    (filePath cacheRoot cwd entry fileName).dropLast = entryDir cacheRoot cwd entry := by
  simp [filePath]

/-- A module outside `cwd` is stored under `<cacheRoot>/__external__/`. -/
theorem entryDir_external {cacheRoot cwd entry : List Seg} (hr : Clean cacheRoot)
    (he : Clean entry) (hout : (relative cwd entry).head? = some dotdot) :
    cacheRoot ++ [external] <+: entryDir cacheRoot cwd entry := by
  rw [entryDir_eq hr he]
  unfold normalizedId
  rw [ite_eq_left hout]
  exact ⟨entry, by simp⟩

/-- A module inside `cwd` is never stored under `<cacheRoot>/__external__/`. -/
theorem entryDir_internal_not_external {cacheRoot cwd entry : List Seg} (hr : Clean cacheRoot)
    (he : Clean entry) (hin : (relative cwd entry).head? ≠ some dotdot) :
    ¬ (cacheRoot ++ [external] <+: entryDir cacheRoot cwd entry) := by
  rw [entryDir_eq hr he]
  unfold normalizedId
  rw [ite_eq_right hin]
  intro ⟨t, ht⟩
  have h2 : external :: t = escapeFirst (relative cwd entry) := by
    apply append_left_cancel' cacheRoot
    simpa using ht
  exact escapeFirst_ne_external_cons _ _ h2.symm

theorem normalizedId_injective {cwd e₁ e₂ : List Seg}
    (h : normalizedId cwd e₁ = normalizedId cwd e₂) : e₁ = e₂ := by
  unfold normalizedId at h
  by_cases h₁ : (relative cwd e₁).head? = some dotdot <;>
    by_cases h₂ : (relative cwd e₂).head? = some dotdot
  · rw [ite_eq_left h₁, ite_eq_left h₂] at h
    exact (List.cons.inj h).2
  · rw [ite_eq_left h₁, ite_eq_right h₂] at h
    exact absurd h.symm (escapeFirst_ne_external_cons _ _)
  · rw [ite_eq_right h₁, ite_eq_left h₂] at h
    exact absurd h (escapeFirst_ne_external_cons _ _)
  · rw [ite_eq_right h₁, ite_eq_right h₂] at h
    have hrel := escapeFirst_injective h
    calc e₁ = cwd ++ relative cwd e₁ := relative_inside h₁
      _ = cwd ++ relative cwd e₂ := by rw [hrel]
      _ = e₂ := (relative_inside h₂).symm

/-- **Injectivity.** Two different resolved module paths never share a cache directory. -/
theorem entryDir_injective {cacheRoot cwd e₁ e₂ : List Seg} (hr : Clean cacheRoot)
    (h₁ : Clean e₁) (h₂ : Clean e₂)
    (h : entryDir cacheRoot cwd e₁ = entryDir cacheRoot cwd e₂) : e₁ = e₂ := by
  rw [entryDir_eq hr h₁, entryDir_eq hr h₂] at h
  exact normalizedId_injective (append_left_cancel' cacheRoot h)

/-! ## Non-vacuity: the model computes the documented layout -/

private def seg (s : String) : Seg := s.toList

-- Inside `cwd`: `<cacheRoot>/<relative path>`.
#guard entryDir [seg "w", seg ".tevm"] [seg "w"] [seg "w", seg "src", seg "A.sol"]
  == [seg "w", seg ".tevm", seg "src", seg "A.sol"]
-- Outside `cwd`: `<cacheRoot>/__external__/<absolute path>`.
#guard entryDir [seg "w", seg ".tevm"] [seg "w"] [seg "lib", seg "A.sol"]
  == [seg "w", seg ".tevm", seg "__external__", seg "lib", seg "A.sol"]
-- The former collision: an in-workspace `__external__` directory is escaped.
#guard entryDir [seg "w", seg ".tevm"] [seg "w"] [seg "w", seg "__external__", seg "lib", seg "A.sol"]
  == [seg "w", seg ".tevm", seg "___external__", seg "lib", seg "A.sol"]
#guard normalize [seg "a", seg "..", seg "..", seg "b", seg ".", seg "", seg "c"] == [seg "b", seg "c"]
#guard relative [seg "a", seg "b"] [seg "a", seg "c", seg "d"] == [seg "..", seg "c", seg "d"]

end TevmBundler
