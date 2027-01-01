# Report: what 64-bit Windows developers need from `resolutions-rs-win32-x64-msvc`

Base commit: `d967a8fc2cb4131ea44c42ede222133ba9324f7b`. Measured on 2026-12-25.

## Decision

**EXPERIMENT.** Do not switch yet. The listing resolver answers "did anything change?" for a 107-file project with 36
file-system opens. The current TypeScript cache check needs 2,080. No Windows timing exists yet, and one property of
NTFS has to be confirmed on a real volume first.

These thresholds were written down before the final timing run. On a Windows 11 x64 machine with security software in
its default state, run `bench.mjs --runs 30 --packages <repo>\packages` on the 40-entry project:

- **SWITCH** if all of these hold: `listing: warm` takes at most half the in-process median of `improved: any run`, it
  is at least 50 ms faster than `typescript: bundler cache is warm`, and `staleness.mjs` exits with 0 on NTFS and on ReFS.
- **STAY** if any of them fails. Then bring the fixes of the `improved` design into the current crate and stop here.

A third threshold was a guard for this Linux machine: `listing: warm` must not be slower than `improved: any run` with
40 entries. It passed, with 4.1 ms against 8.9 ms.

Most of the gain does not need a new design. On Linux, `improved` resolves all 40 graphs from nothing in 8.9 ms, while
the TypeScript cache check takes 290 ms, which includes parsing its 22 MB of cached graphs. Only expensive opens justify
the listing resolver on top, and only a Windows machine can show those.

Two problems need attention whatever the decision is:

1. **Nobody can install the package.** `@tevm/resolutions-rs-win32-x64-msvc` returns 404 on npm. `npm install` for
   Windows x64 succeeds for all three dist-tags of the parent package but installs no binary. In Windows Node under
   Wine, loading the release candidate throws "Failed to load native binding".
2. **The current crate can hold one file under two ids on Windows.** solc then reports "Identifier already declared".

## The unmet job

> When I save a file or start a build on Windows, tell me at once what changed, and give me a graph that compiles here
> and on my team's Linux CI.

Why this one is the most consequential:

- The bundler plugins ask the cache whether a contract is fresh every time they load one. They resolve a graph only
  after a change.
- The cost is opens. `@tevm/bundler-cache` stats and reads every source once per entry, so shared packages such as
  OpenZeppelin are opened again for each contract.
- Windows accepts many names for one file: another drive case, `\` or `/`, `\\?\`, another letter case, a trailing dot.
  Each name that becomes a second id is a compile error, or a build that fails later on Linux.

Only native code can do better than one open per file. Windows returns the size and times of all files with a directory
listing, but Node drops them: `fs.readdir` returns names and types only.

## Three designs

| | Today | Best improvement of today's design (`improved`) | Listing resolver (`listing`) |
| --- | --- | --- | --- |
| Question to the disk | One or more opens per import | One `canonicalize` and one read per file | One listing per directory |
| Kept between runs | Nothing | Nothing | File contents, in one file |
| Id of a file | The path as reached | The canonical path | The names in the listings |
| Syntax error in a body | No graph | No graph | The graph, solc reports the error |

`improved` keeps today's parser and asks every question once for all entries. It is the fair baseline. A design that
keeps nothing has to read every source, so it can never go below one open per file.

The store holds contents, never answers. Every run resolves every import again from fresh listings, so a new file that
shadows an old one, a deleted file or a changed remapping needs no invalidation rule.

## Measurements

The project: 40 contracts and 8 libraries that import OpenZeppelin 5.6.1 and Chainlink 2.0.0. It has 107 files in use,
960 modules over all graphs and 1,336 imports. The three Rust designs return byte-identical graphs on Linux, and solc
0.8.39 compiles all 40, from the Linux builds and from the Windows builds.

### Opens on Windows

Counted from Wine 9.0 file traces of Windows x64 programs (GNU ABI) and of the official Windows Node 22.24.0. This is an
emulated run on Linux. It shows which Win32 calls the programs make, not what they cost. Opens and directory listings
are added up.

| Run | 1 entry, 23 files | 40 entries, 107 files |
| --- | --- | --- |
| TypeScript packages: resolve | 50 | 2,496 |
| TypeScript packages: bundler cache is warm | 50 | 2,080 |
| Today's Rust crate, any run | 63 | 2,936 |
| `improved`, any run | 49 | 217 |
| Lower bound of any design that keeps nothing | 23 | 107 |
| `listing`, first run | 39 | 142 |
| `listing`, warm | **17** | **36** |
| `listing`, warm after one edit | **18** | **37** |

Notes on fairness:

- The warm TypeScript check includes 160 calls for its own cache files, which also hold compiler output. The listing
  resolver does not store compiler output. A complete cache would add at least one open per entry that is used.
- The listings of a warm run took 120 directory queries on already open handles. They are not opens.
- The first `listing` run also looks for the store and writes it.

### Where listing loses

One directory with 5,001 files, of which the project needs 3: today 5 opens, `improved` 7, `listing` 6 on the first run
and 11 on later runs. The first run also needs 154 directory queries. After that, the resolver looks names up one by one
in such a directory, which takes two calls per name.

### Time on Linux

Median of 25 fresh processes per design, taking turns, on 4 shared cores at 2.3 GHz with Node 22.24.0. Other work ran on
the machine: the load average was 1.5 at the start and 3.5 at the end. **These times say nothing about Windows.** On
Linux an open is cheap, and a listing carries no times, so a warm `listing` run needs one `stat` per file here.

| Run | 1 entry, ms (middle half) | 40 entries, ms (middle half) | 40 entries, CPU ms |
| --- | --- | --- | --- |
| TypeScript packages: resolve | 60.4 (46.5-78.8) | 735 (644-807) | 842 |
| TypeScript packages: bundler cache is warm | 11.1 (9.4-15.7) | 290 (263-336) | 341 |
| Today's Rust crate, any run | 4.3 (3.4-7.7) | 116 (101-169) | 172 |
| `improved`, any run | 2.7 (2.4-4.6) | 8.9 (6.8-9.8) | 15 |
| `listing`, first run, store not written | 1.3 (1.1-1.5) | 3.9 (3.7-5.4) | 11 |
| `listing`, warm | 1.0 (0.8-2.5) | 4.1 (3.1-4.6) | 11 |
| `listing`, warm after one edit | 1.1 (0.9-1.3) | 3.6 (3.2-4.7) | 11 |

The times are for the work inside the process. CPU is user and system time of the whole process, including its start.
With 40 entries, a warm run is no faster than a first run on Linux. The store pays off only where opens are expensive.

An earlier run of the same benchmark is not used. Its edits reached the files of the other designs, so their warm runs
were not warm. It gave 3.6 ms for `listing: warm` and 7.2 ms for `improved`. The thresholds did not change.

### Correctness

Windows programs under Wine. "4 ids" for 3 files means solc sees one file twice.

| Case | TypeScript | Today | `improved` | `listing` |
| --- | --- | --- | --- | --- |
| Package file through a remapping and by its package | 3 files | **3 files, 4 ids** | 3 files | 3 files |
| Right and wrong case in one graph | **3 files, 4 ids** | **3 files, 4 ids** | 3 files, 1 warning | 3 files, 1 warning |
| Import with the wrong case | 2 files | 2 files | 2 files, 1 warning | 2 files, 1 warning |
| Cycle back to an entry given with `\` | **2 files, 3 ids** | 2 files | 2 files | 2 files |
| Trailing dot that only Win32 accepts | error | 2 files | 2 files | error |
| Half-typed function body | 2 files | no graph | no graph | 2 files |
| One of three imports missing | no graph | no graph | no graph | 3 files, 1 error |
| Path longer than 260 characters | 2 files | 2 files | no graph [^1] | 2 files |
| Project in `Müller projects` | 2 files | 2 files | 2 files | 2 files |

[^1]: A limit of Wine: `GetFinalPathNameByHandleW` returns error 234 for long paths there. The case passes on Linux.

solc rejects every bold graph with "Identifier already declared" and compiles the others that are complete.

`@uniswap/v2-core` shows the parser's limit outside of editing: `UniswapV2Pair.sol` is valid Solidity 0.5.16, but the
parser rejects `chainid` without parentheses. Today and `improved` return no graph. `listing` returns all 10 files.

Checks with negative controls:

- A property test applies up to 40 random writes, deletes, reinstalls, pauses and restarts, 400 times. After each step
  the warm answer must equal the answer of a run that knows nothing.
- Another one flips the case of random letters in imports. The warnings on a simulated Windows disk must be exactly the
  failures on a case-sensitive disk, and applying the suggestions must remove them.
- The import scanner agrees with the solar parser on 4,000 generated files per run and on 2,066 real files with 4,135
  imports. The parser rejects 7 more files.
- `mutants.mjs` breaks the resolver in 13 places, and the tests notice each one. Its first run found two rules that no
  test covered. Work on the first led to a fix: short names such as `OPENZE~1` were accepted inside `node_modules`.

## The risk: directory records can lag

NTFS keeps a second copy of a file's size and times in the directory and updates it lazily. The simulated disk covers
these effects. **Wine does not have them, so nothing here confirms them on NTFS.** `staleness.mjs` tests them.

| Change | What the resolver does |
| --- | --- |
| Write through another hard link, project file | Asks files that had several links at the last read. Sees it |
| Write through a hard link that was made after the last read | **Does not see it** |
| Write through another hard link, file in `node_modules` | **Does not see it.** Asking would cost one open per file with pnpm |
| Reinstall that keeps size, modification time and creation time | Reads one `package.json` per package. Sees the new version |
| Edit within two seconds of the last read | Reads the file again. Sees it |
| Write by a program that keeps the file open | **Sees it only after the file is closed** |
| Same size, and the old time is put back on purpose | **Does not see it** |

`readEveryFile` restores today's guarantee at the cost of the first run. A volume whose clock is more than two seconds
behind the computer, such as a network share, also needs it.

## Not measured

- **Any time on Windows.** Also: security software, ReFS, OneDrive folders and network shares.
- The MSVC build. The Windows programs here use the GNU ABI. The size of the addon, 1.2 MB against 5.6 MB for today's
  crate, is for that ABI too.
- Newer versions of Windows and Node may read file information without a full open. That would make the TypeScript check
  cheaper than its 2,080 calls suggest. The benchmark on Windows includes the effect.
- VibeLang and ahead-of-time compilers were not evaluated.
- Whether other pull requests touch this area: the GitHub API refused access. The heads of pull requests 1, 2, 4, 5, 6
  and 7 contain no competing work.

The repository pins Rust 1.98.0. Everything here was built with Rust 1.100.1.

## Next steps

1. Publish the package. This needs a maintainer, because the first version of a native package is published by hand.
2. Run the three scripts from the [README](./README.md#measure-on-windows) on Windows and apply the thresholds.
3. If the answer is SWITCH, put `Project` behind `@tevm/bundler-cache` first. That is where the opens are.
