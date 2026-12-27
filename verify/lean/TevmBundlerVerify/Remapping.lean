import TevmBundlerVerify.Path

/-!
# Remapping precedence and confinement

Model of the remapping branch of `resolveImportPath` and of `isWithinRemappingTarget` in
`packages/resolutions/src/utils/resolveImportPath.js` (AGENTS.md invariant 1).

Proved here:
- the selected remapping key is a prefix of the import and no matching key is longer
- the winning key does not depend on the order in which remappings are declared
- a resolved import path has no `.` or `..` segment
- an accepted directory-target import has the target's segments as a prefix
-/

namespace TevmBundler

/-- One remapping: `(key, value)`. -/
abbrev Remap := Str × Str

/-- Inserts into a list ordered by key length, longest first. -/
def insertByLen (kv : Remap) : List Remap → List Remap
  | [] => [kv]
  | a :: l => if a.1.length < kv.1.length then kv :: a :: l else a :: insertByLen kv l

/-- `remappingKeys.sort((a, b) => b.length - a.length)`. -/
def sortDesc (l : List Remap) : List Remap := l.foldr insertByLen []

def SortedDesc : List Remap → Prop
  | [] => True
  | a :: l => (∀ b ∈ l, b.1.length ≤ a.1.length) ∧ SortedDesc l

theorem sortedDesc_cons {a : Remap} {l : List Remap} :
    SortedDesc (a :: l) ↔ (∀ b ∈ l, b.1.length ≤ a.1.length) ∧ SortedDesc l := Iff.rfl

theorem mem_insertByLen {kv x : Remap} {l : List Remap} :
    x ∈ insertByLen kv l ↔ x = kv ∨ x ∈ l := by
  induction l with
  | nil => simp [insertByLen]
  | cons a l ih =>
    simp only [insertByLen]
    split
    · simp
    · simp only [List.mem_cons, ih]
      constructor
      · intro h
        rcases h with h | h | h
        · exact Or.inr (Or.inl h)
        · exact Or.inl h
        · exact Or.inr (Or.inr h)
      · intro h
        rcases h with h | h | h
        · exact Or.inr (Or.inl h)
        · exact Or.inl h
        · exact Or.inr (Or.inr h)

theorem sorted_insertByLen {kv : Remap} {l : List Remap} (h : SortedDesc l) :
    SortedDesc (insertByLen kv l) := by
  induction l with
  | nil => simp [insertByLen, SortedDesc]
  | cons a l ih =>
    obtain ⟨h1, h2⟩ := sortedDesc_cons.mp h
    simp only [insertByLen]
    split
    next hlt =>
      refine sortedDesc_cons.mpr ⟨fun b hb => ?_, sortedDesc_cons.mpr ⟨h1, h2⟩⟩
      rcases List.mem_cons.mp hb with hba | hb
      · rw [hba]; exact Nat.le_of_lt hlt
      · exact Nat.le_trans (h1 b hb) (Nat.le_of_lt hlt)
    next hge =>
      refine sortedDesc_cons.mpr ⟨fun b hb => ?_, ih h2⟩
      rcases mem_insertByLen.mp hb with hbk | hb
      · rw [hbk]; exact Nat.le_of_not_lt hge
      · exact h1 b hb

theorem mem_sortDesc {x : Remap} {l : List Remap} : x ∈ sortDesc l ↔ x ∈ l := by
  induction l with
  | nil => simp [sortDesc]
  | cons a l ih =>
    have h : sortDesc (a :: l) = insertByLen a (sortDesc l) := rfl
    rw [h, mem_insertByLen, ih, List.mem_cons]

theorem sorted_sortDesc (l : List Remap) : SortedDesc (sortDesc l) := by
  induction l with
  | nil => simp [sortDesc, SortedDesc]
  | cons a l ih =>
    have h : sortDesc (a :: l) = insertByLen a (sortDesc l) := rfl
    rw [h]
    exact sorted_insertByLen ih

/-- `for (const key of remappingKeys) if (importPath.startsWith(key)) ...`. -/
def findMatch (imp : Str) : List Remap → Option Remap
  | [] => none
  | a :: l => if startsWith imp a.1 then some a else findMatch imp l

/-- The remapping `resolveImportPath` applies to `imp`, if any. -/
def select (remaps : List Remap) (imp : Str) : Option Remap := findMatch imp (sortDesc remaps)

theorem findMatch_some {imp : Str} {l : List Remap} {kv : Remap} (h : findMatch imp l = some kv) :
    kv ∈ l ∧ startsWith imp kv.1 = true := by
  induction l with
  | nil => simp [findMatch] at h
  | cons a l ih =>
    simp only [findMatch] at h
    split at h
    next hm =>
      cases h
      exact ⟨by simp, hm⟩
    next hm =>
      have h' := ih h
      exact ⟨List.mem_cons_of_mem _ h'.1, h'.2⟩

theorem findMatch_longest {imp : Str} {l : List Remap} {kv : Remap} (hs : SortedDesc l)
    (h : findMatch imp l = some kv) :
    ∀ kv' ∈ l, startsWith imp kv'.1 = true → kv'.1.length ≤ kv.1.length := by
  induction l with
  | nil => simp [findMatch] at h
  | cons a l ih =>
    obtain ⟨h1, h2⟩ := sortedDesc_cons.mp hs
    simp only [findMatch] at h
    split at h
    next hm =>
      cases h
      intro kv' hk _
      rcases List.mem_cons.mp hk with hka | hk
      · rw [hka]; exact Nat.le_refl _
      · exact h1 kv' hk
    next hm =>
      intro kv' hk hm'
      rcases List.mem_cons.mp hk with hka | hk
      · rw [hka] at hm'; exact absurd hm' hm
      · exact ih h2 h kv' hk hm'

theorem findMatch_isSome {imp : Str} {l : List Remap} {kv : Remap} (hk : kv ∈ l)
    (hm : startsWith imp kv.1 = true) : (findMatch imp l).isSome = true := by
  induction l with
  | nil => cases hk
  | cons a l ih =>
    simp only [findMatch]
    split
    · rfl
    next hna =>
      rcases List.mem_cons.mp hk with hka | hk
      · rw [hka] at hm; exact absurd hm hna
      · exact ih hk

/-- The selected remapping is declared and its key is a prefix of the import. -/
theorem select_sound {remaps : List Remap} {imp : Str} {kv : Remap}
    (h : select remaps imp = some kv) : kv ∈ remaps ∧ startsWith imp kv.1 = true := by
  have h' := findMatch_some h
  exact ⟨mem_sortDesc.mp h'.1, h'.2⟩

/-- **Longest-prefix precedence.** No matching key is longer than the selected key. -/
theorem select_longest {remaps : List Remap} {imp : Str} {kv : Remap}
    (h : select remaps imp = some kv) :
    ∀ kv' ∈ remaps, startsWith imp kv'.1 = true → kv'.1.length ≤ kv.1.length :=
  fun kv' hk hm => findMatch_longest (sorted_sortDesc remaps) h kv' (mem_sortDesc.mpr hk) hm

/-- A remapping is selected whenever any key matches. -/
theorem select_complete {remaps : List Remap} {imp : Str} {kv : Remap} (hk : kv ∈ remaps)
    (hm : startsWith imp kv.1 = true) : (select remaps imp).isSome = true :=
  findMatch_isSome (mem_sortDesc.mpr hk) hm

/-- **Order independence.** Two declaration orders of the same remappings select the same key. -/
theorem select_order_independent {r₁ r₂ : List Remap} {imp : Str} {kv₁ kv₂ : Remap}
    (hperm : ∀ x, x ∈ r₁ ↔ x ∈ r₂) (h₁ : select r₁ imp = some kv₁)
    (h₂ : select r₂ imp = some kv₂) : kv₁.1 = kv₂.1 := by
  have s₁ := select_sound h₁
  have s₂ := select_sound h₂
  have l₁ := select_longest h₁ kv₂ ((hperm kv₂).mpr s₂.1) s₂.2
  have l₂ := select_longest h₂ kv₁ ((hperm kv₁).mp s₁.1) s₁.2
  exact prefix_eq_of_length s₁.2 s₂.2 (Nat.le_antisymm l₂ l₁)

/-- With one value per key, as in a JavaScript object, the whole remapping is order independent. -/
theorem select_order_independent_value {r₁ r₂ : List Remap} {imp : Str} {kv₁ kv₂ : Remap}
    (hperm : ∀ x, x ∈ r₁ ↔ x ∈ r₂)
    (hfun : ∀ x ∈ r₁, ∀ y ∈ r₁, x.1 = y.1 → x = y)
    (h₁ : select r₁ imp = some kv₁) (h₂ : select r₂ imp = some kv₂) : kv₁ = kv₂ :=
  hfun kv₁ (select_sound h₁).1 kv₂ ((hperm kv₂).mpr (select_sound h₂).1)
    (select_order_independent hperm h₁ h₂)

/-- `formatPath`: every backslash becomes `/`. -/
def formatPath (s : Str) : Str := s.map (fun c => if c = '\\' then '/' else c)

/-- `resolveFormatted(p)` as segments: backslashes become separators before resolution. -/
def resolveFormatted (cwd : List Seg) (p : Str) : List Seg := resolveSegs cwd (formatPath p)

/-- **No dot segments.** A resolved remapped or local import path never contains `..`. -/
theorem clean_resolveFormatted (cwd : List Seg) (p : Str) : Clean (resolveFormatted cwd p) :=
  clean_resolveSegs cwd (formatPath p)

def slash : Str := ['/']

def endsWithSep (s : Str) : Bool :=
  match s.reverse with
  | c :: _ => c == '/' || c == '\\'
  | [] => false

def startsWithSep : Str → Bool
  | c :: _ => c == '/' || c == '\\'
  | [] => false

/-- `rootDir` in `isWithinRemappingTarget`. -/
def rootDirOf (root : Str) : Str := if endsWith root slash then root else root ++ slash

/-- `isDirectoryTarget` in `isWithinRemappingTarget`. -/
def isDirectoryTarget (value rest : Str) : Bool := endsWithSep value || startsWithSep rest

/-- `isWithinRemappingTarget(value, rest, target)` with `root = resolveFormatted(value)`. -/
def isWithin (root target value rest : Str) : Bool :=
  target == root || startsWith target (rootDirOf root) ||
    (!isDirectoryTarget value rest && startsWith target root)

theorem startsWith_rootDirOf {root target : Str} (h : startsWith target (rootDirOf root) = true) :
    startsWith target root = true := by
  unfold rootDirOf at h
  split at h
  · exact h
  · obtain ⟨r, hr⟩ := (startsWith_iff _ _).mp h
    exact (startsWith_iff _ _).mpr ⟨slash ++ r, by simp [hr]⟩

/-- An accepted target always starts with the remapping target path. -/
theorem isWithin_prefix {root target value rest : Str} (h : isWithin root target value rest = true) :
    startsWith target root = true := by
  unfold isWithin at h
  by_cases h1 : target = root
  · rw [h1]; exact startsWith_refl root
  · by_cases h2 : startsWith target (rootDirOf root) = true
    · exact startsWith_rootDirOf h2
    · by_cases h3 : startsWith target root = true
      · exact h3
      · simp [h1, h2, h3] at h

/--
**Directory confinement.** For a directory target, an accepted import path has the target's
segments as a prefix. `/lib/foo-evil` is not inside `/lib/foo`.
-/
theorem isWithin_directory_confined {root target value rest : Str}
    (hdir : isDirectoryTarget value rest = true) (hroot : endsWith root slash = false)
    (h : isWithin root target value rest = true) :
    splitOn '/' root <+: splitOn '/' target := by
  unfold isWithin at h
  by_cases h1 : target = root
  · rw [h1]; exact ⟨[], by simp⟩
  · by_cases h2 : startsWith target (rootDirOf root) = true
    · have h2' : startsWith target (root ++ slash) = true := by
        simpa [rootDirOf, hroot] using h2
      obtain ⟨r, hr⟩ := (startsWith_iff _ _).mp h2'
      have hsplit : splitOn '/' target = splitOn '/' root ++ splitOn '/' r := by
        rw [hr]
        have h3 : root ++ slash ++ r = root ++ '/' :: r := by simp [slash]
        rw [h3]
        exact splitOn_append_sep '/' root r
      exact ⟨splitOn '/' r, hsplit.symm⟩
    · simp [h1, h2, hdir] at h

/-! ## Non-vacuity -/

private def str (s : String) : Str := s.toList

-- Longest prefix wins in either declaration order.
#guard (select [(str "@oz/", str "/a/"), (str "@oz/token/", str "/b/")] (str "@oz/token/T.sol")).map (·.2)
  == some (str "/b/")
#guard (select [(str "@oz/token/", str "/b/"), (str "@oz/", str "/a/")] (str "@oz/token/T.sol")).map (·.2)
  == some (str "/b/")
#guard (select [(str "@oz/", str "/a/")] (str "./T.sol")).isNone
-- A backslash traversal resolves outside the target and is rejected.
#guard renderAbs (resolveFormatted [] (str "/p/lib/..\\..\\etc/passwd")) == str "/etc/passwd"
#guard isWithin (str "/p/lib") (str "/etc/passwd") (str "/p/lib/") (str "..\\..\\etc/passwd") == false
#guard isWithin (str "/p/lib") (str "/p/lib/a/B.sol") (str "/p/lib/") (str "a/B.sol") == true
#guard isWithin (str "/p/lib") (str "/p/lib-evil/B.sol") (str "/p/lib/") (str "../lib-evil/B.sol") == false

/-- Falling through to ordinary resolution means that no configured prefix matched. -/
theorem select_miss_iff (rs : List Remap) (imp : Str) :
    select rs imp = none ↔ ∀ kv ∈ rs, startsWith imp kv.1 = false := by
  constructor
  · intro miss kv hk
    cases e : startsWith imp kv.1 with
    | false => rfl
    | true =>
      have someMatch := select_complete hk e
      simp [miss] at someMatch
  · intro noMatch
    cases h : select rs imp with
    | none => rfl
    | some kv =>
      obtain ⟨hk, hm⟩ := select_sound h
      simp [noMatch kv hk] at hm

/-- Appending configuration layers cannot turn a match into a miss or shorten it. -/
theorem select_extended {rs : List Remap} {imp : Str} {winner : Remap}
    (h : select rs imp = some winner) (extra : List Remap) :
    ∃ next, select (rs ++ extra) imp = some next ∧ winner.1.length ≤ next.1.length := by
  obtain ⟨hk, hm⟩ := select_sound h
  have retained := List.mem_append_left extra hk
  cases e : select (rs ++ extra) imp with
  | none => simp [(select_miss_iff _ _).mp e winner retained] at hm
  | some next => exact ⟨next, rfl, select_longest e winner retained hm⟩

/-- An appended layer containing no more specific matches leaves the winning key unchanged. -/
theorem select_preserve_key {rs extra : List Remap} {imp : Str} {winner : Remap}
    (h : select rs imp = some winner)
    (limit : ∀ kv ∈ extra, startsWith imp kv.1 = true → kv.1.length ≤ winner.1.length) :
    ∃ next, select (rs ++ extra) imp = some next ∧ next.1 = winner.1 := by
  obtain ⟨next, hn, lower⟩ := select_extended h extra
  obtain ⟨member, doesMatch⟩ := select_sound hn
  have upper : next.1.length ≤ winner.1.length := by
    rcases List.mem_append.mp member with old | added
    · exact select_longest h next old doesMatch
    · exact limit next added doesMatch
  exact ⟨next, hn, prefix_eq_of_length doesMatch (select_sound h).2 (Nat.le_antisymm upper lower)⟩

/-- A strictly more specific rule overrides an existing match even when appended last. -/
theorem select_override {rs : List Remap} {imp : Str} {winner fresh : Remap}
    (h : select rs imp = some winner) (doesMatch : startsWith imp fresh.1 = true)
    (longer : winner.1.length < fresh.1.length) :
    select (rs ++ [fresh]) imp = some fresh := by
  obtain ⟨next, hn, _⟩ := select_extended h [fresh]
  obtain ⟨member, hm⟩ := select_sound hn
  rcases List.mem_append.mp member with old | added
  · have upper := select_longest h next old hm
    have lower := select_longest hn fresh (by simp) doesMatch
    omega
  · have eq : next = fresh := by simpa using added
    exact eq ▸ hn

end TevmBundler
