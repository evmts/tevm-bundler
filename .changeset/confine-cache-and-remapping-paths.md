---
'@tevm/bundler-cache': patch
'@tevm/resolutions': patch
'@tevm/lsp': patch
---

Fix two path-confinement defects.

- `@tevm/bundler-cache`: a module in a project directory named `__external__` shared its cache directory with the out-of-workspace module of the same path, so the cache could return the wrong contract. An in-workspace first segment matching `/^_*__external__$/` is now stored with a leading `_`.
- `@tevm/resolutions`: on POSIX a remapped import such as `lib/..\..\etc/passwd` passed the remapping confinement check and resolved outside its target. Backslashes are now converted to `/` before the path is resolved, so resolved import paths never contain `.` or `..` segments.
- `@tevm/lsp`: `hashText` moved to its own module with tests. Behavior is unchanged.
