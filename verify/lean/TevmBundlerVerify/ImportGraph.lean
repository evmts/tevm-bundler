/-!
# Solidity import graph traversal

Model of the worklist loop of `moduleFactory` in `packages/resolutions/src/moduleFactory.js`.
Modules are numbered. `imports n` lists the dependencies of module `n`
after identifying edges to the normalized entry with the original root number.
The stack holds pending modules with the top first. `vis` is the key order of the `modules` map.

Proved here:
- the result is exactly the set of modules reachable from the entry module
- no module appears twice
- the loop terminates on every finite graph, including cycles, diamonds, and self-imports
- the result does not depend on the fuel, so sync and async runs agree
-/

namespace TevmBundler.Graph

/-- The `while (stack.length)` loop. `none` means the fuel ran out. -/
def run (imports : Nat → List Nat) : Nat → List Nat → List Nat → Option (List Nat)
  | 0, _, _ => none
  | _ + 1, [], vis => some vis
  | fuel + 1, n :: rest, vis =>
    if n ∈ vis then run imports fuel rest vis
    else run imports fuel ((imports n).reverse ++ rest) (vis ++ [n])

/-- `moduleFactory` for entry module `root`. -/
def resolve (imports : Nat → List Nat) (fuel root : Nat) : Option (List Nat) :=
  run imports fuel [root] []

inductive Reachable (imports : Nat → List Nat) (root : Nat) : Nat → Prop
  | root : Reachable imports root root
  | step {a b : Nat} : Reachable imports root a → b ∈ imports a → Reachable imports root b

def NoDup : List Nat → Prop
  | [] => True
  | a :: l => a ∉ l ∧ NoDup l

theorem noDup_snoc {l : List Nat} {n : Nat} (h : NoDup l) (hn : n ∉ l) : NoDup (l ++ [n]) := by
  induction l with
  | nil => simp [NoDup]
  | cons a l ih =>
    have h' : a ∉ l ∧ NoDup l := h
    have hna : n ≠ a := fun e => hn (by simp [e])
    have hnl : n ∉ l := fun e => hn (List.mem_cons_of_mem _ e)
    show a ∉ l ++ [n] ∧ NoDup (l ++ [n])
    refine ⟨?_, ih h'.2 hnl⟩
    intro hm
    rcases List.mem_append.mp hm with hm | hm
    · exact h'.1 hm
    · have han : a = n := by simpa using hm
      exact hna han.symm

/-- Loop invariant of `moduleFactory`. -/
structure Inv (imports : Nat → List Nat) (root : Nat) (stack vis : List Nat) : Prop where
  closed : ∀ v ∈ vis, ∀ m ∈ imports v, m ∈ vis ∨ m ∈ stack
  nodup : NoDup vis
  sound : ∀ x, x ∈ vis ∨ x ∈ stack → Reachable imports root x
  root : root ∈ vis ∨ root ∈ stack

theorem inv_init (imports : Nat → List Nat) (root : Nat) : Inv imports root [root] [] where
  closed := fun v hv _ _ => absurd hv (by simp)
  nodup := trivial
  sound := fun x hx => by
    rcases hx with hx | hx
    · exact absurd hx (by simp)
    · have hxr : x = root := by simpa using hx
      rw [hxr]
      exact Reachable.root
  root := Or.inr (by simp)

theorem inv_skip {imports : Nat → List Nat} {root n : Nat} {rest vis : List Nat}
    (hinv : Inv imports root (n :: rest) vis) (hmem : n ∈ vis) : Inv imports root rest vis where
  closed := fun v hv m hm => by
    rcases hinv.closed v hv m hm with h1 | h1
    · exact Or.inl h1
    · rcases List.mem_cons.mp h1 with h2 | h1
      · rw [h2]; exact Or.inl hmem
      · exact Or.inr h1
  nodup := hinv.nodup
  sound := fun x hx => by
    rcases hx with hx | hx
    · exact hinv.sound x (Or.inl hx)
    · exact hinv.sound x (Or.inr (List.mem_cons_of_mem _ hx))
  root := by
    rcases hinv.root with h1 | h1
    · exact Or.inl h1
    · rcases List.mem_cons.mp h1 with h2 | h1
      · rw [h2]; exact Or.inl hmem
      · exact Or.inr h1

theorem inv_visit {imports : Nat → List Nat} {root n : Nat} {rest vis : List Nat}
    (hinv : Inv imports root (n :: rest) vis) (hmem : n ∉ vis) :
    Inv imports root ((imports n).reverse ++ rest) (vis ++ [n]) where
  closed := fun v hv m hm => by
    rcases List.mem_append.mp hv with hv | hv
    · rcases hinv.closed v hv m hm with h1 | h1
      · exact Or.inl (List.mem_append_left _ h1)
      · rcases List.mem_cons.mp h1 with h2 | h1
        · exact Or.inl (List.mem_append_right _ (by simp [h2]))
        · exact Or.inr (List.mem_append_right _ h1)
    · have hvn : v = n := by simpa using hv
      rw [hvn] at hm
      exact Or.inr (List.mem_append_left _ (List.mem_reverse.mpr hm))
  nodup := noDup_snoc hinv.nodup hmem
  sound := fun x hx => by
    have hn : Reachable imports root n := hinv.sound n (Or.inr (by simp))
    rcases hx with hx | hx
    · rcases List.mem_append.mp hx with hx | hx
      · exact hinv.sound x (Or.inl hx)
      · have hxn : x = n := by simpa using hx
        rw [hxn]
        exact hn
    · rcases List.mem_append.mp hx with hx | hx
      · exact Reachable.step hn (List.mem_reverse.mp hx)
      · exact hinv.sound x (Or.inr (List.mem_cons_of_mem _ hx))
  root := by
    rcases hinv.root with h1 | h1
    · exact Or.inl (List.mem_append_left _ h1)
    · rcases List.mem_cons.mp h1 with h2 | h1
      · exact Or.inl (List.mem_append_right _ (by simp [h2]))
      · exact Or.inr (List.mem_append_right _ h1)

theorem inv_run {imports : Nat → List Nat} {root : Nat} :
    ∀ (fuel : Nat) (stack vis out : List Nat), Inv imports root stack vis →
      run imports fuel stack vis = some out → Inv imports root [] out := by
  intro fuel
  induction fuel with
  | zero =>
    intro stack vis out _ h
    simp [run] at h
  | succ fuel ih =>
    intro stack vis out hinv h
    cases stack with
    | nil =>
      simp only [run] at h
      cases h
      exact hinv
    | cons n rest =>
      simp only [run] at h
      by_cases hmem : n ∈ vis
      · rw [ite_eq_left hmem] at h
        exact ih _ _ out (inv_skip hinv hmem) h
      · rw [ite_eq_right hmem] at h
        exact ih _ _ out (inv_visit hinv hmem) h

/-- The entry module is resolved, and every import of a resolved module is resolved. -/
theorem resolve_closed {imports : Nat → List Nat} {fuel root : Nat} {out : List Nat}
    (h : resolve imports fuel root = some out) :
    root ∈ out ∧ ∀ v ∈ out, ∀ m ∈ imports v, m ∈ out := by
  have inv := inv_run fuel _ _ out (inv_init imports root) h
  refine ⟨?_, ?_⟩
  · rcases inv.root with h1 | h1
    · exact h1
    · exact absurd h1 (by simp)
  · intro v hv m hm
    rcases inv.closed v hv m hm with h1 | h1
    · exact h1
    · exact absurd h1 (by simp)

/-- **Exactness.** The resolved modules are exactly the modules reachable from the entry module. -/
theorem resolve_exact {imports : Nat → List Nat} {fuel root : Nat} {out : List Nat}
    (h : resolve imports fuel root = some out) (v : Nat) : v ∈ out ↔ Reachable imports root v := by
  constructor
  · intro hv
    exact (inv_run fuel _ _ out (inv_init imports root) h).sound v (Or.inl hv)
  · intro hr
    induction hr with
    | root => exact (resolve_closed h).1
    | step _ hb ih => exact (resolve_closed h).2 _ ih _ hb

/-- No module is compiled twice. -/
theorem resolve_nodup {imports : Nat → List Nat} {fuel root : Nat} {out : List Nat}
    (h : resolve imports fuel root = some out) : NoDup out :=
  (inv_run fuel _ _ out (inv_init imports root) h).nodup

/-- **Determinism.** The result does not depend on how many steps the driver allows. -/
theorem run_deterministic {imports : Nat → List Nat} :
    ∀ (f₁ f₂ : Nat) (stack vis o₁ o₂ : List Nat),
      run imports f₁ stack vis = some o₁ → run imports f₂ stack vis = some o₂ → o₁ = o₂ := by
  intro f₁
  induction f₁ with
  | zero =>
    intro f₂ stack vis o₁ o₂ h
    simp [run] at h
  | succ f₁ ih =>
    intro f₂ stack vis o₁ o₂ h₁ h₂
    cases f₂ with
    | zero => simp [run] at h₂
    | succ f₂ =>
      cases stack with
      | nil =>
        simp only [run] at h₁ h₂
        cases h₁
        cases h₂
        rfl
      | cons n rest =>
        simp only [run] at h₁ h₂
        by_cases hm : n ∈ vis
        · rw [ite_eq_left hm] at h₁ h₂
          exact ih _ _ _ _ _ h₁ h₂
        · rw [ite_eq_right hm] at h₁ h₂
          exact ih _ _ _ _ _ h₁ h₂

/-- Remaining work: unvisited modules of the universe `us`, each weighted by its import count. -/
def weight (imports : Nat → List Nat) (vis : List Nat) : List Nat → Nat
  | [] => 0
  | u :: us => (if u ∈ vis then 0 else (imports u).length + 2) + weight imports vis us

theorem weight_snoc_le (imports : Nat → List Nat) (vis : List Nat) (n : Nat) (us : List Nat) :
    weight imports (vis ++ [n]) us ≤ weight imports vis us := by
  induction us with
  | nil => simp [weight]
  | cons u us ih =>
    simp only [weight]
    by_cases h1 : u ∈ vis
    · have h2 : u ∈ vis ++ [n] := List.mem_append_left _ h1
      rw [ite_eq_left h1, ite_eq_left h2]
      omega
    · by_cases h2 : u ∈ vis ++ [n]
      · rw [ite_eq_right h1, ite_eq_left h2]
        omega
      · rw [ite_eq_right h1, ite_eq_right h2]
        omega

theorem weight_visit (imports : Nat → List Nat) (vis : List Nat) (n : Nat) (us : List Nat)
    (hn : n ∈ us) (hv : n ∉ vis) :
    weight imports (vis ++ [n]) us + (imports n).length + 2 ≤ weight imports vis us := by
  induction us with
  | nil => cases hn
  | cons u us ih =>
    simp only [weight]
    by_cases hu : u = n
    · rw [hu]
      have h2 : n ∈ vis ++ [n] := by simp
      have h3 := weight_snoc_le imports vis n us
      rw [ite_eq_right hv, ite_eq_left h2]
      omega
    · have hn' : n ∈ us := by
        rcases List.mem_cons.mp hn with h | h
        · exact absurd h.symm hu
        · exact h
      have h3 := ih hn'
      by_cases h1 : u ∈ vis
      · have h2 : u ∈ vis ++ [n] := List.mem_append_left _ h1
        rw [ite_eq_left h1, ite_eq_left h2]
        omega
      · have h2 : u ∉ vis ++ [n] := by
          intro hc
          rcases List.mem_append.mp hc with hc | hc
          · exact h1 hc
          · exact hu (by simpa using hc)
        rw [ite_eq_right h1, ite_eq_right h2]
        omega

theorem run_terminates {imports : Nat → List Nat} (us : List Nat)
    (hclosed : ∀ u ∈ us, ∀ m ∈ imports u, m ∈ us) :
    ∀ (fuel : Nat) (stack vis : List Nat), (∀ x ∈ stack, x ∈ us) →
      stack.length + weight imports vis us < fuel → (run imports fuel stack vis).isSome = true := by
  intro fuel
  induction fuel with
  | zero =>
    intro stack vis _ h
    omega
  | succ fuel ih =>
    intro stack vis hs h
    cases stack with
    | nil => simp [run]
    | cons n rest =>
      simp only [run]
      have hnU : n ∈ us := hs n (by simp)
      have hrest : ∀ x ∈ rest, x ∈ us := fun x hx => hs x (List.mem_cons_of_mem _ hx)
      simp only [List.length_cons] at h
      by_cases hm : n ∈ vis
      · rw [ite_eq_left hm]
        apply ih _ _ hrest
        omega
      · rw [ite_eq_right hm]
        apply ih
        · intro x hx
          rcases List.mem_append.mp hx with hx | hx
          · exact hclosed n hnU x (List.mem_reverse.mp hx)
          · exact hrest x hx
        · have h3 := weight_visit imports vis n us hnU hm
          simp only [List.length_append, List.length_reverse]
          omega

/--
**Termination.** On a finite import graph the traversal finishes within
`2 + Σ (imports + 2)` steps, whatever cycles the graph contains.
-/
theorem resolve_terminates {imports : Nat → List Nat} (us : List Nat) (root : Nat)
    (hroot : root ∈ us) (hclosed : ∀ u ∈ us, ∀ m ∈ imports u, m ∈ us) :
    (resolve imports (weight imports [] us + 2) root).isSome = true := by
  apply run_terminates us hclosed
  · intro x hx
    have hxr : x = root := by simpa using hx
    rw [hxr]
    exact hroot
  · simp only [List.length_cons, List.length_nil]
    omega

/-! ## Non-vacuity: cycles, diamonds, and self-imports resolve -/

private def adj (g : List (List Nat)) (n : Nat) : List Nat := g.getD n []

-- 0 → 1 → 2 → 0 cycle.
#guard resolve (adj [[1], [2], [0]]) 16 0 == some [0, 1, 2]
-- Diamond 0 → {1, 2} → 3: the last import is visited first, as with `stack.pop()`.
#guard resolve (adj [[1, 2], [3], [3], []]) 16 0 == some [0, 2, 3, 1]
-- Self-import.
#guard resolve (adj [[0]]) 16 0 == some [0]
-- Fuel exhaustion is reported, never a truncated result.
#guard resolve (adj [[1], [2], [0]]) 2 0 == none

/-- **Finite-graph resolution.** With the computed fuel, resolution succeeds and returns exactly the reachable modules. -/
theorem resolve_finite_exact {imports : Nat → List Nat} (us : List Nat) (root : Nat)
    (hroot : root ∈ us) (hclosed : ∀ u ∈ us, ∀ m ∈ imports u, m ∈ us) :
    ∃ out, resolve imports (weight imports [] us + 2) root = some out ∧
      (∀ v, v ∈ out ↔ Reachable imports root v) ∧ NoDup out := by
  have hsuccess : (resolve imports (weight imports [] us + 2) root).isSome = true :=
    resolve_terminates us root hroot hclosed
  cases hresolve : resolve imports (weight imports [] us + 2) root with
  | none => simp [hresolve] at hsuccess
  | some out =>
    refine ⟨out, rfl, ?_, resolve_nodup hresolve⟩
    intro v
    exact resolve_exact hresolve v

/-- Adding dependencies can extend the closure but cannot evict an old dependency.
Only edges out of modules in the old result matter. -/
theorem resolve_grows {a b : Nat → List Nat} {root fa fb : Nat} {xs ys : List Nat}
    (ha : resolve a fa root = some xs) (hb : resolve b fb root = some ys)
    (edges : ∀ v ∈ xs, ∀ w ∈ a v, w ∈ b v) :
    ∀ w ∈ xs, w ∈ ys := by
  intro w hw
  have path := (resolve_exact ha w).mp hw
  clear hw
  induction path with
  | root => exact (resolve_closed hb).1
  | @step u v prev edge ih =>
    exact (resolve_closed hb).2 u ih v (edges u ((resolve_exact ha u).mpr prev) v edge)

/-- Import order and repeated declarations can change traversal order, never membership. -/
theorem resolve_same_edges {a b : Nat → List Nat} {root fa fb : Nat} {xs ys : List Nat}
    (ha : resolve a fa root = some xs) (hb : resolve b fb root = some ys)
    (edges : ∀ v w, w ∈ a v ↔ w ∈ b v) (w : Nat) :
    w ∈ xs ↔ w ∈ ys := by
  exact ⟨resolve_grows ha hb (fun v _ m => (edges v m).mp) w,
    resolve_grows hb ha (fun v _ m => (edges v m).mpr) w⟩

/-- Rebuilding after edits outside the old closure cannot pull any new modules into it. -/
theorem resolve_unrelated_edit {a b : Nat → List Nat} {root fa fb : Nat} {xs ys : List Nat}
    (ha : resolve a fa root = some xs) (hb : resolve b fb root = some ys)
    (same : ∀ v ∈ xs, a v = b v) (w : Nat) :
    w ∈ xs ↔ w ∈ ys := by
  constructor
  · exact resolve_grows ha hb (fun v hv m h => by rwa [← same v hv]) w
  · intro hw
    have path := (resolve_exact hb w).mp hw
    clear hw
    induction path with
    | root => exact (resolve_closed ha).1
    | @step u v _ edge ih =>
      exact (resolve_closed ha).2 u ih v (by rwa [same u ih])

/-- Resolving an imported file as its own entry never reaches outside the parent's build. -/
theorem resolve_subgraph {a : Nat → List Nat} {root child fa fb : Nat} {xs ys : List Nat}
    (ha : resolve a fa root = some xs) (hb : resolve a fb child = some ys)
    (h : child ∈ xs) : ∀ w ∈ ys, w ∈ xs := by
  intro w hw
  have path := (resolve_exact hb w).mp hw
  clear hw
  induction path with
  | root => exact h
  | @step u v _ edge ih => exact (resolve_closed ha).2 u ih v edge

end TevmBundler.Graph
