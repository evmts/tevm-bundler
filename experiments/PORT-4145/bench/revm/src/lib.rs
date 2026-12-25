//! revm behind a C ABI: the strongest native rival for the in-process engine.
use revm::{
    bytecode::Bytecode,
    context::{Context, TxEnv},
    context_interface::result::ExecutionResult,
    database::{CacheDB, EmptyDB},
    primitives::{Address, Bytes, TxKind, U256},
    state::AccountInfo,
    ExecuteCommitEvm, ExecuteEvm, MainBuilder, MainContext,
};

type Db = CacheDB<EmptyDB>;
type Ctx = Context<
    revm::context::BlockEnv,
    TxEnv,
    revm::context::CfgEnv,
    Db,
>;
pub struct Host {
    evm: revm::MainnetEvm<Ctx>,
}

/// The same addresses the JavaScript engines use.
const fn pattern(a: u8, b: u8) -> Address {
    Address::new([a, b, a, b, a, b, a, b, a, b, a, b, a, b, a, b, a, b, a, b])
}
const TO: Address = pattern(0x5e, 0x1f);
const FROM: Address = pattern(0xca, 0x11);

/// # Safety
/// `code` must point to `len` readable bytes.
#[no_mangle]
pub unsafe extern "C" fn host_new(code: *const u8, len: usize) -> *mut Host {
    let code = Bytes::copy_from_slice(std::slice::from_raw_parts(code, len));
    let mut db = Db::default();
    let bytecode = Bytecode::new_raw(code);
    db.insert_account_info(
        TO,
        AccountInfo::new(U256::ZERO, 1, bytecode.hash_slow(), bytecode),
    );
    let evm = Context::mainnet()
        .with_db(db)
        .modify_cfg_chained(|c| {
            c.disable_nonce_check = true;
            c.tx_gas_limit_cap = Some(u64::MAX);
        })
        .build_mainnet();
    Box::into_raw(Box::new(Host { evm }))
}

/// Runs one call and keeps its state. Returns output length, or -1 - length on failure.
///
/// # Safety
/// `host` comes from `host_new`; `data` and `out` are valid for the given sizes.
#[no_mangle]
pub unsafe extern "C" fn host_call(host: *mut Host, data: *const u8, len: usize, out: *mut u8) -> i32 {
    let tx = TxEnv {
        caller: FROM,
        kind: TxKind::Call(TO),
        gas_limit: 30_000_000,
        data: Bytes::copy_from_slice(std::slice::from_raw_parts(data, len)),
        ..Default::default()
    };
    let (ok, output) = match (*host).evm.transact_one(tx) {
        Ok(ExecutionResult::Success { output, .. }) => (true, output.into_data()),
        Ok(ExecutionResult::Revert { output, .. }) => (false, output),
        _ => (false, Bytes::new()),
    };
    std::ptr::copy_nonoverlapping(output.as_ptr(), out, output.len());
    if ok { output.len() as i32 } else { -1 - output.len() as i32 }
}

/// Makes the current state the one `host_reset` returns to.
///
/// # Safety
/// `host` comes from `host_new`.
#[no_mangle]
pub unsafe extern "C" fn host_commit(host: *mut Host) {
    (*host).evm.commit_inner();
}

/// Discards everything since the last commit.
///
/// # Safety
/// `host` comes from `host_new`.
#[no_mangle]
pub unsafe extern "C" fn host_reset(host: *mut Host) {
    let _ = (*host).evm.finalize();
}
