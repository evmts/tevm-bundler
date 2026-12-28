import TevmBundlerVerify.ImportGraph
import TevmBundlerVerify.Lsp

/-!
# Rebuilds after file and import edits

Compare two runs of the existing models. A watcher only knows the old module list.
The graph results identify changes that must be visible in that list. They concern
membership, since reordering the imports can change traversal order.
-/

namespace TevmBundler

section Sidecars

variable {f g : Str → Bool} {id : Str}

/-- A compiled source has no executable sidecar, even at the lowest priority. -/
theorem compiled_missing_runtime (h : loadInclude f id = true) :
    ∀ e ∈ sidecarExts, f (id ++ e) = false := by
  intro e he
  cases hx : f (id ++ e) with
  | false => rfl
  | true => rw [loadInclude_sidecar_suppresses he hx] at h; contradiction

/-- Removing the last runtime restores compilation for any source suffix match. -/
theorem no_runtime_compiles (src : endsWith id solSuffix = true)
    (missing : ∀ e ∈ sidecarExts, f (id ++ e) = false) : loadInclude f id = true := by
  have none : sidecarExts.any (fun e => f (id ++ e)) = false := by
    cases hx : sidecarExts.any (fun e => f (id ++ e)) with
    | false => rfl
    | true =>
      obtain ⟨e, he, present⟩ := List.any_eq_true.mp hx
      have absent := missing e he
      simp [absent] at present
  simp [loadInclude, src, none]

/-- A source skipped by the loader but opened automatically by the editor has a runtime. -/
theorem editor_only_runtime (auto : createsVirtualCode false id = true)
    (skip : loadInclude f id = false) : ∃ e ∈ sidecarExts, f (id ++ e) = true := by
  have src := (endsWith_iff id solSuffix).mpr ((virtual_auto_iff id).mp auto)
  by_cases runtime : sidecarExts.any (fun e => f (id ++ e)) = true
  · exact List.any_eq_true.mp runtime
  · simp [loadInclude, src, runtime] at skip

/-- Compilation cannot start by adding files. Only the original runtime paths matter. -/
theorem runtime_growth (keep : ∀ e ∈ sidecarExts, f (id ++ e) = true → g (id ++ e) = true)
    (compiled : loadInclude g id = true) : loadInclude f id = true := by
  apply no_runtime_compiles (loadInclude_requires_sol compiled)
  intro e he
  cases hx : f (id ++ e) with
  | false => rfl
  | true =>
    have present := keep e he hx
    rw [compiled_missing_runtime compiled e he] at present
    contradiction

/-- A change from compilation to a skip identifies a newly published runtime. -/
theorem published_runtime (before : loadInclude f id = true) (after : loadInclude g id = false) :
    ∃ e ∈ sidecarExts, f (id ++ e) = false ∧ g (id ++ e) = true := by
  obtain ⟨e, he, hg⟩ := editor_only_runtime (compiled_uses_editor before false) after
  exact ⟨e, he, compiled_missing_runtime before e he, hg⟩

/-- Arbitrary edits outside the four candidate paths preserve the loader decision. -/
theorem outside_runtime_edits (same : ∀ e ∈ sidecarExts, f (id ++ e) = g (id ++ e)) :
    loadInclude f id = loadInclude g id := by
  have forward := runtime_growth (f := f) (g := g) (id := id) (fun e he h => (same e he).symm.trans h)
  have back := runtime_growth (f := g) (g := f) (id := id) (fun e he h => (same e he).trans h)
  cases hf : loadInclude f id with
  | true => exact (back hf).symm
  | false =>
    cases hg : loadInclude g id with
    | false => rfl
    | true =>
      have impossible := forward hg
      rw [hf] at impossible
      contradiction

end Sidecars

namespace Graph

variable {a b : Nat → List Nat} {root child fa fb : Nat} {xs ys : List Nat}

/-- A watcher set covers a complete build iff it contains the entry and is closed
under each dependency of a reachable module. Extra watched files can be unrelated. -/
theorem watch_covers (ha : resolve a fa root = some xs) (watch : Nat → Prop) :
    (∀ v ∈ xs, watch v) ↔ watch root ∧ ∀ v ∈ xs, ∀ w ∈ a v, watch w := by
  constructor
  · intro cover
    exact ⟨cover root (resolve_closed ha).1,
      fun v hv w hw => cover w ((resolve_closed ha).2 v hv w hw)⟩
  · rintro ⟨entry, edges⟩ v hv
    have path := (resolve_exact ha v).mp hv
    cases path with
    | root => exact entry
    | @step u _ prev edge => exact edges u ((resolve_exact ha u).mpr prev) _ edge

/-- A new module can enter a rebuild only via an edge from a previously known
module that is still reachable. This includes edits introducing whole cycles. -/
theorem new_module_boundary (ha : resolve a fa root = some xs) (hb : resolve b fb root = some ys)
    {w : Nat} (added : w ∈ ys) (fresh : w ∉ xs) :
    ∃ u ∈ xs, u ∈ ys ∧ ∃ v ∈ b u, v ∉ a u ∧ v ∉ xs := by
  have path := (resolve_exact hb w).mp added
  clear added
  induction path with
  | root => exact False.elim (fresh (resolve_closed ha).1)
  | @step u v prev edge ih =>
    by_cases old : u ∈ xs
    · exact ⟨u, old, (resolve_exact hb u).mpr prev, v, edge,
        fun h => fresh ((resolve_closed ha).2 u old v h), fresh⟩
    · exact ih old

/-- Rechecking imports only on modules common to both runs suffices. This allows
changes in unreachable subgraphs, duplicate declarations and import order. -/
theorem common_edges_suffice (ha : resolve a fa root = some xs) (hb : resolve b fb root = some ys)
    (same : ∀ u ∈ xs, u ∈ ys → ∀ v, v ∈ a u ↔ v ∈ b u) (w : Nat) :
    w ∈ xs ↔ w ∈ ys := by
  constructor
  · intro hx
    apply Classical.byContradiction
    intro hy
    obtain ⟨u, hu, hu', v, edge, gone, _⟩ := new_module_boundary hb ha hx hy
    exact gone ((same u hu' hu v).mp edge)
  · intro hy
    apply Classical.byContradiction
    intro hx
    obtain ⟨u, hu, hu', v, edge, gone, _⟩ := new_module_boundary ha hb hy hx
    exact gone ((same u hu hu' v).mpr edge)

/-- A module in the old build remains reachable when only its own imports change. -/
theorem editing_own_imports (ha : resolve a fa root = some xs) (hb : resolve b fb root = some ys)
    (edit : ∀ v, v ≠ child → a v = b v) (old : child ∈ xs) : child ∈ ys := by
  apply Classical.byContradiction
  intro gone
  obtain ⟨u, hu, _, v, edge, lost, _⟩ := new_module_boundary hb ha old gone
  have other : u ≠ child := fun h => gone (h ▸ hu)
  exact lost (by rwa [← edit u other])

/-- Entry points in the same import cycle have the same dependency set. -/
theorem cycle_entries (ha : resolve a fa root = some xs) (hb : resolve a fb child = some ys)
    (next : child ∈ xs) (back : root ∈ ys) (v : Nat) : v ∈ xs ↔ v ∈ ys :=
  ⟨resolve_subgraph hb ha back v, resolve_subgraph ha hb next v⟩

/-- A dependency shared by two entries brings its entire transitive subtree
into both builds, so invalidating either watcher at the shared leaf is sound. -/
theorem shared_subtree (ha : resolve a fa root = some xs) (hb : resolve a fb child = some ys)
    {shared fuel : Nat} {zs : List Nat} (hs : resolve a fuel shared = some zs)
    (left : shared ∈ xs) (right : shared ∈ ys) :
    ∀ v ∈ zs, v ∈ xs ∧ v ∈ ys :=
  fun v hv => ⟨resolve_subgraph ha hs left v hv, resolve_subgraph hb hs right v hv⟩

end Graph

#guard loadInclude (fun p => p == "A.sol.d.ts".toList) "A.sol".toList
#guard !(loadInclude (fun p => p == "A.sol.cjs".toList) "A.sol".toList)
#guard Graph.resolve (fun n => if n == 0 then [1] else [0]) 8 1 == some [1, 0]
#guard Graph.resolve (fun n => if n == 0 then [1, 2] else [2]) 9 0 == some [0, 2, 1]

end TevmBundler
