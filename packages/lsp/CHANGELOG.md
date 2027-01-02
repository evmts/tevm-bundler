# @tevm/lsp

## 1.1.0

### Patch Changes

- [`3c621d4`](https://github.com/evmts/tevm-bundler/commit/3c621d44109909513c463fd15c6cdab34a38a386) Thanks [@roninjin10](https://github.com/roninjin10)! - Fix two path-confinement defects.

  - `@tevm/bundler-cache`: a module in a project directory named `__external__` shared its cache directory with the out-of-workspace module of the same path, so the cache could return the wrong contract. An in-workspace first segment matching `/^_*__external__$/` is now stored with a leading `_`.
  - `@tevm/resolutions`: on POSIX a remapped import such as `lib/..\..\etc/passwd` passed the remapping confinement check and resolved outside its target. Backslashes are now converted to `/` before the path is resolved, so resolved import paths never contain `.` or `..` segments.
  - `@tevm/lsp`: `hashText` moved to its own module with tests. Behavior is unchanged.

- [#15](https://github.com/evmts/tevm-bundler/pull/15) [`7afd3b2`](https://github.com/evmts/tevm-bundler/commit/7afd3b21eacb262d469393643d6eeb4c93cd92ad) Thanks [@roninjin10](https://github.com/roninjin10)! - Fix `tevm-lsp` exiting when a contract is opened or edited.

  - A contract below the project root, such as `src/A.sol`, ended the server. The server now uses the nearest config in the contract's directory or a parent directory, resolves `libs`, `remappings` and `cacheDir` from there, and applies the defaults when there is no config.
  - An edit that does not compile, or an invalid config, ended the server. The error is now logged and the last view that compiled is kept.

- [`9e99fb6`](https://github.com/evmts/tevm-bundler/commit/9e99fb6e7f26a62bbe5297161440264ea936296f) Thanks [@roninjin10](https://github.com/roninjin10)! - Enable TypeScript hover, completion and definition for Solidity contract imports. Include TypeScript at runtime and omit compiled test files from the package.

- Updated dependencies [[`0e74f87`](https://github.com/evmts/tevm-bundler/commit/0e74f87c2212a0b251f326af721979fb136c9915), [`79f6cda`](https://github.com/evmts/tevm-bundler/commit/79f6cda9f53eb7fabea73c8e42552200bd2a5f5d), [`3c621d4`](https://github.com/evmts/tevm-bundler/commit/3c621d44109909513c463fd15c6cdab34a38a386), [`166aaa5`](https://github.com/evmts/tevm-bundler/commit/166aaa540c11731fde19879908c3595d2bb5505e), [`4ac2339`](https://github.com/evmts/tevm-bundler/commit/4ac2339d2bbd87bae02e2dce763198a6ecba3405), [`fba26fb`](https://github.com/evmts/tevm-bundler/commit/fba26fbc3090876567dbc7016c1fa53949bdd9a5), [`aadb005`](https://github.com/evmts/tevm-bundler/commit/aadb00571bf4663a14fe64439f7bab6cec0bad1f), [`787d685`](https://github.com/evmts/tevm-bundler/commit/787d685324cf8a22db37cb7e3663e9d16643458f), [`949ac15`](https://github.com/evmts/tevm-bundler/commit/949ac1514114d4e5abbdd22a2bf197aad7a3fdc3), [`c35a5ca`](https://github.com/evmts/tevm-bundler/commit/c35a5cad4f72420b5942522aeed7a22afcf3d52e), [`65e3086`](https://github.com/evmts/tevm-bundler/commit/65e3086e7770a3a7e74c4c0923569e65e7f0f41e)]:
  - @tevm/config@1.1.0
  - @tevm/base-bundler@1.1.0
  - @tevm/bundler-cache@1.1.0

## 1.0.0

### Patch Changes

- Updated dependencies [[`59c0a3d`](https://github.com/evmts/tevm-bundler/commit/59c0a3d71d7dd9b44d5daf289c6dfcdc6640077e)]:
  - @tevm/base-bundler@1.0.0
  - @tevm/bundler-cache@1.0.0
  - @tevm/config@1.0.0

## 1.0.0-rc.151

### Patch Changes

- 2d9d44b: bumping potentially one last time before release
- 725f0ae: Bug fixes to lots of packages done with ai and no changeset
- Updated dependencies [2d9d44b]
- Updated dependencies [725f0ae]
  - @tevm/base-bundler@1.0.0-rc.151
  - @tevm/bundler-cache@1.0.0-rc.151
  - @tevm/config@1.0.0-rc.151
  - @tevm/tsconfig@1.0.0-rc.151
  - @tevm/tsupconfig@1.0.0-rc.151

## 1.0.0-next.148

### Patch Changes

- c337f69: Internal release
- Updated dependencies [c337f69]
  - @tevm/config@1.0.0-next.148
  - @tevm/tsupconfig@1.0.0-next.148

## 1.0.0-next.146

### Patch Changes

- c1a3cda: pnpm up --latest all packages
- Updated dependencies [c1a3cda]
  - @tevm/config@1.0.0-next.146
  - @tevm/tsupconfig@1.0.0-next.146

## 1.0.0-next.142

### Patch Changes

- 407646e: BUmp every package
- Updated dependencies [407646e]
  - @tevm/config@1.0.0-next.142
  - @tevm/tsconfig@1.0.0-next.142
  - @tevm/tsupconfig@1.0.0-next.142

## 1.0.0-next.131

### Patch Changes

- e91acbc: Improved docs testcoverage and jsdoc of all packages
- Updated dependencies [e91acbc]
  - @tevm/config@1.0.0-next.131
  - @tevm/tsconfig@1.0.0-next.131
  - @tevm/tsupconfig@1.0.0-next.131

## 1.0.0-next.128

### Patch Changes

- bc0c4a1: Rerelease packages
- Updated dependencies [bc0c4a1]
  - @tevm/config@1.0.0-next.128
  - @tevm/tsconfig@1.0.0-next.128
  - @tevm/tsupconfig@1.0.0-next.128

## 1.0.0-next.124

### Patch Changes

- Updated dependencies [7248dbf]
  - @tevm/config@1.0.0-next.124

## 1.0.0-next.118

### Patch Changes

- bfba3e7: Updated every dependency in entire tevm monorepo to latest
- Updated dependencies [bfba3e7]
  - @tevm/config@1.0.0-next.118
  - @tevm/tsupconfig@1.0.0-next.118

## 1.0.0-next.117

### Patch Changes

- b53712d: Fixed typo in package.json that eliminated tevm ability to treeshake
- Updated dependencies [b53712d]
  - @tevm/config@1.0.0-next.117
  - @tevm/tsupconfig@1.0.0-next.117
  - @tevm/tsconfig@1.0.0-next.117

## 1.0.0-next.109

### Patch Changes

- Updated dependencies [4c9746e]
  - @tevm/config@1.0.0-next.109
  - @tevm/tsupconfig@1.0.0-next.109

## 2.0.0-next.102

### Patch Changes

- Updated dependencies [[`6bd9e85`](https://github.com/evmts/tevm-monorepo/commit/6bd9e851d9c79a247e48217976c60350e84bdee6)]:
  - @tevm/config@2.0.0-next.102

## 2.0.0-next.101

### Patch Changes

- Updated dependencies [[`fcdaf43`](https://github.com/evmts/tevm-monorepo/commit/fcdaf43922716f718288b9e0aff1fb4328fe8b5f)]:
  - @tevm/config@2.0.0-next.101

## 1.1.0-next.96

### Patch Changes

- [#1301](https://github.com/evmts/tevm-monorepo/pull/1301) [`59268b2`](https://github.com/evmts/tevm-monorepo/commit/59268b2e00423ba8f9ddf6fa89ea0070ae1023a6) Thanks [@roninjin10](https://github.com/roninjin10)! - Added sideEffect: false to package.json for better tree shaking support

- Updated dependencies [[`59268b2`](https://github.com/evmts/tevm-monorepo/commit/59268b2e00423ba8f9ddf6fa89ea0070ae1023a6)]:
  - @tevm/config@1.1.0-next.96
  - @tevm/tsupconfig@1.1.0-next.96
  - @tevm/tsconfig@1.1.0-next.96

## 2.0.0-next.86

### Patch Changes

- Updated dependencies [[`b1f0504`](https://github.com/evmts/tevm-monorepo/commit/b1f0504a6be9abf08faa029e7b40fb53666293e8)]:
  - @tevm/config@2.0.0-next.86
  - @tevm/tsupconfig@2.0.0-next.86

## 2.0.0-next.80

### Patch Changes

- [#1221](https://github.com/evmts/tevm-monorepo/pull/1221) [`b0b63d2`](https://github.com/evmts/tevm-monorepo/commit/b0b63d22076f35d76898ab1094ece9668ceef95d) Thanks [@roninjin10](https://github.com/roninjin10)! - Bump bundler

- Updated dependencies [[`b0b63d2`](https://github.com/evmts/tevm-monorepo/commit/b0b63d22076f35d76898ab1094ece9668ceef95d)]:
  - @tevm/config@2.0.0-next.80
  - @tevm/tsconfig@2.0.0-next.80
  - @tevm/tsupconfig@2.0.0-next.80

## 2.0.0-next.79

### Patch Changes

- [#1219](https://github.com/evmts/tevm-monorepo/pull/1219) [`a8070b7`](https://github.com/evmts/tevm-monorepo/commit/a8070b769da6695d5e27569809f8ac86866b081d) Thanks [@roninjin10](https://github.com/roninjin10)! - Making sure every package releases

- [#1213](https://github.com/evmts/tevm-monorepo/pull/1213) [`84a6d9c`](https://github.com/evmts/tevm-monorepo/commit/84a6d9caae5e72246933d72e8721d466b238cf81) Thanks [@roninjin10](https://github.com/roninjin10)! - Upgraded all dependencies except effect to latest

- Updated dependencies [[`2ecbdd2`](https://github.com/evmts/tevm-monorepo/commit/2ecbdd2cbc89e5932339866ed969d84b0eb1eb9f), [`a8070b7`](https://github.com/evmts/tevm-monorepo/commit/a8070b769da6695d5e27569809f8ac86866b081d), [`84a6d9c`](https://github.com/evmts/tevm-monorepo/commit/84a6d9caae5e72246933d72e8721d466b238cf81)]:
  - @tevm/config@2.0.0-next.79
  - @tevm/tsconfig@2.0.0-next.79
  - @tevm/tsupconfig@2.0.0-next.79

## 1.1.0-next.77

### Patch Changes

- [#1200](https://github.com/evmts/tevm-monorepo/pull/1200) [`398daa0`](https://github.com/evmts/tevm-monorepo/commit/398daa059ed1c4373200da1a114ef07d156b207d) Thanks [@roninjin10](https://github.com/roninjin10)! - Rerelease tevm packages

- Updated dependencies [[`398daa0`](https://github.com/evmts/tevm-monorepo/commit/398daa059ed1c4373200da1a114ef07d156b207d)]:
  - @tevm/config@1.1.0-next.77
  - @tevm/tsconfig@1.1.0-next.77
  - @tevm/tsupconfig@1.1.0-next.77

## 1.1.0-next.74

### Patch Changes

- [#1186](https://github.com/evmts/tevm-monorepo/pull/1186) [`7765446`](https://github.com/evmts/tevm-monorepo/commit/7765446beec1391a00f3d3dd8d015d5205e0371a) Thanks [@roninjin10](https://github.com/roninjin10)! - Moved files around to colocate code better. Some packages are disappearing

  - Tevm/Zod is now part of Tevm/actions
  - Tevm/actions-types moved to Tevm/actions
  - Tevm/procedures-types moved to Tevm/procedures

- Updated dependencies [[`7765446`](https://github.com/evmts/tevm-monorepo/commit/7765446beec1391a00f3d3dd8d015d5205e0371a)]:
  - @tevm/config@1.1.0-next.74
  - @tevm/tsupconfig@1.1.0-next.74
  - @tevm/tsconfig@1.1.0-next.74

## 1.1.0-next.72

### Minor Changes

- [`4094ead`](https://github.com/evmts/tevm-monorepo/commit/4094eadc105790d4e4046187772a8cdbf28c0ef9) - Fix changesets

### Patch Changes

- [#1177](https://github.com/evmts/tevm-monorepo/pull/1177) [`3a06dbd`](https://github.com/evmts/tevm-monorepo/commit/3a06dbd3892dff10436741a03364d37b763f3c32) Thanks [@roninjin10](https://github.com/roninjin10)! - Upgraded all dependencies to latest

- Updated dependencies [[`3a06dbd`](https://github.com/evmts/tevm-monorepo/commit/3a06dbd3892dff10436741a03364d37b763f3c32), [`4094ead`](https://github.com/evmts/tevm-monorepo/commit/4094eadc105790d4e4046187772a8cdbf28c0ef9)]:
  - @tevm/config@1.1.0-next.72
  - @tevm/tsupconfig@1.1.0-next.72
  - @tevm/tsconfig@1.1.0-next.72

## 1.1.0-next.69

### Patch Changes

- [#1163](https://github.com/evmts/tevm-monorepo/pull/1163) [`eb80103`](https://github.com/evmts/tevm-monorepo/commit/eb80103442991a0bbe8342f1e237cb52b1a8cc9e) Thanks [@roninjin10](https://github.com/roninjin10)! - Fix bad publish

- Updated dependencies [[`eb80103`](https://github.com/evmts/tevm-monorepo/commit/eb80103442991a0bbe8342f1e237cb52b1a8cc9e)]:
  - @tevm/config@1.1.0-next.69
  - @tevm/tsconfig@1.1.0-next.69
  - @tevm/tsupconfig@1.1.0-next.69

## 1.1.0-next.60

### Patch Changes

- [#1127](https://github.com/evmts/tevm-monorepo/pull/1127) [`1314a07`](https://github.com/evmts/tevm-monorepo/commit/1314a0770007dd3aa8a4762ddbec62ac60c1dfb6) Thanks [@roninjin10](https://github.com/roninjin10)! - Fixed bad release from lack of changeset

- Updated dependencies [[`1314a07`](https://github.com/evmts/tevm-monorepo/commit/1314a0770007dd3aa8a4762ddbec62ac60c1dfb6)]:
  - @tevm/config@1.1.0-next.60
  - @tevm/tsconfig@1.1.0-next.60
  - @tevm/tsupconfig@1.1.0-next.60

## 1.1.0-next.52

### Patch Changes

- [#1088](https://github.com/evmts/tevm-monorepo/pull/1088) [`65e4089`](https://github.com/evmts/tevm-monorepo/commit/65e40891fca12fc7fde5d1e177527cd70b28cb1f) Thanks [@roninjin10](https://github.com/roninjin10)! - Fixed bug with failing to include changeset for tx package. Bumping every package just to be safe

- Updated dependencies [[`65e4089`](https://github.com/evmts/tevm-monorepo/commit/65e40891fca12fc7fde5d1e177527cd70b28cb1f)]:
  - @tevm/config@1.1.0-next.52
  - @tevm/tsconfig@1.1.0-next.52
  - @tevm/tsupconfig@1.1.0-next.52

## 1.1.0-next.47

### Patch Changes

- [#1064](https://github.com/evmts/tevm-monorepo/pull/1064) [`85d9143`](https://github.com/evmts/tevm-monorepo/commit/85d9143262396416a5d94b527f7bd3148ab51069) Thanks [@roninjin10](https://github.com/roninjin10)! - Fixed test-utils package being mistakedly private

- Updated dependencies [[`85d9143`](https://github.com/evmts/tevm-monorepo/commit/85d9143262396416a5d94b527f7bd3148ab51069)]:
  - @tevm/config@1.1.0-next.47
  - @tevm/tsconfig@1.1.0-next.47
  - @tevm/tsupconfig@1.1.0-next.47

## 1.0.0-next.41

### Patch Changes

- Updated dependencies [[`7c976f0895ca102e42d784475fd72de6cc4a6bc0`](https://github.com/evmts/tevm-monorepo/commit/7c976f0895ca102e42d784475fd72de6cc4a6bc0)]:
  - @tevm/config@1.0.0-next.41

## 1.0.0-next.40

### Patch Changes

- [#962](https://github.com/evmts/tevm-monorepo/pull/962) [`64c3c6dd09c236c516b117a506380028c3154c4a`](https://github.com/evmts/tevm-monorepo/commit/64c3c6dd09c236c516b117a506380028c3154c4a) Thanks [@roninjin10](https://github.com/roninjin10)! - Added docs for all packages to https://tevm.sh

- Updated dependencies [[`64c3c6dd09c236c516b117a506380028c3154c4a`](https://github.com/evmts/tevm-monorepo/commit/64c3c6dd09c236c516b117a506380028c3154c4a)]:
  - @tevm/config@1.0.0-next.40
  - @tevm/tsconfig@1.0.0-next.40
  - @tevm/tsupconfig@1.0.0-next.40

## 1.0.0-next.28

### Patch Changes

- [#913](https://github.com/evmts/tevm-monorepo/pull/913) [`06268ffeebaec950d1606732c4eb6fd5f9bb77d5`](https://github.com/evmts/tevm-monorepo/commit/06268ffeebaec950d1606732c4eb6fd5f9bb77d5) Thanks [@roninjin10](https://github.com/roninjin10)! - Fixed bug with packages linking to older versions of tevm

- Updated dependencies [[`06268ffeebaec950d1606732c4eb6fd5f9bb77d5`](https://github.com/evmts/tevm-monorepo/commit/06268ffeebaec950d1606732c4eb6fd5f9bb77d5)]:
  - @tevm/config@1.0.0-next.28
  - @tevm/tsconfig@1.0.0-next.28
  - @tevm/tsupconfig@1.0.0-next.28

## 1.0.0-next.23

### Patch Changes

- [#862](https://github.com/evmts/tevm-monorepo/pull/862) [`f217fa4dc2f730cc109940ef36872229ae9f26d3`](https://github.com/evmts/tevm-monorepo/commit/f217fa4dc2f730cc109940ef36872229ae9f26d3) Thanks [@roninjin10](https://github.com/roninjin10)! - - Renamed MemoryTevm MemoryClient
  - Renamed TevmClient HttpClient
  - Replaced @tevm/actions-types package with @tevm/actions-types, @tevm/client-types, and @tevm/procedures-types packages
  - Moved errors to @tevm/errors
  - Moved bundler packages out of tevm and to @tevm/bundler package
  - Minimized packages exposed in tevm package
  - Fixed bug with missing types exports
- Updated dependencies [[`f217fa4dc2f730cc109940ef36872229ae9f26d3`](https://github.com/evmts/tevm-monorepo/commit/f217fa4dc2f730cc109940ef36872229ae9f26d3)]:
  - @tevm/config@1.0.0-next.23
  - @tevm/tsconfig@1.0.0-next.23
  - @tevm/tsupconfig@1.0.0-next.23

## 1.0.0-next.21

### Patch Changes

- Updated dependencies [[`a9be5009`](https://github.com/evmts/tevm-monorepo/commit/a9be5009bb642c35b3a405c0be888b85d398c56e), [`c7a314cc`](https://github.com/evmts/tevm-monorepo/commit/c7a314cc71e28774dc5f03b0c9c8c578a2dda3f7), [`d1affad0`](https://github.com/evmts/tevm-monorepo/commit/d1affad04b0f3acaa801176301ec03b5f3247225)]:
  - @tevm/config@1.0.0-next.21
