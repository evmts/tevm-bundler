# PORT-4360: module graphs on 32-bit ARM Linux

A standalone experiment for the users of `@tevm/resolutions-rs-linux-arm-gnueabihf`, such as Raspberry Pi OS (32-bit). It changes nothing in the published packages.

**Decision: EXPERIMENT.** Nothing here has run on an ARM machine yet. The threshold below decides.

## The job

A user on a 32-bit Raspberry Pi wants to open a Solidity project and get its module graph, now and after every save. Today they get an error, because the published wrapper holds no binary:

| Option | What an ARM user gets |
| --- | --- |
| Today: one prebuilt addon per platform | `Failed to load native binding`. The published wrapper 1.0.0-rc.151 has three files and none is a `.node` file. |
| Best step on this stack: publish the addon | Should work on ARMv7 with glibc: it builds, but was not run on ARM. Not for ARMv6 (Pi 1 and Zero) or musl. Async calls only. |
| This experiment: one engine without a binary | One source file for any CPU and libc with Node 11.15 or later, tested on x64 with glibc only. Sync and async calls. Stays warm between saves. |

## Demo

```sh
node -e "
const { Session } = require('./index.cjs')
const { createProject } = require('./project.cjs')
const fs = require('fs')
const root = fs.realpathSync(fs.mkdtempSync(require('os').tmpdir() + '/demo-'))
const { entry, code, remappings, libs } = createProject({ root, seed: 1, modules: 400 })
setTimeout(() => {
	const session = new Session({ remappings, libs })
	for (const label of ['cold', 'warm']) {
		console.time(label)
		session.moduleFactory(entry, code)
		console.timeEnd(label)
		console.log(session.counters)
	}
}, 2100) // files younger than two seconds are always read again
"
```

`moduleFactoryJs` and `resolveImportsJs` have the names, arguments and results of `@tevm/resolutions-rs`.

## Run it on a Raspberry Pi

Node 22 is the last line with official `linux-armv7l` builds.

```sh
node test.cjs
node bench/run.cjs --entry /path/to/Contract.sol
```

To compare with the original addon, cross-build it on an x64 Linux machine, from the repository root:

```sh
rustup target add armv7-unknown-linux-gnueabihf
cd packages/resolutions-rs
npx napi build --platform --release --target armv7-unknown-linux-gnueabihf --use-napi-cross
```

This is the release workflow's way to build. The experiment built the same target with `cargo` and the same cross toolchain, so this exact command is untried here.

Copy `index.js`, `package.json` and `tevm_resolutions_rs.linux-arm-gnueabihf.node` into one directory on the Pi. Then:

```sh
cc -shared -fPIC -O2 -o slow-open.so bench/slow-open.c -ldl
node test.cjs --native <that directory>
node bench/run.cjs --native <that directory> --slow-open ./slow-open.so
```

The last command prints each part of the threshold and the verdict.

## Threshold

Switch only if all of this holds on a real armv7l device with Node 22. One miss means: stay with the addon and publish it.

1. `test.cjs --native` passes.
2. Cold graph: the slower of sync and async takes at most 1.0x the original's median, in every benchmark case.
3. Graph after one edit: at most 0.25x the original.
4. Fresh process: time to the first graph and peak memory are at most those of the original.
5. Simulated slow disk (2 ms per open): the async call takes at most 2.0x the original.

## Results on x64

These numbers come from a shared 4-core x64 cloud machine with Node 22.24.0. They say nothing about ARM speed. Medians in milliseconds, 25 rounds, warm disk cache:

| Case | Original addon | JS package | This engine, sync | This engine, async | After one edit |
| --- | ---: | ---: | ---: | ---: | ---: |
| OpenZeppelin, 313 modules | 28.6 | 119.2 | 11.1 | 11.7 | 3.9 |
| Generated, 400 modules | 38.3 | 111.5 | 15.0 | 16.0 | 5.8 |
| Same with hostile syntax and links | 35.1 | error or other graph | 24.3 | 25.0 | 6.0 |
| Chain of 300 modules | 47.1 | 33.6 | 5.2 | 5.2 | 2.7 |
| 64 files of 60 KB, `import` in the last word | 24.1 | 185.8 | 10.1 | 13.2 | 1.0 |

First OpenZeppelin graph in a fresh process: 36.4 ms and 60 MiB for the original, 23.4 ms and 52 MiB for this engine.

**Where the original wins:** a slow disk with several cores. With 2 ms added to every open, the original needs 119 ms, the async call 238 ms and the sync call 719 ms. The original reads on more threads than Node's pool of four. The async ratio was 2.05 in one run and 1.996 in a repeat of 25 rounds, so point 5 of the threshold is a coin toss here. Pinned to one core, the async call won (235 ms against 394 ms).

**How much a user notices:** compiling a small token contract (32 modules) took `solc` 632 ms, against 3.5 ms for the original's graph and 0.9 ms for this one.

## Check a wrapper package before release

```sh
node wrapper-gate.cjs <extracted package>
```

It fails on a missing binary, a wrong CPU or float ABI, a glibc need above 2.28, segments that a kernel with 16 KiB pages cannot load, and a manifest without `libc`. `tools/arm-cpu-check.py` shows which CPUs can execute the addon's first instructions.

## Limits

- POSIX paths only, tested on Linux. The entry path must be absolute.
- The original parses each whole file and rejects one with a syntax error anywhere. This engine reads only as far as the last import and leaves other errors to `solc`.
- A file that changes twice without any change in its times, size or inode is served from memory. `new Session({ trustStamps: false })` reads every file each time.
- No shipped bundler uses `@tevm/resolutions-rs` today. They use the JS package `@tevm/resolutions`, and `solc` takes most of a cold compile. A faster graph is noticed mainly when `solc` does not run.
