# PORT-4363: what the Linux x86_64 (glibc) package should do for its user

Base: `evmts/tevm-bundler` at `d967a8fc2cb4131ea44c42ede222133ba9324f7b`, package `packages/resolutions-rs/npm/linux-x64-gnu`.

## Decision: EXPERIMENT

Do not switch production to the native engine. For the job that users wait for, a small fix to today's cache is as fast.
Keep the experiment, because its first answer for a whole project comes about five times sooner than the best Rust
version's, and because its digests close a hole in the cache that the small fix leaves open.

Do these two things on the current stack first. They give users most of the benefit:

1. **Validate cached artifacts by content.** `readArtifacts` and `readArtifactsSync` in `packages/bundler-cache/src` reject
   a file when its mtime differs, before they look at the content hash that they already store. A checkout changes every
   mtime, so a restored `.tevm` cache is never used in CI.
2. **Build the published addon against an old glibc.** In my build of the unchanged crate, linking against glibc 2.17
   instead of the build host's version was enough to make it load on every system tested.

### Threshold

It was written down after the exploratory run and before the confirmation run. The exploratory results already suggested
that T1 would fail and T2 would hold. It has not been changed since.

| | SWITCH needs all four. EXPERIMENT needs T2 to T4. Otherwise STAY. | Confirmation run | |
|---|---|---|---|
| T1 | Fresh checkout with real solc: `digest-native` takes at most 0.80 of the time of `head-content` | 743 / 776 ms = 0.96 | **fails** |
| T2 | 1,136 real files: first answer at most 1/3 of `best-rs`, and the cold process at least 50 ms faster | 18.2 / 86.7 ms = 0.21, and 86 ms faster | holds |
| T3 | No disagreement in the parity, solc, fuzz, and cache suites. All 14 seeded faults are caught | none, 14 of 14 | holds |
| T4 | Works on glibc 2.28, the oldest that official Node 22 and 26 support | works | holds |

T1 would change if graph time became a large part of a job, for example in a watcher or editor that asks about a whole
project of thousands of files. Repeat the measurement there before switching.

## The job

A developer on Linux never chooses this package. They run `npm install` and expect their next build, usually a fresh CI
checkout, to compile only what changed and to be right. Today:

- **The addon does not reach them.** `npm install` of `@tevm/resolutions-rs` 0.1.0, 1.0.0-next.148, and 1.0.0-rc.151
  succeeds on this platform, and `require` then fails with "Failed to load native binding". The registry answers 404 for
  `@tevm/resolutions-rs-linux-x64-gnu`.
- **Publishing it as built would exclude older systems.** The HEAD crate, built on Ubuntu 24.04, needs glibc 2.34. It fails to
  load on 2.28, 2.30, and 2.33, where official Node 22 and 26 run. `release.yml` builds x64 without the `--use-napi-cross`
  flag that it uses for arm64. I built with plain cargo and Rust 1.100.1, not with the workflow and its pinned 1.98.0.
- **Nothing would call it.** The bundler resolves imports with the TypeScript package. No package imports the Rust one.
- **A fresh checkout recompiles everything**, even with a restored cache: 24 of 24 contracts, 3.4 s instead of 0.8 s.
- **The cache can be wrong.** If a file appears that shadows a package, the cache still returns the old contract.
- **A broken project shows one error at a time.** With 25 broken imports seeded, both resolvers name one, and not who imports it.

## What was compared

| Name | What it is |
|---|---|
| `head-ts`, `head-rs` | Today's TypeScript and Rust resolvers, one call per entry |
| `head` | Today's bundler and cache |
| `best-rs` | Best version of the current stack: the Rust crate unchanged, behind one call that shares work between entries, runs in parallel, keeps results, and collects errors |
| `head-content` | Best small fix of today's cache: the mtime is ignored, so its own content hash decides. Emulated by a constant mtime from `statSync`, not by a source change |
| `js`, `digest-js` | The new design in JavaScript, and a cache keyed by its digests |
| `native`, `digest-native` | The new design in C without any library, and the same cache on top of it |

## Measurements

One machine: 4 virtual CPUs (Xeon 2.30 GHz), Linux 6.18, glibc 2.39, Node 22.24.0. Every sample is a new process and
designs are interleaved. Values are medians with (min to max), in ms. Other work shared the machine: load average 1.4 to 4.8.

### A CI job, end to end (24 contracts on OpenZeppelin 5.6.1, real solc 0.8.39)

Wall time of the whole process, then the number of solc runs. All variants returned identical modules in every step.

| Step | n | `head` | `head-content` | `digest-js` | `digest-native` |
|---|---:|---:|---:|---:|---:|
| **Fresh checkout, cache restored (confirmation)** | 11 | 3408 (2996 to 3953), 24 | 776 (725 to 959), 0 | 739 (703 to 914), 0 | 743 (671 to 848), 0 |
| Fresh checkout, cache restored | 7 | 3490 (3103 to 3618), 24 | 774 (706 to 930), 0 | 737 (673 to 921), 0 | 753 (663 to 885), 0 |
| No cache | 7 | 3496 (3062 to 3661), 24 | 3290 (2965 to 3948), 24 | 3323 (2926 to 4114), 24 | 3580 (3157 to 4312), 24 |
| Same checkout again | 7 | 774 (682 to 939), 0 | 772 (704 to 967), 0 | 721 (643 to 863), 0 | 702 (659 to 821), 0 |
| One contract changed | 7 | 3274 (3004 to 3594), 24 | 1128 (1044 to 1214), 1 | 1179 (1023 to 1875), 1 | 1085 (989 to 1303), 1 |
| Shared library changed | 7 | 3387 (3139 to 3747), 24 | 1920 (1804 to 2368), 6 | 1936 (1767 to 2232), 6 | 1870 (1777 to 2472), 6 |

The three fixed variants are equal within the noise. The digest cache is smaller, because it stores each source once:
0.27 MB instead of 1.41 MB as `.tar.gz` for the same 24 contracts.

### Time to know the graph of a whole project

Confirmation run, n = 11. "Evicted" means that the project's pages were dropped from the page cache first.

| Project | Design | Cold process | First answer | First, CPU | First, evicted | No change | One file edited | RSS MB |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| OpenZeppelin, 312 files | `best-rs` | 73.1 (57.7 to 80.5) | 26.0 (23.8 to 30.7) | 81.3 | 41.5 | 4.81 | 5.01 | 67 |
| | `js` | 78.9 (73.2 to 90.9) | 39.8 (33.7 to 50.4) | 77.9 | 66.3 | 5.17 | 6.95 | 57 |
| | `native` | 43.4 (40.2 to 54.9) | 5.28 (4.88 to 7.20) | 11.2 | 13.0 | 1.62 | 2.31 | 46 |
| Six packages, 1,136 files | `best-rs` | 146 (120 to 176) | 86.7 (62.3 to 108.1) | 286 | 131 | 39.8 | 43.8 | 86 |
| | `js` | 155 (138 to 203) | 116 (100 to 191) | 199 | 207 | 21.2 | 25.8 | 65 |
| | `native` | 60.1 (54.4 to 88.8) | 18.2 (17.2 to 23.8) | 41.4 | 45.6 | 7.98 | 7.49 | 54 |

Exploratory run, first answer, with today's resolvers. Only the last project is synthetic.

| Project | n | `head-ts` | `head-rs` | `best-rs` | `js` | `native` |
|---|---:|---:|---:|---:|---:|---:|
| 100 files, 48 entries | 9 | 165 | 65.1 | 9.38 | 19.2 | 2.20 |
| 312 files, 312 entries | 9 | 1173 | 448 | 28.0 | 40.1 | 6.12 |
| 1,136 files, 1,115 entries | 9 | 1767 | 820 | 76.8 | 97.7 | 17.1 |
| 7,358 files, 5 entries | 5 (`head-ts` 2) | 8523 to 10169 | 2032 | 326 | 323 | 86.1 |
| the same, evicted | 5 | not run | not run | **414** | 800 | 507 |

What these numbers say:

- Most of the gain is from asking once per project instead of once per entry. `best-rs` and `js` already have it.
- On the largest project with nothing in the page cache, `best-rs` beats `native`. It reads with more threads than the four
  of the libuv pool.
- `best-rs` does somewhat different work on the 1,136 files: it parses 186 files with broken imports again on every call,
  and it returns 948 files, because it cannot follow the imports of a broken file.

### Reach and size

| Addon | Bytes | gzip | glibc 2.28 | 2.30 | 2.33 | 2.34 | 2.39 |
|---|---:|---:|---|---|---|---|---|
| HEAD crate, built on Ubuntu 24.04 | 2,902,760 | 1,042,185 | fails | fails | fails | works | works |
| HEAD crate, linked against glibc 2.17 | 2,133,568 | 921,979 | works | works | works | works | works |
| `best-rs`, linked against glibc 2.17 | 1,870,024 | 859,937 | works | works | works | works | works |
| `native` | 34,040 | 16,056 | works | works | works | works | works |

Each cell was run with official Node 22.24.0 and 26.15.1 on real Ubuntu C libraries, with the same result for both. The
kernel was always the host's. Bun 1.4.5 does not export SHA-256, so there the JavaScript engine runs instead.

## Correctness

| Check | Result |
|---|---|
| Closures against `@tevm/resolutions` and `@tevm/resolutions-rs`, six real packages | 752 equal, 363 broken on both sides, no difference |
| Imports found against solc's own syntax tree | 3,085 imports in 1,136 files, no difference |
| 12 tricky sources that solc accepts | this scanner and the Rust crate: all right. `@tevm/resolutions`: fails on a Yul variable named `import` |
| Differential fuzzing, native against JavaScript, two resolvers | 600 random projects each with 25 edits, no difference |
| Cycles, a 500-file ring, a chain of 20,000 files | equal in both engines |
| Broken imports found, 25 seeded | `head-ts` 1, `head-rs` 1, `best-rs` 25, `js` 25, `native` 25 |
| Digest cache with production bundler and real solc | same output as production. Not stale after shadowing, edits during compilation, or damaged files |
| Undefined-behaviour build, and a build with a guard page after every allocation | no finding (2 x 100 and 40 x 8 random projects) |

Negative controls: 14 faults are seeded into the C source one at a time, and the suites must reject each. An earlier version
of the suites missed 4 of the then 14 faults, and one test was wrong about file times. Both were fixed.

## Limits

- Not measured: other CPUs, AMD, WSL and its Windows mounts, network file systems, real CI runners, more than 7,358 files,
  and a job whose cache is downloaded. The size of the cache was measured, but not its transfer.
- "Fresh checkout" rewrites every file in place. It is not a `git clone`.
- The guard-page build runs out of memory mappings on long runs, so it was run in 40 short batches.
- The HEAD crate was built with Rust 1.100.1. The repository pins 1.98.0.
- `refresh()` blocks the event loop. The digest cache does not evict old entries and is bound to one directory.
- The engine needs Linux x86_64. musl, arm64, and other systems were not tested here. GPU, io_uring, and VibeLang/AOT were
  not evaluated.
- Which pull requests are open is unknown, because the GitHub API was not reachable. The heads of pull requests 1, 2, 4, 5, 6,
  and 7 contain no competing work.
