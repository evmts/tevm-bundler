import TevmBundlerVerify.Basic

/-!
# POSIX path resolution

Model of `node:path` `resolve` and `relative` on POSIX. A path is a list of segments.
`normalize` removes empty and `.` segments and resolves `..` against the preceding segment,
never climbing above the root.

Production code modeled:
- `packages/bundler-cache/src/getCacheEntryDir.js` (`path.resolve`, `path.relative`, `path.join`)
- `packages/resolutions/src/utils/resolveImportPath.js` (`resolveFormatted`)
-/

namespace TevmBundler

abbrev Seg := Str

def dot : Seg := ['.']
def dotdot : Seg := ['.', '.']

/-- A segment that names a directory entry: not empty, not `.`, not `..`. -/
def Ordinary (s : Seg) : Prop := s ≠ [] ∧ s ≠ dot ∧ s ≠ dotdot

/-- A segment list with no empty, `.`, or `..` segment. -/
def Clean (l : List Seg) : Prop := ∀ s ∈ l, Ordinary s

/-- Consumes one segment. `acc` holds the resolved segments in reverse order. -/
def pushSeg (acc : List Seg) (s : Seg) : List Seg :=
  if s = [] ∨ s = dot then acc
  else if s = dotdot then acc.tail
  else s :: acc

def normalizeRev (acc : List Seg) (l : List Seg) : List Seg := l.foldl pushSeg acc

/-- `path.resolve` on the segments of an absolute path. -/
def normalize (l : List Seg) : List Seg := (normalizeRev [] l).reverse

theorem clean_nil : Clean ([] : List Seg) := by
  intro s hs
  cases hs

theorem clean_append {a b : List Seg} (ha : Clean a) (hb : Clean b) : Clean (a ++ b) := by
  intro s hs
  rcases List.mem_append.mp hs with h | h
  · exact ha s h
  · exact hb s h

theorem clean_pushSeg {acc : List Seg} {s : Seg} (h : Clean acc) : Clean (pushSeg acc s) := by
  unfold pushSeg
  by_cases h1 : s = [] ∨ s = dot
  · rw [ite_eq_left h1]
    exact h
  · rw [ite_eq_right h1]
    by_cases h2 : s = dotdot
    · rw [ite_eq_left h2]
      cases acc with
      | nil => exact h
      | cons a t => exact fun x hx => h x (List.mem_cons_of_mem _ hx)
    · rw [ite_eq_right h2]
      intro x hx
      rcases List.mem_cons.mp hx with hxs | hx
      · rw [hxs]
        exact ⟨fun e => h1 (Or.inl e), fun e => h1 (Or.inr e), h2⟩
      · exact h x hx

theorem clean_normalizeRev {acc : List Seg} (l : List Seg) (h : Clean acc) :
    Clean (normalizeRev acc l) := by
  induction l generalizing acc with
  | nil => exact h
  | cons s l ih => exact ih (clean_pushSeg h)

/-- A resolved path never contains an empty, `.`, or `..` segment. -/
theorem clean_normalize (l : List Seg) : Clean (normalize l) :=
  fun s hs => clean_normalizeRev l clean_nil s (List.mem_reverse.mp hs)

theorem pushSeg_ordinary {acc : List Seg} {s : Seg} (h : Ordinary s) : pushSeg acc s = s :: acc := by
  unfold pushSeg
  rw [ite_eq_right (fun e => e.elim h.1 h.2.1), ite_eq_right h.2.2]

theorem normalizeRev_clean {acc : List Seg} (l : List Seg) (h : Clean l) :
    normalizeRev acc l = l.reverse ++ acc := by
  induction l generalizing acc with
  | nil => rfl
  | cons s l ih =>
    have hs : Ordinary s := h s (by simp)
    have hl : Clean l := fun x hx => h x (List.mem_cons_of_mem _ hx)
    show normalizeRev (pushSeg acc s) l = _
    rw [pushSeg_ordinary hs, ih hl]
    simp

/-- Resolving an already-resolved path changes nothing. -/
theorem normalize_clean {l : List Seg} (h : Clean l) : normalize l = l := by
  unfold normalize
  rw [normalizeRev_clean l h]
  simp

theorem normalize_idem (l : List Seg) : normalize (normalize l) = normalize l :=
  normalize_clean (clean_normalize l)

/-- `path.resolve(root, rel)` is plain concatenation when neither side has dot segments. -/
theorem normalize_append_clean {a b : List Seg} (ha : Clean a) (hb : Clean b) :
    normalize (a ++ b) = a ++ b :=
  normalize_clean (clean_append ha hb)

/-- `path.isAbsolute` on POSIX. -/
def isAbs : Str → Bool
  | '/' :: _ => true
  | _ => false

/-- `path.resolve(base, p)` where `base` is an already-resolved absolute path. -/
def resolveSegs (base : List Seg) (p : Str) : List Seg :=
  if isAbs p then normalize (splitOn '/' p) else normalize (base ++ splitOn '/' p)

theorem clean_resolveSegs (base : List Seg) (p : Str) : Clean (resolveSegs base p) := by
  unfold resolveSegs
  split <;> exact clean_normalize _

/-- Renders resolved segments as an absolute POSIX path string. -/
def renderAbs (segs : List Seg) : Str := '/' :: joinWith '/' segs

/-- `path.relative(from, to)` on resolved absolute paths. -/
def relative : List Seg → List Seg → List Seg
  | [], ts => ts
  | f :: fs, [] => (f :: fs).map (fun _ => dotdot)
  | f :: fs, t :: ts =>
    if f = t then relative fs ts else (f :: fs).map (fun _ => dotdot) ++ t :: ts

theorem relative_nil (ts : List Seg) : relative [] ts = ts := by
  cases ts <;> rfl

theorem relative_cons_nil (f : Seg) (fs : List Seg) :
    relative (f :: fs) [] = dotdot :: fs.map (fun _ => dotdot) := by
  simp [relative]

theorem relative_cons_same (f : Seg) (fs ts : List Seg) :
    relative (f :: fs) (f :: ts) = relative fs ts := by
  simp [relative]

theorem relative_cons_diff {f t : Seg} (h : f ≠ t) (fs ts : List Seg) :
    relative (f :: fs) (t :: ts) = dotdot :: (fs.map (fun _ => dotdot) ++ t :: ts) := by
  simp [relative, h]

/-- A relative path that does not start with `..` is the part of `to` below `from`. -/
theorem relative_inside {cwd entry : List Seg} (h : (relative cwd entry).head? ≠ some dotdot) :
    entry = cwd ++ relative cwd entry := by
  induction cwd generalizing entry with
  | nil => rw [relative_nil]; rfl
  | cons f fs ih =>
    cases entry with
    | nil =>
      rw [relative_cons_nil] at h
      simp at h
    | cons t ts =>
      by_cases hft : f = t
      · subst hft
        rw [relative_cons_same] at h ⊢
        exact congrArg (f :: ·) (ih h)
      · rw [relative_cons_diff hft] at h
        simp at h

theorem clean_relative_inside {cwd entry : List Seg} (hc : Clean entry)
    (h : (relative cwd entry).head? ≠ some dotdot) : Clean (relative cwd entry) := by
  intro s hs
  have hmem : s ∈ cwd ++ relative cwd entry := List.mem_append_right _ hs
  rw [← relative_inside h] at hmem
  exact hc s hmem

end TevmBundler
