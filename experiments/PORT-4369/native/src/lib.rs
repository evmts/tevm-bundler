//! Lean native codegen: same output as `@tevm/runtime`, read from the artifacts JSON in one pass.
//!
//! Unlike `packages/runtime-rs` it does not build typed Foundry contracts, decode bytecode
//! to bytes and encode it again. Artifact numbers are copied as written, and lone
//! surrogate escapes are rejected; solc emits neither in `abi`, `userdoc` or `evm`.

mod emit;
mod input;

use napi_derive::napi;

/// Same signature as the export of `@tevm/runtime-rs`.
#[napi(catch_unwind)]
pub fn generate_runtime_js(
    contracts_json: String,
    module_type: String,
    include_bytecode: bool,
    contract_package: String,
) -> napi::Result<String> {
    emit::module(
        &contracts_json,
        &module_type.to_lowercase(),
        include_bytecode,
        &contract_package,
    )
    .map_err(|message| napi::Error::new(napi::Status::InvalidArg, message))
}
