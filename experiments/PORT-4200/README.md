# PORT-4200: sealed import graph

Runs three designs for `@tevm/resolutions` on the same Solidity projects.

- `today`: the production pipeline, called from `packages/*/src`.
- `improved`: still rewrites import paths, but to project-relative names, and keeps an edit map for editors.
- `sealed`: leaves every source file untouched and passes the resolution to solc as remappings.

Install the workspace with `pnpm install`, then add `solc@0.8.39`, `effect`, `resolve`, `js-sha3` and
`@openzeppelin/contracts@5.6.1` to a `node_modules` directory above this folder. Node 22.15 or later is needed.

```sh
node --test test/sealedGraph.test.js
node src/demo.js
ROUNDS=30 node src/bench.js
```

Set `FORGE_BIN` to a `forge` binary to compare with a real Foundry build. Without it, that test is skipped and the
benchmark prints `unmeasured`. Projects are written to the system temp directory, or to `PORT_4200_TMP`, and are left
there for inspection. Nothing uses the network.
