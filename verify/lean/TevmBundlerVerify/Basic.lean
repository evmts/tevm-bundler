/-!
# Strings as character lists

JavaScript strings are modeled as `List Char`, one `Char` per UTF-16 code unit.
The differential oracle only feeds Basic Multilingual Plane characters, so the two views agree.
-/

namespace TevmBundler

abbrev Str := List Char

theorem append_left_cancel' {α : Type} (a : List α) {b c : List α} (h : a ++ b = a ++ c) : b = c := by
  induction a with
  | nil => simpa using h
  | cons x xs ih =>
    simp only [List.cons_append, List.cons.injEq, true_and] at h
    exact ih h

theorem append_inj_left' {α : Type} {a b c d : List α} (h : a ++ b = c ++ d)
    (hl : a.length = c.length) : a = c := by
  induction a generalizing c with
  | nil =>
    cases c with
    | nil => rfl
    | cons y ys => simp at hl
  | cons x xs ih =>
    cases c with
    | nil => simp at hl
    | cons y ys =>
      simp only [List.cons_append, List.cons.injEq] at h
      have hl' : xs.length = ys.length := by simpa using hl
      rw [h.1, ih h.2 hl']

/-- `String.prototype.startsWith`. -/
def startsWith : Str → Str → Bool
  | _, [] => true
  | [], _ :: _ => false
  | c :: cs, p :: ps => c == p && startsWith cs ps

theorem startsWith_iff (s p : Str) : startsWith s p = true ↔ ∃ r, s = p ++ r := by
  induction p generalizing s with
  | nil => simp [startsWith]
  | cons p ps ih =>
    cases s with
    | nil => simp [startsWith]
    | cons c cs =>
      simp only [startsWith, Bool.and_eq_true, beq_iff_eq]
      constructor
      · intro ⟨hcp, h⟩
        obtain ⟨r, hr⟩ := (ih cs).mp h
        exact ⟨r, by simp [hcp, hr]⟩
      · intro ⟨r, hr⟩
        simp only [List.cons_append, List.cons.injEq] at hr
        exact ⟨hr.1, (ih cs).mpr ⟨r, hr.2⟩⟩

theorem startsWith_refl (s : Str) : startsWith s s = true :=
  (startsWith_iff s s).mpr ⟨[], by simp⟩

/-- Two prefixes of one string that have the same length are the same string. -/
theorem prefix_eq_of_length {s p q : Str} (hp : startsWith s p = true) (hq : startsWith s q = true)
    (hl : p.length = q.length) : p = q := by
  obtain ⟨r₁, h₁⟩ := (startsWith_iff s p).mp hp
  obtain ⟨r₂, h₂⟩ := (startsWith_iff s q).mp hq
  exact append_inj_left' (h₁.symm.trans h₂) hl

/-- `String.prototype.endsWith`. -/
def endsWith (s suf : Str) : Bool := startsWith s.reverse suf.reverse

theorem endsWith_iff (s suf : Str) : endsWith s suf = true ↔ ∃ pre, s = pre ++ suf := by
  unfold endsWith
  constructor
  · intro h
    obtain ⟨r, hr⟩ := (startsWith_iff _ _).mp h
    refine ⟨r.reverse, ?_⟩
    have h2 := congrArg List.reverse hr
    simpa using h2
  · intro ⟨pre, hpre⟩
    exact (startsWith_iff _ _).mpr ⟨pre.reverse, by simp [hpre]⟩

/-- `String.prototype.split(sep)` for a one-character separator. -/
def splitOn (sep : Char) : Str → List Str
  | [] => [[]]
  | c :: cs =>
    if c = sep then [] :: splitOn sep cs
    else
      match splitOn sep cs with
      | [] => [[c]]
      | h :: t => (c :: h) :: t

theorem splitOn_ne_nil (sep : Char) (s : Str) : splitOn sep s ≠ [] := by
  cases s with
  | nil => simp [splitOn]
  | cons c cs =>
    simp only [splitOn]
    split
    · exact List.cons_ne_nil _ _
    · split <;> exact List.cons_ne_nil _ _

/-- Splitting distributes over a separator: `(a + sep + b).split(sep)` is `a.split(sep)` then `b.split(sep)`. -/
theorem splitOn_append_sep (sep : Char) (a b : Str) :
    splitOn sep (a ++ sep :: b) = splitOn sep a ++ splitOn sep b := by
  induction a with
  | nil => simp [splitOn]
  | cons c cs ih =>
    simp only [List.cons_append, splitOn]
    by_cases hc : c = sep
    · simp [hc, ih]
    · simp only [ite_eq_right hc, ih]
      cases hsp : splitOn sep cs with
      | nil => exact absurd hsp (splitOn_ne_nil sep cs)
      | cons h t => simp

/-- `Array.prototype.join(sep)`. -/
def joinWith (sep : Char) : List Str → Str
  | [] => []
  | [s] => s
  | s :: t :: ts => s ++ sep :: joinWith sep (t :: ts)

end TevmBundler
