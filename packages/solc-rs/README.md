# @tevm/solc-rs

Use the Rust crate `tevm_solc_rs` to compile Solidity Standard JSON with a
local `solc` executable. It accepts typed inputs and returns the compiler's
contracts and diagnostics. For the JavaScript compiler API, see
[@tevm/solc](../solc/README.md).

## Compile SimpleStorage

Use the [workspace Rust toolchain](../../rust-toolchain.toml) and a native
Solidity compiler matching the example's `^0.8.20` pragma. From
`packages/solc-rs`, run

```sh
cargo check --locked --features examples --example basic_usage
solc --version
cargo run --locked --features examples --example basic_usage
```

The first command checks the [complete Rust example](src/examples/basic_usage.rs)
without invoking Solidity. The last command compiles the contract and prints
its ABI and a bytecode preview. If `solc` is outside your search path, set
`SOLC_PATH` to its absolute executable path before running the example.

## Use the crate in a workspace

Add a path dependency from a sibling crate.

```toml
[dependencies]
tevm_solc_rs = { path = "../solc-rs" }
```

`Solc::new` takes the executable path and a version string. The executable
determines the compiler version. The synchronous `compile` method accepts
a borrowed input.

```rust
use std::path::PathBuf;
use tevm_solc_rs::{Solc, SolcError, SolcInputDescription, SolcOutput};

fn compile(path: PathBuf, input: &SolcInputDescription) -> Result<SolcOutput, SolcError> {
    let compiler = Solc::new(path, String::new());
    compiler.compile(input)
}
```

Solidity errors return `Err(SolcError::CompilationError(_))`. On success,
check `output.errors` for warnings and informational diagnostics.
Request `abi` and `evm.bytecode.object` in the output selection to get
both fields. See [the compiler interface](src/solc.rs) and
[the public types](src/lib.rs).

For `SolcLanguage::SolidityAST`, set each source's `ast` instead of `content`.

[MIT license](../../LICENSE)
