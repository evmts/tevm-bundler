import TevmBundlerVerify

/-!
# Differential oracle

Reads one request per line on stdin and writes one answer per line on stdout.
Fields are tab separated. Text fields are encoded as four lowercase hex digits per UTF-16
code unit. `verify/differential/lean-ts-differential.mjs` documents each request.

`hash` accepts every code unit. `cache` and `remap` answer `ERROR` when a field contains a
surrogate, which `Char` cannot represent. `scan` and `sol` read a surrogate as NUL, which
does not change their answers. `remap` also answers `ERROR` for a key without a value.
-/

open TevmBundler

def hexVal (c : Char) : Nat :=
  if '0' ≤ c ∧ c ≤ '9' then c.toNat - 48
  else if 'a' ≤ c ∧ c ≤ 'f' then c.toNat - 87
  else 0

/-- UTF-16 code units of an encoded text field. -/
def decodeUnits : List Char → List Nat
  | a :: b :: c :: d :: rest =>
    (((hexVal a * 16 + hexVal b) * 16 + hexVal c) * 16 + hexVal d) :: decodeUnits rest
  | _ => []

/-- Code units as characters. A surrogate becomes NUL. -/
def decodeHex (s : List Char) : Str := (decodeUnits s).map Char.ofNat

/-- Code units as characters, or `none` if one is a surrogate. -/
def decodeText (s : List Char) : Option Str :=
  let units := decodeUnits s
  if units.any (fun n => 55296 ≤ n && n ≤ 57343) then none else some (units.map Char.ofNat)

def hexDigit (n : Nat) : Char := if n < 10 then Char.ofNat (48 + n) else Char.ofNat (87 + n)

def encodeHex : Str → List Char
  | [] => []
  | c :: cs =>
    let n := c.toNat
    hexDigit (n / 4096 % 16) :: hexDigit (n / 256 % 16) :: hexDigit (n / 16 % 16) ::
      hexDigit (n % 16) :: encodeHex cs

def parseNat (s : List Char) : Nat := s.foldl (fun acc c => acc * 10 + (c.toNat - 48)) 0

def showNat (n : Nat) : List Char := (toString n).toList

def parseNatList (s : List Char) : List Nat :=
  if s.isEmpty then [] else (splitOn ',' s).map parseNat

/-- Groups decoded fields into remappings, or `none` if the last key has no value. -/
def pairs : List Str → Option (List Remap)
  | [] => some []
  | [_] => none
  | k :: v :: rest => (pairs rest).map ((k, v) :: ·)

def tab : List Char := ['\t']

/-- `cache cwd cacheDir hash16 entryModuleId fileName` → `dir path`. -/
def handleCache (cwd cacheDir hash entry fileName : Str) : List Char :=
  let cwdSegs := resolveSegs [] cwd
  let root := cacheRoot cwdSegs cacheDir hash
  let entrySegs := resolveSegs cwdSegs entry
  let dir := entryDir root cwdSegs entrySegs
  encodeHex (renderAbs dir) ++ tab ++ encodeHex (renderAbs (dir ++ [fileName]))

/-- `remap cwd importerPath importPath (key value)*` → `OK target | ESCAPE | LOCAL target | NODE`. -/
def handleRemap (cwd importer imp : Str) (remaps : List Remap) : List Char :=
  let cwdSegs := resolveSegs [] cwd
  let render := fun (p : Str) => formatPath (renderAbs (resolveFormatted cwdSegs p))
  match select remaps imp with
  | some (key, value) =>
    let rest := imp.drop key.length
    let target := render (value ++ rest)
    if isWithin (render value) target value rest then "OK".toList ++ tab ++ encodeHex target
    else "ESCAPE".toList
  | none =>
    let normalized := formatPath imp
    if startsWith normalized ['.', '/'] || startsWith normalized ['.', '.', '/'] then
      let dirSegs := (resolveSegs cwdSegs importer).dropLast
      "LOCAL".toList ++ tab ++ encodeHex (formatPath (renderAbs (resolveFormatted dirSegs imp)))
    else "NODE".toList

def showPairs : List (Nat × Nat) → List Char
  | [] => []
  | [(a, b)] => showNat a ++ [','] ++ showNat b
  | (a, b) :: rest => showNat a ++ [','] ++ showNat b ++ [';'] ++ showPairs rest

def showNats : List Nat → List Char
  | [] => []
  | [a] => showNat a
  | a :: rest => showNat a ++ [','] ++ showNats rest

/-- `graph root adjacency*` → visit order, or `FUEL`. -/
def handleGraph (root : Nat) (adjacency : List (List Nat)) : List Char :=
  let imports := fun n => adjacency.getD n []
  let nodes := List.range adjacency.length
  match Graph.resolve imports (Graph.weight imports [] nodes + 2) root with
  | some order => showNats order
  | none => "FUEL".toList

def handle (fields : List Str) : List Char :=
  match fields with
  | cmd :: rest =>
    if cmd == "cache".toList then
      match rest.mapM decodeText with
      | some [cwd, cacheDir, hash, entry, fileName] => handleCache cwd cacheDir hash entry fileName
      | _ => "ERROR".toList
    else if cmd == "remap".toList then
      match rest.mapM decodeText with
      | some (cwd :: importer :: imp :: kvs) =>
        ((pairs kvs).map (handleRemap cwd importer imp)).getD "ERROR".toList
      | _ => "ERROR".toList
    else if cmd == "scan".toList then
      match rest with
      | [code] => showPairs (Scanner.scan (decodeHex code))
      | _ => "ERROR".toList
    else if cmd == "sol".toList then
      match rest with
      | [name] => if isSolidity (decodeHex name) then ['1'] else ['0']
      | _ => "ERROR".toList
    else if cmd == "hash".toList then
      match rest with
      | [text] => showNat (hashUnits (decodeUnits text))
      | _ => "ERROR".toList
    else if cmd == "graph".toList then
      match rest with
      | root :: adjacency => handleGraph (parseNat root) (adjacency.map parseNatList)
      | _ => "ERROR".toList
    else "ERROR".toList
  | [] => "ERROR".toList

/-! ## Protocol regression checks -/

private def hex (s : String) : String := String.ofList (encodeHex s.toList)

private def request (cmd : String) (fields : List String) : String :=
  fields.foldl (fun acc f => acc ++ "\t" ++ hex f) cmd

private def answer (line : String) : String := String.ofList (handle (splitOn '\t' line.toList))

-- `hash` models surrogate code units.
#guard answer "hash\td83dde00" == "1772899"
#guard answer "hash\t0061" == "97"
-- `cache` and `remap` reject surrogates.
#guard answer (request "cache" ["/w", ".tevm", "0123456789abcdef", "/w/A.sol", "contract.mjs"])
  == hex "/w/.tevm/A.sol" ++ "\t" ++ hex "/w/.tevm/A.sol/contract.mjs"
#guard answer (request "cache" ["/w", ".tevm", "0123456789abcdef", "/w/A.sol"] ++ "\td83d") == "ERROR"
#guard answer (request "remap" ["/w", "/w/A.sol", "@x/B.sol"] ++ "\td83d\t002f") == "ERROR"
-- A surrogate does not shift `scan` offsets.
#guard answer ("scan\t" ++ hex "//" ++ "d83dde00" ++ hex "\nimport './A.sol';") == "13,20"
-- `remap` takes complete key and value pairs.
#guard answer (request "remap" ["/w", "/w/A.sol", "@x/B.sol"]) == "NODE"
#guard answer (request "remap" ["/w", "/w/A.sol", "@x/B.sol", "@x/"]) == "ERROR"
#guard answer (request "remap" ["/w", "/w/A.sol", "@x/B.sol", "@x/", "/lib/"]) == request "OK" ["/lib/B.sol"]

partial def loop (stdin stdout : IO.FS.Stream) : IO Unit := do
  let line ← stdin.getLine
  if line.isEmpty then return
  let chars := line.toList.filter (fun c => c != '\n' && c != '\r')
  stdout.putStrLn (String.ofList (handle (splitOn '\t' chars)))
  loop stdin stdout

def main : IO Unit := do
  loop (← IO.getStdin) (← IO.getStdout)
