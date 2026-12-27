# Solc release IDs

To look up a new compiler version, run this command from `packages/solc` with the desired version.

```bash
pnpm solc:version 0.8.39
```

The script installs the specified compiler in a temporary npm project, reads its version and removes the temporary directory. It prints the release ID and creates a patch note in `.changeset`. A failed lookup leaves no note. If the note already exists, review it before retrying because the script will never overwrite it.

## Update the release list

1. Add the version number to `SolcVersions` in `src/solcTypes.ts`.
2. Add the mapping to `Releases` in `src/solcTypes.ts` and `releases` in `src/solc.js`.
3. Update the pinned `solc` runtime dependency in `package.json` and refresh the workspace lockfile.
4. Run the package tests and regenerate the API docs using `pnpm generate:docs`.

## Manual lookup

In a temporary npm project with the desired version installed, run `node -p "require('solc').version()"`.
For example, `0.8.39+commit.ce47f2c8.Emscripten.clang` gives the release ID `v0.8.39+commit.ce47f2c8`. Omit the platform suffix and file extension. The loader adds `.js` to the ID when requesting the compiler. Follow the steps above and add a patch changeset for `@tevm/solc`.
