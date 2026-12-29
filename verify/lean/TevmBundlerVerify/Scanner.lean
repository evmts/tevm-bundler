/-!
# Solidity import scanner

Executable port of `scanSolidityImports` in
`packages/resolutions/src/utils/scanSolidityImports.js`. It returns the `[start, end)` source
offsets of every import path. The differential fuzzer compares these offsets with production.

Proved here: the comment skipper never moves backwards, so the scan loop makes progress.
-/

namespace TevmBundler.Scanner

/-- `isIdentifierChar`: `/[A-Za-z0-9_$]/`. -/
def isIdentChar (c : Char) : Bool := c.isAlphanum || c == '_' || c == '$'

/-- End of a line comment: the first `\n`, `\r`, or end of input at or after `e`. -/
def lineEnd (code : Array Char) : Nat → Nat → Nat
  | 0, e => e
  | fuel + 1, e =>
    if e < code.size && code[e]? != some '\n' && code[e]? != some '\r' then lineEnd code fuel (e + 1)
    else e

/-- `code.indexOf('*/', j)`. -/
def blockClose (code : Array Char) : Nat → Nat → Option Nat
  | 0, _ => none
  | fuel + 1, j =>
    if j + 1 < code.size then
      if code[j]? == some '*' && code[j + 1]? == some '/' then some j
      else blockClose code fuel (j + 1)
    else none

/-- `skipComment`: the offset just past a comment starting at `i`, or `i` if none starts there. -/
def skipComment (code : Array Char) (i : Nat) : Nat :=
  if code[i]? == some '/' then
    if code[i + 1]? == some '/' then lineEnd code code.size (i + 2)
    else if code[i + 1]? == some '*' then
      match blockClose code code.size (i + 2) with
      | some close => close + 2
      | none => max i code.size
    else i
  else i

/-- Report closure separately so an escaped final quote stays in an unfinished path. -/
def stringLoop (code : Array Char) (quote : Char) : Nat → Nat → Nat × Bool
  | 0, _ => (code.size, false)
  | fuel + 1, i =>
    if i < code.size then
      match code[i]? with
      | some c =>
        if c == '\\' then
          stringLoop code quote fuel
            (if code[i + 1]? == some '\r' && code[i + 2]? == some '\n' then i + 3 else i + 2)
        else if c == quote then (i + 1, true)
        else if c == '\n' || c == '\r' then (i, false)
        else stringLoop code quote fuel (i + 1)
      | none => (code.size, false)
    else (code.size, false)

def scanString (code : Array Char) (index : Nat) : Nat × Bool :=
  match code[index]? with
  | some quote => stringLoop code quote (code.size + 1) (index + 1)
  | none => (code.size, false)

/-- `skipString` returns just the resume offset for callers outside import statements. -/
def skipString (code : Array Char) (index : Nat) : Nat :=
  (scanString code index).1

/-- `parseImportStatement`: the path offsets of the statement, and where scanning resumes. -/
def parseLoop (code : Array Char) : Nat → Nat → Option (Nat × Nat) × Nat
  | 0, i => (none, i)
  | fuel + 1, i =>
    if i < code.size then
      let after := skipComment code i
      if after != i then parseLoop code fuel after
      else
        match code[i]? with
        | some c =>
          if c == ';' then (none, i + 1)
          else if c == '"' || c == '\'' then
            let (e, closed) := scanString code i
            let pathEnd := if closed then e - 1 else e
            (some (i + 1, pathEnd), e)
          else parseLoop code fuel (i + 1)
        | none => (none, i)
    else (none, i)

def identEnd (code : Array Char) : Nat → Nat → Nat
  | 0, i => i
  | fuel + 1, i =>
    match code[i]? with
    | some c => if isIdentChar c then identEnd code fuel (i + 1) else i
    | none => i

def importWord : List Char := ['i', 'm', 'p', 'o', 'r', 't']

def scanLoop (code : Array Char) : Nat → Nat → List (Nat × Nat) → List (Nat × Nat)
  | 0, _, acc => acc
  | fuel + 1, i, acc =>
    if i < code.size then
      let after := skipComment code i
      if after != i then scanLoop code fuel after acc
      else
        match code[i]? with
        | some c =>
          if c == '"' || c == '\'' then scanLoop code fuel (skipString code i) acc
          else if isIdentChar c then
            let e := identEnd code code.size i
            if (code.extract i e).toList == importWord then
              match parseLoop code (code.size + 1) e with
              | (some found, next) => scanLoop code fuel next (found :: acc)
              | (none, next) => scanLoop code fuel next acc
            else scanLoop code fuel e acc
          else scanLoop code fuel (i + 1) acc
        | none => acc
    else acc

/-- `scanSolidityImports`: `[start, end)` offsets of every import path, in source order. -/
def scan (code : List Char) : List (Nat × Nat) :=
  (scanLoop code.toArray (2 * code.length + 2) 0 []).reverse

theorem lineEnd_ge (code : Array Char) (fuel e : Nat) : e ≤ lineEnd code fuel e := by
  induction fuel generalizing e with
  | zero => simp [lineEnd]
  | succ n ih =>
    simp only [lineEnd]
    split
    · exact Nat.le_trans (Nat.le_succ e) (ih (e + 1))
    · exact Nat.le_refl _

theorem blockClose_ge (code : Array Char) (fuel j c : Nat) (h : blockClose code fuel j = some c) :
    j ≤ c := by
  induction fuel generalizing j with
  | zero => simp [blockClose] at h
  | succ n ih =>
    simp only [blockClose] at h
    split at h
    · split at h
      · cases h
        exact Nat.le_refl _
      · exact Nat.le_of_succ_le (ih _ h)
    · cases h

/-- **Progress.** `skipComment` never returns an offset before its argument. -/
theorem skipComment_ge (code : Array Char) (i : Nat) : i ≤ skipComment code i := by
  have h1 := lineEnd_ge code code.size (i + 2)
  have h2 : ∀ c, blockClose code code.size (i + 2) = some c → i + 2 ≤ c :=
    fun c hc => blockClose_ge code _ _ c hc
  unfold skipComment
  split
  · split
    · omega
    · split
      · split
        next close hc =>
          have h3 := h2 close hc
          omega
        next => exact Nat.le_max_left _ _
      · exact Nat.le_refl _
  · exact Nat.le_refl _

/-! ## Non-vacuity: imports in comments and strings are ignored -/

#guard scan "import \"./A.sol\";".toList == [(8, 15)]
#guard scan "// import \"./A.sol\";\nimport './B.sol';".toList == [(29, 36)]
#guard scan "/* import './A.sol'; */ string s = \"import './B.sol';\";".toList == []
#guard scan "import {A} from \"./A.sol\"; import * as B from './B.sol';".toList == [(17, 24), (47, 54)]
#guard scan "reimport \"./A.sol\";".toList == []

-- A trailing escaped quote belongs to the path. A subsequent real closer does not.
#guard scan "import \"a\\\"".toList == [(8, 11)]
#guard scan "import \"a\\\"\";".toList == [(8, 11)]
#guard scan "import 'a\\'\nimport 'b';".toList == [(8, 11), (20, 21)]

end TevmBundler.Scanner
