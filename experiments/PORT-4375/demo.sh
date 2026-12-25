#!/usr/bin/env bash
# Compiles the fixture project with no JavaScript runtime involved. Run `. DIR/env.sh` first (see setup.sh).
set -euo pipefail
demo=$(mktemp -d "$PORT_SCRATCH/demo-XXXXXX")
cp -r "$PORT_PROJECT"/{src,lib,remappings.txt,tsconfig.json} "$demo"
ln -s "$PORT_PROJECT/node_modules" "$demo/node_modules"
run() { echo; echo "\$ tevmc $*"; (cd "$demo" && env -i "$TEVMC" "$@" --solc "$TEVMC_SOLC" --quiet --stats); }

echo "tevmc: $(wc -c < "$TEVMC") bytes, needs a dynamic loader: $(readelf -lW "$TEVMC" | grep -c INTERP || true)"
run gen
echo '# the same project, checked out again with new file times'
touch "$demo"/src/*.sol "$demo"/lib/units/*.sol
run gen
echo; ls -l "$demo"/src/*.ts
echo; grep -m1 -A6 'constant\|as const' "$demo/src/Vault.s.sol.ts" | cut -c1-110
