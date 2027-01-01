# PORT-4376: Solidity imports that do not care which CPU Windows runs on

Subject: `packages/runtime-rs/npm/win32-arm64-msvc` at `d967a8fc2cb4131ea44c42ede222133ba9324f7b`.

## What the package is, and who can use it

`@tevm/runtime-rs-win32-arm64-msvc` is meant to carry one native file for `@tevm/runtime-rs`, a Rust port of the last
step of the Solidity bundler: turning compiler output into module text. `evmts/tevm-bundler` owns it. The loader picks a
package by the CPU of the running Node, so an arm64 Node looks for this one and an x64 Node, emulated or not, looks for
`-win32-x64-msvc`.

- **Every published version is empty.** 0.1.0 and 1.0.0-rc.151 hold `package.json`, `README.md` and `LICENSE`, and no
  `.node` file. `-win32-x64-msvc` was never published (404).
- **No published tag of `@tevm/runtime-rs` can load on Windows**, on either CPU. See the first table.
- **Nothing depends on it.** No package in the repository uses `@tevm/runtime-rs`. The bundler plugins use the TypeScript
  `@tevm/runtime`, and its output differs from the Rust output, so the native package is not a drop-in replacement.
- **A working one would not help.** Writing the module text for OpenZeppelin's Governor takes 0.37 ms in JavaScript and
  0.43 ms in Rust. The compile before it takes 165 ms.

What someone on a Windows on ARM laptop does feel is the compiler. The plugin loads an 11 MB WebAssembly solc at startup, even
when the disk cache already has the answer. There is no native alternative for them: solc has no Windows arm64 build.

## The idea

A `.sol` import needs only the ABI and the user documentation, not bytecode. Both can be read from the source.

`src/` is a small Solidity front end in plain JavaScript that writes the same module, byte for byte, without solc.

- **It does not guess.** If anything is not modelled exactly, it abstains and the original pipeline answers. Errors and
  events that arrive through library calls are bracketed: one pass follows only certain calls, one follows every possible
  call, and it answers only if both agree.
- **solc still has the last word.** The module is served at once and solc checks it on a worker thread. A production build
  fails if solc finds an error or disagrees. A dev server shows the error in its overlay.
- **There is nothing to install per CPU.** One `node_modules` serves arm64 Node, x64 Node and an editor's own Node.

## Results

All of this was measured on Linux x64 (Xeon 2.10 GHz, 4 shared cores, Node 26.15.1, solc 0.8.39). Real Windows on ARM is
unmeasured throughout.

### What npm delivers for Windows

Real installs from the registry with `--os=win32` (`install/matrix.mjs`). A 404 or a CPU mismatch is skipped silently, because
platform packages are optional dependencies.

| Installed | arm64 | x64 |
| --- | --- | --- |
| `@tevm/runtime-rs` at `latest`, `next` and `rc` | installs, no native file | installs, no native file |
| `-win32-arm64-msvc` at `latest` and `rc` | 3 files, no native file | skipped |
| `-win32-x64-msvc` | skipped (404) | skipped (404) |
| this experiment | installs, needs none | installs, needs none |

### One node_modules, two CPUs

The repository's own loader and its unmodified Rust crate, built for Linux x64 and arm64, run by both Nodes from the same folder
(`install/shared-tree.mjs`). The arm64 Node ran under QEMU.

| Layout | arm64 Node | x64 Node |
| --- | --- | --- |
| as published, without a binary | fails to load | fails to load |
| repaired, installed by arm64 Node | works | fails to load |
| repaired, installed by x64 Node | fails to load | works |
| repaired, both CPUs installed | works | works |
| this experiment | works | works |

### Same output

| Check | Result |
| --- | --- |
| 4,092 public `.sol` files, final module text in all four formats against the original bundler | 2,904 identical, 0 different |
| Files where the original has a module and the front end abstains | 8 of 2,912 |
| Files the front end answers although solc rejects them | 21, all refused on confirmation |
| 20,000 generated projects against solc's ABI and userdoc | 19,965 identical, 0 different, 35 not valid Solidity |
| Vite production build with the original plugin and with this one | identical bundle |

The files come from these npm packages and what they depend on, installed with scripts off:
`@account-abstraction/contracts@0.8.0`, `@balancer-labs/v3-interfaces@1.0.0`, `@chainlink/contracts@2.0.0`,
`@layerzerolabs/lz-evm-protocol-v2@3.0.168`, `@openzeppelin/contracts@5.6.1`, `@openzeppelin/contracts-upgradeable@5.6.1`,
`@prb/math@4.2.5`, `@pythnetwork/pyth-sdk-solidity@4.3.1`, `@uniswap/v3-core@1.0.1`, `erc721a@4.3.0`, `forge-std@1.1.2`,
`@openzeppelin/contracts@4.9.6`, `seaport-types@1.6.3`, `solady@0.1.27`, `solmate@6.8.0`. Five
`@openzeppelin/contracts@<version>/` prefixes, which Chainlink imports by, were remapped to the matching installed copies. In
the other 1,159 files the original has no module to offer either: most pin another solc version, contain no contract, or
import a package that is not installed.

The generator found two real mistakes in the front end before this, both fixed.

### Speed

Milliseconds from process start until the module text is ready, median of 15 fresh processes in interleaved order. Quartiles
stay within 7% of the median. *Improved current stack* is the original pipeline bundled into one file (307 kB) that starts solc
only on a cache miss.

| | one small contract | a DAO on OpenZeppelin | eight contracts |
| --- | --- | --- | --- |
| today | 985 | 1283 | 1619 |
| today, disk cache filled | 888 | 880 | 885 |
| improved current stack | 485 | 794 | 1140 |
| improved, disk cache filled | 79 | 92 | 102 |
| improved, native x64 solc | 91 | 189 | 362 |
| **this experiment** | **49** | **76** | **90** |
| this experiment, confirmed before | 48 | 73 | 87 |
| solc has confirmed (first time) | 470 | 750 | 1020 |

After saving an edit to the DAO, the new module takes 224 ms today, 227 ms improved, 104 ms with a native solc and 10 ms here.

The same DAO on **arm64 Node under QEMU**, median of 5. This is not Prism and not Windows. It only shows what happens when
JIT-compiled code is itself translated.

| | first run | cache filled | after an edit |
| --- | --- | --- | --- |
| today | 22,412 | 13,421 | 3,149 |
| improved current stack | 13,390 | **2,381** | 3,915 |
| this experiment | **3,146** | 3,034 | **411** |

### What speaks against it

- **With a filled cache the improved current stack is about as good, or better.** It is 15 to 31 ms behind on native x64, and
  650 ms ahead under QEMU, because this experiment parses the sources again on every start.
- With a filled cache, 90% of today's delay goes away without any of this, by bundling the plugin and starting solc only when
  needed.
- A first production build is not faster than its solc check: 750 ms against 794 ms for the improved stack.

## Decision

**EXPERIMENT.** For the platform package itself: stop publishing it empty. Repairing it would save no measurable time and would
still leave the shared-folder failure on Windows on ARM, unless both CPUs are installed.

Make the front end the default for `.sol` imports only if a run on a real Windows on ARM laptop shows all of this, with arm64
Node **and** with emulated x64 Node:

1. no differing module in `test/differential.mjs` on the same corpus;
2. for the DAO, first run at most **50%** of the improved current stack's median (here 10%, under QEMU 23%);
3. for the DAO, with caches filled, at most **10%** slower than the improved current stack (here 21% faster, under QEMU 27%
   slower, so this one is at risk).

One differing module, or a miss on point 2 with either Node, changes the decision to **STAY**: ship the bundled plugin with a
late solc start and drop this front end.

## Run it

Needs Node 22.15 or later for module hooks; tested on 26.15.1 only. In this directory:

```sh
npm install --ignore-scripts
npm test               # front end against solc, engine, plugin, Windows path rules
npm run demo           # plain Node imports a .sol file
npm run matrix         # what npm installs on win32-arm64 and win32-x64
```

The comparisons need a built checkout of this repository (`pnpm install && pnpm build:dist` at its root):

```sh
node test/differential.mjs --repo ../.. node_modules/@openzeppelin/contracts
node test/vite-build.mjs --repo ../.. --work <empty directory>
node bench/build-best.mjs ../.. <directory>/best.mjs
node bench/bench.mjs --repo ../.. --best <directory>/best.mjs --work <empty directory> --out result.json
node bench/codegen.mjs ../.. <built tevm_runtime_rs library>
PORT4376_SEEDS=20000 npm test
```

### On a Windows on ARM laptop

This is the run that decides the question, and it has not been done. Unpack an arm64 and an x64 Node next to each other and
point the scripts at both. The benchmark checks that each really is the CPU it claims to be.

```powershell
$env:NODE_ARM64 = 'C:\node-arm64\node.exe'
$env:NODE_X64   = 'C:\node-x64\node.exe'
mkdir C:\port4376
node bench/build-best.mjs ../.. C:\port4376\best.mjs
node bench/bench.mjs --repo ../.. --best C:\port4376\best.mjs --work C:\port4376 --out C:\port4376\result.json
node install/shared-tree.mjs --repo ../.. --work C:\port4376
npm test
```

Add `--native C:\path\to\solc-windows.exe` to include the official x64 solc, which runs under emulation there.

## Limits

- Not run on Windows or on ARM hardware. `path.win32`, drive letters, CRLF and npm's `--os win32` are exercised on Linux;
  file watching, antivirus cost, Prism and real NTFS paths are not.
- Models solc 0.8.39 only. With another version installed the plugin uses the original pipeline.
- `.s.sol` files need bytecode and always use solc.
- Until solc confirms, a dev server can show a module for a contract that does not compile.
- The configuration reader knows `remappings.txt` and a plain `tsconfig.json` entry. `foundryProject`, `tevm.config.json`,
  `baseUrl` and `paths` use the original pipeline.
- `src/register.mjs` cannot fall back, because Node's synchronous hooks cannot wait for the original.
