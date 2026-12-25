# PORT-4369 report: what an Intel Mac developer needs from `@tevm/runtime-rs-darwin-x64`

Base: `d967a8fc2cb4131ea44c42ede222133ba9324f7b`. Date: 2026-12-25.

**Decision: EXPERIMENT.** On Linux x64 the alternative answers an editor about 2 to 28 times faster than today's declarations, checks calls that today go unchecked, and needs no platform binary. No Mac was available, so nothing here was measured on macOS x64. The switch depends on that measurement, and the threshold is below.

## The job

The package turns compiled contracts into modules on Intel Macs and on x64 Node under Rosetta. Its user does not wait for that step. In the repository's own pipeline, generating declarations took about 1 ms of a 435 ms cold request. They wait afterwards, each time they edit a file that calls a contract and the editor works out what the contract accepts. Today that has three problems:

1. **Nothing loads.** No published version contains a macOS x64 binary.
2. **The answer can be wrong, silently.** Generated declarations hold Solidity signatures as strings, and the TypeScript checker parses them with template-literal types. That parser misreads some valid signatures without reporting an error.
3. **The answer is slow on every edit.** The checker starts again after each change, so it parses every signature again.

The unmet job is: *when I write a contract call on this Mac, tell me at once whether it is right.*

## Three designs

| | Today | Best improvement on today | Alternative |
| --- | --- | --- | --- |
| Generator | Rust addon for each platform | Smaller Rust core for each platform (`native/`) | Plain JavaScript (`src/`) |
| On macOS x64 | No published binary | Needs a binary built, signed and published | Runs wherever Node runs |
| `ts`, `mjs`, `cjs` text | Differs from `@tevm/runtime` in every module compared | Identical | Identical, except for modules that throw on import today |
| Who parses the signatures | The checker, after every edit | The checker, after every edit | The generator, once |

The alternative makes two independent changes: no binary, and declarations with the types already worked out. A Rust core could print the same declarations, but it would still need a binary for each platform.

## Results

CPU reference: Linux x64, Xeon at 2.3 GHz, Node 26.15.1, TypeScript 6.0.3 (the repository's version), load average 3 to 4 on 4 shared cores. Variants ran interleaved in random order. Values are median milliseconds with the 10th to 90th percentile in brackets. **macOS x64: not measured.**

### Completions after an edit (n = 20)

| Contract | Today | Today, Rust output | Alternative | No contract types | Alternative / today |
| --- | --- | --- | --- | --- | --- |
| Market, 13 ABI items | 70 [52-145] | 63 [52-130] | 32 [22-58] | 28 [19-47] | 0.46 |
| OpenZeppelin Governor, 83 | 143 [111-281] | 125 [105-435] | 28 [20-52] | 27 [19-47] | 0.20 |
| Generated, 100 | 178 [150-363] | 180 [152-399] | 30 [20-72] | 29 [20-72] | 0.17 |
| Generated, 300 | 700 [621-953] | 742 [630-914] | 25 [19-51] | 20 [18-200] | 0.04 |

Errors after an edit follow the same pattern: 58, 135, 166 and 761 ms today, and 25 to 30 ms with the alternative.

"No contract types" imports `@tevm/contract` and types the contract as `any`. The alternative is close to it, so what remains is the cost of `@tevm/contract` itself. The best improvement on today shares the cost of today's columns, because its declarations are the same.

### Checker work

Type instantiations are a count, so machine load does not affect them:

| Contract | Today | Alternative |
| --- | --- | --- |
| Market | 7,224 | 95 |
| OpenZeppelin Governor | 63,855 | 256 |
| Generated, 300 | 587,038 | 670 |

### Whole-program `tsc` (n = 10)

Total time, with the checker's share in parentheses, in milliseconds:

| | Today | Alternative | No contract types |
| --- | --- | --- | --- |
| TypeScript 6.0.3, Market | 1,226 (120) | 1,047 (20) | 1,053 (10) |
| TypeScript 6.0.3, Governor | 1,364 (260) | 1,231 (30) | 1,185 (10) |
| TypeScript 6.0.3, generated, 300 | 2,039 (970) | 1,107 (30) | 1,115 (10) |
| TypeScript 7.1.2, Market | 289 (8) | 273 (1) | 263 (0) |
| TypeScript 7.1.2, Governor | 303 (27) | 271 (1) | 284 (0) |
| TypeScript 7.1.2, generated, 300 | 483 (220) | 248 (2) | 231 (0) |

TypeScript 7 is much faster, so for one small contract the time saved is within the noise. The wrong answers do not go away: with `Market`, versions 6 and 7 both reject the valid call and accept the two mistakes described under Correctness.

### Code generation

| | Today, Rust | Smaller Rust core | `@tevm/runtime` | Alternative |
| --- | --- | --- | --- | --- |
| Load and first call in a new process (n = 20) | 2.7 [2.5-3.6] | 1.1 [1.0-1.6] | 271 [249-291] | 7.8 [5.6-10.5] |
| Governor `mjs`, warm (n = 100) | 1.09 [0.85-1.29] | 0.54 [0.43-0.66] | 0.66 [0.51-0.82] | 0.49 [0.39-0.61] |
| Governor `dts`, warm (n = 100) | 0.94 [0.88-1.02] | 0.46 [0.40-0.58] | 0.34 [0.29-0.47] | 0.57 [0.50-0.71] |

The Rust cores start faster, by about 5 ms per process. That is the whole advantage of a binary here, and nobody would notice it. The smaller core is 0.6 MB against 4.6 MB for the Linux builds (today's is not stripped). The alternative's declarations are larger: 193 KB against 163 KB for the Governor, and 339 KB against 190 KB for 300 functions.

## Correctness

### Published contracts

I read every ABI in ten public npm packages (OpenZeppelin, Uniswap v2, v3 and v4 periphery, Aave, Safe, Chainlink, LayerZero, Pendle and ERC-4337). That gave 964 distinct ABIs.

| | Today | Alternative |
| --- | --- | --- |
| Contracts with a signature whose types are wrong or missing | 19 | 0 |
| of which every method disappears from the type | 4 | 0 |
| Modules that throw on import | 8 | 0 |

Of the 964, 945 match today's types member for member. The other 19 are the contracts in the first row, and there the alternative matches solc's own ABI. The run made 86,875 type assertions (17,375 against solc's ABI, 69,500 against today's declarations) and none failed.

These are the causes, each covered by a test:

- **An array of structs that contain an array of structs** is typed as `unknown`, so any argument is accepted. Examples are `handleAggregatedOps` in the ERC-4337 `EntryPoint` and `submitPaymentRequests` in Chainlink.
- **One such function also breaks its neighbours.** In `contracts/Market.sol`, a valid `Market.deploy(...)` is rejected with "Expected 0 arguments, but got 2", and a misspelled event filter is accepted.
- **Parameter names can remove every method.** When the letters r, e, t, u, r, n, s appear in order after a struct argument, abitype takes them for a misplaced `returns`. `open(Reserve reserve, uint256 turnover, Limits limits)` triggers it, and renaming `turnover` to `amount` cures it.
- **A parameter named `error`** is valid Solidity, but `createContract` refuses to parse it, so the module throws on import.

### Tests

From a fresh copy of the base with this patch applied, 17 tests pass and none fail. One is skipped: it takes contracts from outside the repository and is the test used for the 964 published ABIs.

- **Oracle:** argument types of every function match the types abitype derives from solc's JSON ABI, which involves no string parsing.
- **Parity:** members match today's declarations wherever today's parser can read them.
- **Text:** output matches `@tevm/runtime` byte for byte on the fixture and 1,500 generated artifact sets. Generated modules also run against the real `@tevm/contract`.
- **Negative controls:** nine deliberately wrong declarations are all detected, including an argument typed as `any`.

The same source also gave identical output in Node 22.24, Node 26.15, Bun 1.4.5, and Node with `--jitless` or `--permission`. Under `--permission`, Node refuses to load the Rust addon (`ERR_DLOPEN_DISABLED`) unless addons are allowed.

## The platform

### What npm delivers today

`bench/registry.mjs` installs for `darwin`/`x64` and runs the published loader as that platform:

| `@tevm/runtime-rs` | Platform package | Result |
| --- | --- | --- |
| 0.1.0 (`latest`) | Contains only package.json, README and LICENSE | Failed to load native binding |
| 1.0.0-next.148 | Listed, but never published | Failed to load native binding |
| 1.0.0-rc.151 (`rc`) | Not listed. Added by hand, it contains only package.json, README and LICENSE | Failed to load native binding |

The release workflow builds this target on an arm64 runner and checks only that the file exists. The crate does cross-compile: my build from Linux is a 3.9 MB x64 Mach-O file with the Node-API entry point, for macOS 10.12 and later. It is unsigned and was never run.

### How long the target lasts

| | Status | Source |
| --- | --- | --- |
| Node 22, 24 | Tier 1. End of life 2027-04-30 and 2028-04-30 | `BUILDING.md` at v22.24.0 and v24.24.0, `nodejs/Release` |
| Node 26 | Tier 2 "until early 2028", then the project intends untested universal binaries. End of life 2029-04-30 | `BUILDING.md` at v26.15.1 |
| Node 27 | Experimental. The alpha's installer holds an arm64 binary only, and there is no x64 archive | `BUILDING.md` and the `.pkg` at v27.0.0-alpha.0.5.0 |
| Rust | Tier 2 with host tools since 1.90.0. Still shipped in stable 1.101.0, without guaranteed tests | Rust blog source, release manifests |
| Rosetta | General use "through macOS 27", then only for older games | Apple developer documentation |
| GitHub runners | `macos-15-intel` and `macos-26-intel` exist. macOS 15 images are unsupported after 2027-11-29 | `actions/runner-images` |

Node support ends before Rust support does. A binary for this target has a tested Node until early 2028, and a supported release line until 2029-04-30. The alternative does not extend that. It removes the need for a binary whose build and test machines are going away.

## Threshold

**Switch** when an Intel Mac and x64 Node under Rosetta both meet these limits:

1. `node --test test/*.test.mjs` passes, with no type or text mismatch.
2. `bench/macosX64.mjs` prints "thresholds met on this host". After an edit, completions and errors must take at most 0.6 times as long as today for both the Market and the 100-function contract. The first call in a new process must take at most 50 ms longer than today's binary.

**Stay** if either machine misses an editor limit, or if a type mismatch turns up that the generator cannot fix.

I set these limits after a noisy trial run on Linux and loosened them then. The editor limit was 0.5, and the first call had to be within 1.25 times today's binary. The final Linux run gives 0.46, 0.48, 0.17 and 0.17 for the editor, which would also meet 0.5. The first call takes 2.9 times as long as today's binary, which would miss 1.25, but the difference is 5 ms.

## Limits

- Nothing was run on macOS, on Intel or under Rosetta.
- Editor times are for TypeScript 6 through its language service API. TypeScript 7's editor server was not measured.
- The published ABIs show that signatures fail, not how many developers call them. npm download counts were not reachable.
- The registry check overrides the platform on Linux. It exercises npm's and the loader's logic, not macOS.
- Overloads are typed as a union of argument lists, as today, so an error message covers all of them.
- Parameter names that are not JavaScript identifiers appear as `arg0`, `arg1` and so on.
- The repository pins Rust 1.98.0. The binaries here were built with 1.100.1.
- The GitHub API refused anonymous access, so I could not check for open pull requests on this subject.
