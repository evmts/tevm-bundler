import TevmBundlerVerify

/-!
# Differential oracle

Reads one request per line on stdin and writes one answer per line on stdout.
Fields are tab separated. Text fields are encoded as four lowercase hex digits per UTF-16
code unit. `verify/differential/lean-ts-differential.mjs` documents each request.
-/

open TevmBundler

def hexVal (c : Char) : Nat :=
  if '0' ≤ c ∧ c ≤ '9' then c.toNat - 48
  else if 'a' ≤ c ∧ c ≤ 'f' then c.toNat - 87
  else 0

def decodeHex : List Char → Str
  | a :: b :: c :: d :: rest =>
    Char.ofNat (((hexVal a * 16 + hexVal b) * 16 + hexVal c) * 16 + hexVal d) :: decodeHex rest
  | _ => []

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

def pairs : List Str → List Remap
  | k :: v :: rest => (decodeHex k, decodeHex v) :: pairs rest
  | _ => []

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
      match rest with
      | [cwd, cacheDir, hash, entry, fileName] =>
        handleCache (decodeHex cwd) (decodeHex cacheDir) (decodeHex hash) (decodeHex entry) (decodeHex fileName)
      | _ => "ERROR".toList
    else if cmd == "remap".toList then
      match rest with
      | cwd :: importer :: imp :: kvs => handleRemap (decodeHex cwd) (decodeHex importer) (decodeHex imp) (pairs kvs)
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
      | [text] => showNat (hashText (decodeHex text))
      | _ => "ERROR".toList
    else if cmd == "graph".toList then
      match rest with
      | root :: adjacency => handleGraph (parseNat root) (adjacency.map parseNatList)
      | _ => "ERROR".toList
    else "ERROR".toList
  | [] => "ERROR".toList

partial def loop (stdin stdout : IO.FS.Stream) : IO Unit := do
  let line ← stdin.getLine
  if line.isEmpty then return
  let chars := line.toList.filter (fun c => c != '\n' && c != '\r')
  stdout.putStrLn (String.ofList (handle (splitOn '\t' chars)))
  loop stdin stdout

def main : IO Unit := do
  loop (← IO.getStdin) (← IO.getStdout)
