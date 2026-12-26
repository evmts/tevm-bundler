---
'@tevm/compiler': minor
'@tevm/base-bundler': patch
---

Expose resolveEntryPath and resolveEntryPathSync and use them to key bare Solidity imports by the installed file. Sibling projects can share a cache without sharing unrelated ABIs. Installing a nearer copy also changes which file the bundler reads.
