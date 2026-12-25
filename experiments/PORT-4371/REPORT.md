# Report: `@tevm/runtime-rs-linux-arm-gnueabihf`

Base: `d967a8fc2cb4131ea44c42ede222133ba9324f7b`. Measured on 2026-12-25.

**Decision: EXPERIMENT.** The published package has no binary, and the Node it needs is being retired. A
static program does the same work on more boards without Node. The program has not run on a physical ARM
board, so it should not replace anything yet.

## Who can use the package

It is the armv7 binary of `@tevm/runtime-rs`, which generates the JS, TS and declaration modules of compiled
contracts. No package in this workspace imports `@tevm/runtime-rs`: the bundler plugins and `tevm-gen` use the
JavaScript generator in `packages/runtime`. The user is a developer who installs the native crate directly on a
32-bit board.

| Check | Result |
| --- | --- |
| Published package, both versions (`0.1.0`, `1.0.0-rc.151`) | `package.json`, `README.md` and `LICENSE`. No `.node` file |
| `npm install`, then `require`, on armv7 Node 22.24.0 (emulated) | Installs, then `Failed to load native binding` |
| The same with a binary built from this commit copied in (emulated) | Loads and works |
| armv7l builds on nodejs.org | Last ones: 22.24.0 and 23.11.1. None for 24, 25, 26 or 27 |
| Node version this repo pins | 26.15.1. Its `BUILDING.md` lists armv7 as experimental since Node 24 |
| `engines` of `@tevm/contract@1.0.1`, which every generated module imports | `^24.24.0 \|\| ^26.15.1` |
| End of life of Node 22 | 2027-04-30 |
| Ubuntu armhf packages | Node 18 (24.04), 20 (25.10), 22 (26.04) |

So no official armv7l build of Node satisfies the engine range of the generated code. `npm install
--engine-strict @tevm/contract@1.0.1` fails on Node 22. Without that flag npm only warns. A Node 24 or
later that someone compiles for armv7 would be in range. I could not check unofficial-builds.nodejs.org, which
this session's network blocks.

## The unmet job

Get from compiler output to typed, bundled contract code on a 32-bit board. Reach is the problem, more than
memory. solc output for all of OpenZeppelin 5.6.1 with the fields TEVM selects is 1 MiB, and today's design
handles it with 8 MB of V8 heap on armv7 (emulated). Memory matters for build-info files, which have ASTs.

TypeScript 7 and esbuild both publish native 32-bit ARM programs. Module generation was the step that still
needed Node.

## Three designs

| | Today | Best on the current stack | Candidate |
| --- | --- | --- | --- |
| Form | Node addon, JSON string in, module string out | Node addon, file in, files out (`addon/`) | Static program (`src/`) |
| Needs | Node 22 or older for official armv7 builds, glibc | The same | A Linux kernel |
| CPU | ARMv7 | ARMv7 | ARMv6 |
| Installed size | 3.8 MB, plus Node (107 MB executable) | 0.5 MB, plus Node | 0.5 MB |
| Build over 256 MiB on 32-bit | Fails: `ERR_STRING_TOO_LONG` | Works | Works |
| Source whose ABI is not valid | Throws, so the caller must continue with the rest | Reported, the rest is generated | The same |
| Rebuild without changes | Writes every file | Writes nothing | Writes nothing |

The second and third designs share one generator. It indexes the file in a first pass, then copies bytecode
from input to output in 8 KiB pieces. The comparison between them therefore isolates what Node costs.

## Measurements

x86-64 host, Node 22.24.0, OpenZeppelin 5.6.1 (215 sources, 234 contracts, `ts` modules). Median of 9 interleaved
rebuilds, with the range in brackets, under the shared CPU lock. The load average was about 3 on 4 CPUs.

| Build | Design | Wall ms | CPU ms | Peak MiB |
| --- | --- | --- | --- | --- |
| 1.0 MiB, TEVM's fields | `packages/runtime` (JavaScript) | 178 [150–192] | 195 | 68.6 |
| | Today | 93 [72–105] | 79 | 53.6 |
| | Best on the current stack | 43 [40–57] | 43 | 38.7 |
| | Candidate | 17 [17–19] | 17 | 2.5 |
| 22 MiB, Hardhat's fields and ASTs | `packages/runtime` (JavaScript) | 503 [432–547] | 588 | 174.0 |
| | Today | 332 [298–377] | 342 | 158.9 |
| | Best on the current stack | 101 [92–153] | 99 | 38.7 |
| | Candidate | 88 [70–111] | 88 | 2.5 |
| 259 MiB, ten copies, one run, `dts` | Today | 3962 | 4985 | 690.2 |
| | Best on the current stack | 874 | 874 | 39.8 |
| | Candidate | 891 | 889 | 3.6 |

The JavaScript generator writes a different, larger module, so it is a reference and not a competitor.

The same code as 32-bit x86, run natively. This is the closest fair evidence for 32-bit memory use:

| 22 MiB build | CPU ms | Peak MiB | Smallest private memory limit that works |
| --- | --- | --- | --- |
| Today's generator, Node left out | 397 | 123.0 | 123 MiB |
| Candidate | 94 | 0.5 | 0.3 MiB |
| Today, with 64-bit Node | 342 | 158.9 | 170 MiB |
| Best on the current stack, with 64-bit Node | 99 | 38.7 | 48 MiB |

The limit is `RLIMIT_DATA`. On the 259 MiB build the 32-bit candidate peaked at 1.4 MiB: memory follows the number
of contracts, not the file size. On emulated armv7, 96 MB was the smallest V8 heap
setting I tried with which today's design handled the 22 MiB build.

Streaming brings most of the gain over today, and an addon can have it too. Against that
addon, the program saves 36 MiB. It saves 26 ms of CPU time on the small build and 11 ms on the 22 MiB build, where
the ranges overlap (92–135 and 70–106 ms). On the 259 MiB build it is not faster: it used 2% more CPU time in the run
above and 24% more in a second, unlocked run. Its other gain is the boards that Node no longer serves.

## Correctness

- Output for three real builds, in all four module types (860 files each), is identical to `runtime-rs`. This holds
  for x86-64, 32-bit x86, emulated ARMv6 and emulated ARMv7, and for both addons on x86-64 and emulated armv7.
- 400 random projects (64,000 files) are identical on x86-64, and 20 projects each on 32-bit x86, emulated ARMv6
  and emulated ARMv7. Differential testing found one bug while this was written: `0X` prefixes, which `runtime-rs` accepts.
- Controls: one changed digit is noticed; input cut at 60 places, 24 malformed values and 7 hostile source names
  write no file.
- `demo/no-node.sh` ran with ARM programs only, under emulation. A correct app type-checked and bundled, the
  bundle ran, and a wrong one was rejected with two errors.

One problem in today's generator turned up. It rejects `evm.bytecode` without `object`, with `invalid type: map, expected
a sequence`. solc returns that for the fields `packages/compiler` selects when it wants ASTs but no bytecode. The
candidate accepts it. I checked this with solc 0.8.31 output.

## Threshold

I wrote down these four conditions before the final timing run, when I had recorded unlocked timings of the candidate
only. They have not changed. An earlier attempt at the final run hung in the memory limit search for today's addon on
the small build, after it had printed only the JavaScript row. I added a time limit to the harness, kept that search
for the 22 MiB build only, and started the run again.

Against the best design on the current stack, the candidate must:

1. have output identical to `runtime-rs`: **met**
2. peak at no more than a quarter of the memory on both builds: **met** (2.5 against 38.7 MiB)
3. use no more CPU time on either build: **met** by the medians (17 against 43 ms, 88 against 99 ms).
   The second result is weak, because the ranges overlap
4. handle a build over 256 MiB in at most 8 MiB as a 32-bit program: **met** (1.4 MiB)

A miss would have meant STAY. SWITCH needs the same four conditions on physical boards. I added the following details
after the timing run. They are stricter, and must hold before Node 22 ends on 2027-04-30:

- ARMv7 with 1 GB of RAM or less, 22 MiB build, cold page cache: identical files, peak at most 4 MiB, and at most a
  third of the wall time of the improved addon on Node 22. The ratios on this host with a warm cache, 0.87 on this
  build and 0.40 on the small one, would fail that. It can only hold if loading Node from slow storage dominates.
- ARMv6: identical files.
- `demo/no-node.sh` finishes on the ARMv7 board without swap.

If any of these fails, or nobody has tried by that date, drop this program. In either case, drop the
`armv7-unknown-linux-gnueabihf` release target on that date unless nodejs.org has armv7l builds that
`@tevm/contract` supports. Until then, publishing the missing binary would repair the package for Node 22.

## Not measured

- Speed, memory and storage behaviour on any physical ARM board. All ARM runs used `qemu-user` 8.2.2. They show
  that programs run and what they write, not how fast.
- Demand. The npm download service is blocked here, and GitHub refused the issue list, so I know of no
  request for this platform.
- Compiling Solidity without Node. There is no 32-bit ARM solc in the Ubuntu archive indexes I searched, so the
  compiler output has to come from another machine, or from solc-js. On this host solc-js peaked at 195 MB for one ERC20
  and at 344 to 676 MB for all of OpenZeppelin. If you compile on another machine, you can also generate the modules
  there and copy them. That is the strongest argument against this program.
- esbuild's ARM program stops with an illegal instruction on emulated ARMv6. There, only generation ran and
  `tsc` started.
- The rest of the chain is larger than this step: on x86-64, `tsc` peaked at 87 MiB and esbuild at 124 MiB for the demo.
- Builds used rustc 1.100.1. The repo pins 1.98.0.
