# PORT-4229: one live symbol graph for Solidity and TypeScript

Experiment for `packages/vscode` (Tevm Language Features). It changes nothing in production and is not a workspace
package. It borrows `typescript`, `solc` and `@tevm/runtime` from the packages next to it.

**Decision: EXPERIMENT.** The threshold that turns it into SWITCH or STAY is at the end.

## The job

A developer changes a contract and wants to know, before saving or compiling, which TypeScript calls just broke. Then
they want to jump to the code, or rename it everywhere, in both languages. A file that is being typed does not
compile most of the time, so the answer has to work on code that does not compile.

## What exists today

Checked at `d967a8fc2cb4131ea44c42ede222133ba9324f7b` with Node 22.24.0. The repository asks for Node 26, which was
not available.

- The extension's server bundle exits at start-up with `ReferenceError: Functions is not defined`. `jsel` (through
  `solc-typed-ast`) assigns an undeclared variable, and esbuild makes the bundle strict because the shared tsconfig
  sets `alwaysStrict`. Building with `alwaysStrict: false` fixes the start-up. The benchmark measures both builds.
- After that repair, `SolFile` reads `tevm.config.json` from the directory of each `.sol` file and the process exits when
  there is none. The benchmark adds those files so that today's server can run.
- `SolFile.mappings` is empty and its diagnostics provider returns `[]`, so no feature reaches a `.sol` file. The first
  edit that does not compile throws `Compilation failed` and ends the process.
- `@tevm/ts-plugin` shows caller errors once a contract that compiles is saved. Its go to definition looks for
  `Contract.read().fn`, and `read` is no longer a function in `@tevm/contract` 1.0.1, so it finds nothing.
- The extension contributes no `languages` entry for `solidity`. Without another Solidity extension, VS Code would not
  match its document selector. This was read from the manifest, not tested in VS Code.

## The three designs

| | How it answers |
| --- | --- |
| Today | solc runs on every update and its output becomes a TypeScript file |
| Best on the current stack (`--index=solc`) | solc's AST and ABI, the last good result kept and shifted across edits |
| Candidate (`--index=live`) | an error-tolerant Solidity reader and binder, with solc in a worker for `.sol` diagnostics |

solc returns no AST and no ABI for a file with an error. The second design can therefore keep old answers but cannot
answer about code written since the last successful compile. That limit is the reason for the third design.

The second and third designs share one server, one TypeScript layer and one client, so the index is the only difference.

- `src/syntax.mjs` reads Solidity and always returns the declarations it can recover.
- `src/index.mjs` resolves names, references, override families and ABIs per file, and recomputes what an edit can reach.
- `src/workspace.mjs` feeds the ABIs to the existing `generateRuntime`, maps TypeScript calls back to Solidity and renames.
- `src/server.mjs` speaks LSP over stdio.

Two rules keep it honest. A name that cannot be resolved is reported as unresolved, and a rename that touches one is
refused. Every rename is applied in memory first and refused if any other reference changes meaning or TypeScript
reports a new error.

## Results

`bench/compare.mjs`, 12 rounds, Node 22.24.0, four shared 2.1 GHz Xeon vCPUs, load 0.4 at the start. The large project
adds 60 synthetic modules to the import graph of the edited contract. Milliseconds are median / 95th percentile.

| Task | Extension today | Extension, start-up repaired | ts-plugin, after saving | Best on current stack | Candidate |
| --- | --- | --- | --- | --- | --- |
| Server starts | no | yes | yes | yes | yes |
| TypeScript call to Solidity definition | no | nothing | nothing | correct | correct |
| Solidity to Solidity definition | no | nothing | not available | correct | correct |
| References of an overridden function | no | 0 of 8 | 0 of 8 | 8 of 8 | 8 of 8 |
| Rename across both languages | no | not offered | not offered | compiles, 2 ms | compiles, 345 ms |
| Caller error, contract compiles | no | never | 175 / 314 | 221 / 740 | 183 / 227 |
| Same, large project | no | never | 667 / 857 | 694 / 935 | 346 / 513 |
| Caller error while another function is unfinished (one run) | no | never | never | never | 179 |
| Same, large project (one run) | no | never | never | never | 395 |
| Definition from code typed since the last compile | no | server exits | not available | 0 of 31 | 31 of 31 |
| Keystrokes survived while typing a function | no | 5 of 144 | not available | 144 of 144 | 144 of 144 |
| Two definitions after a keystroke, large project | no | server exits | not available | 263 / 442 | 6 / 13 |

A body edit that keeps the ABI caused no caller error in any design. On a small project that compiles, the candidate is
not meaningfully faster than the other designs, because type checking takes most of the time. Its rename is slower because
it verifies the result first.

`bench/accuracy.mjs` compares the live index with solc 0.8.39 on eight published source trees: OpenZeppelin 5.6.1 and
its upgradeable edition, Solady 0.1.27, Solmate 6.8.0, Uniswap v4-core 1.0.2, PRBMath 4.2.5, ERC721A 4.3.0 and
account-abstraction 0.8.0, without their tests and mocks.

| Check | Equal to solc |
| --- | --- |
| Contract ABIs | 687 of 687 |
| References | 48,486 of 48,486 |
| After deleting one random token in a body: solc returns an AST or ABI | 0 of 480 files |
| After the same deletion: the index keeps the ABI | 503 of 505 contracts |
| After the same deletion: references outside the function keep their meaning | 47,001 of 47,042 |

The first runs on Uniswap and account-abstraction found three bugs (named mapping getters, library functions that overload
contract functions, and functions named through another contract). They were fixed, so the numbers for those two trees
are not independent. The upgradeable tree imports the OpenZeppelin one, so its contracts and references are counted twice.

`bench/renames.mjs` tried 300 random renames in five of these trees. 293 were offered and solc accepted all of them. Seven
were refused because the declaration lives in a dependency.

## Run it

From the repository root, after `pnpm install` and `pnpm --filter '@tevm/vscode...' --filter '@tevm/ts-plugin...' build`:

```bash
node experiments/PORT-4229/demo.mjs
node --test experiments/PORT-4229/test/*.test.mjs
node experiments/PORT-4229/bench/compare.mjs --rounds=12 --scale=0,60
node experiments/PORT-4229/bench/accuracy.mjs --mutations=60 <directory with .sol files>
node experiments/PORT-4229/bench/renames.mjs --count=60 <directory with .sol files>
```

`accuracy.mjs --sabotage` and `renames.mjs --naive` are negative controls: both must report failures. The scripts write
temporary projects to the system temporary directory, or to `PORT_4229_TMP`.

## Limits

- Nothing ran inside VS Code. The numbers are for language servers driven over stdio, without editor or rendering time.
- The slice has diagnostics, definition, references and rename. It has no completion, hover or signature help.
- NatSpec is not carried into the generated types, and `import * as X` aliases cannot be navigated or renamed.
- TypeScript is mapped for `contract.read`, `.write` and `.events` member access. Struct keys and event argument names
  are not mapped; a rename that would break them is refused.
- solc diagnostics are published for the edited file, not for the files that import it.
- Only syntax accepted by solc 0.8.39 was checked. Older dialects were not.

## Threshold

SWITCH the extension to this design when all of these hold on ten projects that were not used here:

1. Every contract ABI and every reference equals solc's on the unmodified sources.
2. At least 1000 random renames are offered and none of them fails to compile.
3. In VS Code, the 95th percentile from keystroke to caller error is under 500 ms while another function is unfinished.

Go back to STAY, and build the second design instead, if a mismatch in 1 or 2 remains after one round of fixes, or if solc
starts returning an AST and ABI for files with errors.
