# TEVM Bundler: three short captioned videos

Silent 1280x720, 30 fps videos about [evmts/tevm-bundler](https://github.com/evmts/tevm-bundler)
at commit `d967a8fc2cb4131ea44c42ede222133ba9324f7b`. Figures were read on 25 December 2026.

| Video | Length | Question it answers |
| --- | --- | --- |
| `state` | 89.5 s | Where does the project stand, and who uses it? |
| `product` | 89 s | How do I import a Solidity contract in a Vite build and prove it works? |
| `engineering` | 85 s | What happens inside when `Counter.s.sol` is imported? |

Captions are drawn into the picture, stored as an optional subtitle track in each MP4, and written to
`captions/*.vtt`. No audio is used. All drawings are original. Short code excerpts come from the project
(MIT license).

## Render and check

Needs Python 3.10 or later, Pillow 13.0.0, ffmpeg with libx264 (6.1.1 used), and the Liberation and
JetBrains Mono fonts under `/usr/share/fonts/truetype`. Change `FONT_ROOT` in `kit.py` if yours are elsewhere.

```sh
pip install -r requirements.txt
python3 render.py --out /tmp/videos                    # all three, one ffmpeg thread
python3 render.py --out /tmp/videos --frame 30 state   # one preview frame
python3 check.py                                       # captions, clipping, overlaps
python3 check.py --source CHECKOUT                     # also compares quoted code with the project
python3 check.py --videos /tmp/videos --sheets /tmp/sheets
```

`CHECKOUT` is the project at the commit above, for example from
`https://codeload.github.com/evmts/tevm-bundler/tar.gz/d967a8fc2cb4131ea44c42ede222133ba9324f7b`.

## Rerun the demo

Needs Node 26 and pnpm 12.30.1. In the checkout:

```sh
pnpm install --frozen-lockfile --ignore-scripts --filter '@tevm/vite-plugin...' --filter '@tevm/unplugin...' --filter '@tevm/bundler-workspace'
pnpm --filter '@tevm/vite-plugin...' run build:dist
(cd packages/unplugin && pnpm exec vitest run src/e2e.spec.ts)
```

Then, from this directory, with the packages in `demo/package.json` installed in a directory `EVM`:

```sh
python3 demo/run_demo.py --repo CHECKOUT --work NEW_DIR --evm EVM
node demo/trace.mjs CHECKOUT NEW_DIR
```

Build times and artifact hashes depend on the machine and the project path.

## Files

- `state.py`, `product.py`, `engineering.py`: scenes and captions
- `kit.py`, `render.py`, `check.py`: drawing, encoding, checks
- `evidence.json`: every figure, with its source and date, and what was unavailable
- `demo/`: the tutorial run, the local EVM run, and the function trace

## Primary sources

- Project source at the commit above: `README.md`, `docs/architecture.md`, `bench/results/latest.json`,
  `packages/unplugin/src/e2e.spec.ts`, and the files named on screen
- Release dates: `https://registry.npmjs.org/@tevm%2fvite-plugin`
- Downloads and dependents: `https://registry.npmjs.org/-/v1/search?text=<package>&size=20`.
  These are rolling windows, so a later query returns different numbers.

## Limits

- GitHub stars, forks, contributors, issue counts and pull request states were not reachable. Neither was
  daily npm download history. The state video says so.
- The spec, theorem and benchmark figures are the maintainers' own. Of these, only the end-to-end spec
  (5 of 5 passed) and the benchmark (same output parity, different timings) were run again here.
- The tutorial was recorded with packages built from source. npm's `1.0.0-next.148` adapter printed the
  same output from `node dist/main.js`.
