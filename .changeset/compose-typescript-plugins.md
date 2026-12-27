---
'@tevm/ts-plugin': patch
---

Keep earlier TypeScript plugins active, resolve Solidity sidecars and refresh generated types when imported contracts change. Fix definition spans, public getters and event names. Match the ESM and CommonJS plugin types to the runtime exports, ship the configuration dependency and support brace and absolute globs in `tevm-gen`.
