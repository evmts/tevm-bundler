---
'@tevm/config': patch
---

Load the options on the `@tevm/ts-plugin` entry in `tsconfig.json` and `jsconfig.json`. `foundryProject`, `libs`, `remappings`, `debug` and `cacheDir` were dropped, so a project without a `tevm.config.json` always used the defaults. An option with an invalid value now fails with `InvalidConfigError`, as it does in `tevm.config.json`. Keys that are not Tevm options are still ignored.
