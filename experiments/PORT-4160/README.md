# PORT-4160: config that repairs itself from the imports

An experiment beside `packages/effect`. It changes no package and writes nothing to the projects it reads.

**Decision: EXPERIMENT.** Do not switch. Ship the tolerant reader idea on the current stack first.

## What `packages/effect` is today

- It is an internal helper with one consumer, `@tevm/config`, which uses `parseJson` and `logAllErrors`. `fileExists`, `resolveSync`, `resolveAsync` and `createRequireEffect` have no importer in this repository.
- The npm name has moved on. `@tevm/effect@2.0.1` (`latest`) is published from `evmts/tevm-effect` and is an EVM node with a different API. This directory is 1.x, tagged `legacy`.
- Its users are therefore the people who hit `@tevm/config`: anyone importing `.sol` through a bundler plugin, the TypeScript plugin, the language server or `tevm-gen`.

## The unmet job

"My Solidity import stopped working. Get me building again." Today one missing comma stops the build with `Invalid json detected` and `level=ERROR message={}`. `parseJson` had the offset and dropped it, and `logAllErrors` prints an empty object. An unresolved import says "Please check your remappings and libraries".

## Designs compared

| Design | Idea |
| --- | --- |
| today | The production loader and resolver, unmodified. Also run with a real `forge` through `foundryProject`. |
| improved | Best current stack: same parser, keep positions, report every problem, keep valid settings, fill gaps by folder convention or with a real `forge`. |
| evidence | Treat the config as a hypothesis and the project's imports as the evidence. Find the folder under which every import sharing a prefix exists. Accept it only if the package name matches, the content is unique, and the importing file is entitled to that copy. Otherwise explain and refuse. |

## Results

A contract counts as usable when every import it reaches resolves to the correct source. "Wrong" means that everything resolved but to different source, which is a silent error. The correct source is what the project publishes in its remappings. Where that is silent, it is what the importing library publishes, or on the fresh split whatever forge prints. That last rule favours forge. Each project is put through its published config, no remappings, JSON syntax errors, a misspelled option, and every remapping dropped, misspelled or pointed at the wrong folder.

| Projects | today | today + forge | improved | improved + forge | evidence |
| --- | --- | --- | --- | --- | --- |
| fresh held-out (`holdout2.json`, 4) | 908/1788 | 1081/1788 | 1423/1788 | 1529/1788 | **1739/1788** |
| first held-out (`holdout.json`, 3) | 2433/3474 | 2546/3474 | 2875/3474 | 2970/3474 | 3303/3474 |
| `corpus.json`, eval (2) | 2782/3870 | 2872/3870 | 3303/3870 | 3388/3870 | 3766/3870 |
| `corpus.json`, dev (4) | 687/1806 | 865/1806 | 1487/1806 | 1585/1806 | 1806/1806 |
| wrong, all states and controls | 0 | 50 | 51 | 50 | **0** |

Read the totals with care, because the mix of faults is synthetic and each project weighs by its number of remappings:

- Syntax and option errors go from 0% to 100% with the improved current stack alone. This is the largest and cheapest gain.
- For published configs, missing remappings and dropped remappings on the fresh split, evidence gets 548/596 and improved + forge 545/596. That is a tie. On the first held-out split forge is slightly ahead (1003 to 990 of 1158).
- The lead over forge is in misspelled or misplaced targets (743 against 536 of 744 on the fresh split), in needing no forge install, and in never choosing a version silently.

### Revision history

Revision 1 **failed** on the first held-out split: 3436/3474 repaired but 27 wrong, and 46 with controls. It chose the nearest of two OpenZeppelin versions. Before that, the eval split's absent-library control had caught 24 wrong. Revision 2 refuses whenever versions differ, and only the fresh split is unseen data for it. The `evidence+accept` column in the benchmark applies the suggestions it refuses, and is wrong in 160 cases. That is why they are not applied.

### End to end

`compile.mjs` passes each config to the production bundler and the real solc 0.8.39. On OpenZeppelin upgradeable with a missing comma and a misspelled target, today rejects the config, improved fails with `ENOENT`, and evidence yields typed `ERC20Upgradeable` and `AccessManagerUpgradeable`.

### Latency

Shared 4-core machine, Node 22.24, 200 contracts, 15 samples, warm page cache, p50/p95 in ms:

| Library files | State | today | today + forge | improved | evidence |
| --- | --- | --- | --- | --- | --- |
| 10,000 | healthy | 3.7/9.3 | 17.2/19.2 | 3.6/9.1 | 2.8/4.1 |
| 10,000 | no remappings | 13.1/14.7 | 28.6/34.3 | 12.8/17.2 | 26.2/30.0 |
| 40,000 | no remappings | 13.1/19.7 | 32.0/37.3 | 13.1/17.4 | 38.7/50.5 |

Only evidence resolves the imports in the "no remappings" rows. The other three leave all 200 unresolved, because the prefixes do not follow a folder convention.

## Threshold

SWITCH only if, on at least 20 projects fixed before the run and checked out with their own submodule commits, evidence has 0 wrong contracts, repairs at least 95% of repairable states, beats improved + forge by at least 5 points on published, missing and dropped remappings, and stays under 100 ms p95 at 10,000 files. The fresh split meets the first two and the last, and misses the third (0.5 points). STAY, and drop the inference, if any wrong contract appears.

## Reproduce

From a checkout after `pnpm install`. No package needs building.

```bash
cd experiments/PORT-4160
node --test test.mjs                            # Node 22.24 and 26.15.1
node demo.mjs                                   # three config mistakes, every design, real solc
node fetch.mjs /tmp/c && node bench.mjs /tmp/c --forge "$(command -v forge)"
node fetch.mjs /tmp/h holdout.json && node bench.mjs /tmp/h --corpus holdout.json
node fetch.mjs /tmp/f holdout2.json && node bench.mjs /tmp/f --corpus holdout2.json --verbose
node scale.mjs /tmp/scale
node doctor.mjs <project> <contracts-dir>       # your own project, read only
```

## Limits

- Libraries sit at one pinned commit chosen for this experiment, not at each project's submodule commits.
- One import of a file that does not exist blocks repair of the other imports in the same folder group.
- `context:prefix=target` remappings are read as a literal prefix, as in production. Production remappings are global, so a project whose libraries need two versions under one prefix cannot be expressed.
- Exact pragmas such as `0.8.26` fail in the bundled solc 0.8.39 in every design.
- Not measured: Windows, macOS, symlinked pnpm layouts, a live editor session, real users.
