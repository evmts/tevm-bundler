---
"@tevm/solc": patch
"@tevm/compiler": patch
---

Ship the pinned Solidity compiler as a runtime dependency and forward import callbacks for both object and JSON string input. Correct the metadata methods and model checker types. Reuse injected solc-js builds when their release matches the requested compiler version.
