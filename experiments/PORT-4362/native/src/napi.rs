//! The Node-API surface, declared by hand. Every `napi_*` symbol is exported by the host
//! executable, so the finished addon has no `DT_NEEDED` entry.

use crate::crew::Crew;
use crate::graph::{walk, Config, Failure, Module, Pool, Serial};
use crate::sys::Disk;
use alloc::boxed::Box;
use alloc::string::String;
use alloc::sync::Arc;
use alloc::vec::Vec;
use core::ffi::c_void;
use core::ptr::null_mut;

type Env = *mut c_void;
type Value = *mut c_void;
type Info = *mut c_void;
type Work = *mut c_void;
type Status = i32;
type Callback = unsafe extern "C" fn(Env, Info) -> Value;

const AUTO_LENGTH: usize = usize::MAX;
const TYPE_UNDEFINED: i32 = 0;
const TYPE_NULL: i32 = 1;
const TYPE_STRING: i32 = 4;
/// Helpers for one async call. libuv has four threads by default, and one runs the walk.
const HELPERS: u32 = 3;

extern "C" {
    fn napi_create_array_with_length(env: Env, length: usize, out: *mut Value) -> Status;
    fn napi_create_async_work(env: Env, resource: Value, name: Value, execute: unsafe extern "C" fn(Env, *mut c_void),
        complete: unsafe extern "C" fn(Env, Status, *mut c_void), data: *mut c_void, out: *mut Work) -> Status;
    fn napi_create_error(env: Env, code: Value, message: Value, out: *mut Value) -> Status;
    fn napi_create_function(env: Env, name: *const u8, length: usize, call: Callback, data: *mut c_void, out: *mut Value) -> Status;
    fn napi_create_object(env: Env, out: *mut Value) -> Status;
    fn napi_create_promise(env: Env, deferred: *mut *mut c_void, promise: *mut Value) -> Status;
    fn napi_create_string_latin1(env: Env, text: *const u8, length: usize, out: *mut Value) -> Status;
    fn napi_create_string_utf8(env: Env, text: *const u8, length: usize, out: *mut Value) -> Status;
    fn napi_create_uint32(env: Env, number: u32, out: *mut Value) -> Status;
    fn napi_delete_async_work(env: Env, work: Work) -> Status;
    fn napi_fatal_error(place: *const u8, place_length: usize, message: *const u8, length: usize) -> !;
    fn napi_get_array_length(env: Env, array: Value, out: *mut u32) -> Status;
    fn napi_get_cb_info(env: Env, info: Info, count: *mut usize, args: *mut Value, this: *mut Value, data: *mut *mut c_void) -> Status;
    fn napi_get_element(env: Env, array: Value, index: u32, out: *mut Value) -> Status;
    fn napi_get_value_string_utf8(env: Env, value: Value, out: *mut u8, size: usize, length: *mut usize) -> Status;
    fn napi_is_array(env: Env, value: Value, out: *mut bool) -> Status;
    fn napi_queue_async_work(env: Env, work: Work) -> Status;
    fn napi_reject_deferred(env: Env, deferred: *mut c_void, value: Value) -> Status;
    fn napi_resolve_deferred(env: Env, deferred: *mut c_void, value: Value) -> Status;
    fn napi_set_element(env: Env, array: Value, index: u32, value: Value) -> Status;
    fn napi_set_named_property(env: Env, object: Value, name: *const u8, value: Value) -> Status;
    fn napi_set_property(env: Env, object: Value, key: Value, value: Value) -> Status;
    fn napi_throw(env: Env, error: Value) -> Status;
    fn napi_throw_type_error(env: Env, code: *const u8, message: *const u8) -> Status;
    fn napi_typeof(env: Env, value: Value, out: *mut i32) -> Status;
}

pub fn fatal(file: &str, line: u32) -> ! {
    let message = alloc::format!("panic at {file}:{line}");
    // SAFETY: both strings are valid for their lengths.
    unsafe { napi_fatal_error(b"sol_imports".as_ptr(), 11, message.as_ptr(), message.len()) }
}

/// A Node-API call failed. A JavaScript exception is already pending, or will be made.
struct Broken;
type Js<T> = Result<T, Broken>;

/// A JavaScript environment on its own thread. Every method is only sound on that thread, which
/// is why the type is neither `Send` nor stored anywhere.
#[derive(Clone, Copy)]
struct Scope(Env);

fn ok(status: Status) -> Js<()> {
    if status == 0 {
        Ok(())
    } else {
        Err(Broken)
    }
}

impl Scope {
    fn make(self, build: impl FnOnce(*mut Value) -> Status) -> Js<Value> {
        let mut value = null_mut();
        ok(build(&mut value)).map(|()| value)
    }

    fn text(self, text: &[u8]) -> Js<Value> {
        // One byte per character needs no decoding, and almost all Solidity is ASCII.
        let create = if text.is_ascii() { napi_create_string_latin1 } else { napi_create_string_utf8 };
        // SAFETY: `text` is valid for its length.
        self.make(|out| unsafe { create(self.0, text.as_ptr(), text.len(), out) })
    }

    fn object(self) -> Js<Value> {
        self.make(|out| unsafe { napi_create_object(self.0, out) })
    }

    fn array(self, items: impl ExactSizeIterator<Item = Js<Value>>) -> Js<Value> {
        let array = self.make(|out| unsafe { napi_create_array_with_length(self.0, items.len(), out) })?;
        for (index, item) in items.enumerate() {
            ok(unsafe { napi_set_element(self.0, array, index as u32, item?) })?;
        }
        Ok(array)
    }

    fn set(self, object: Value, key: Value, value: Value) -> Js<()> {
        ok(unsafe { napi_set_property(self.0, object, key, value) })
    }

    fn kind(self, value: Value) -> Js<i32> {
        let mut kind = 0;
        ok(unsafe { napi_typeof(self.0, value, &mut kind) }).map(|()| kind)
    }

    fn string(self, value: Value) -> Js<String> {
        if self.kind(value)? != TYPE_STRING {
            return Err(Broken);
        }
        let mut length = 0;
        ok(unsafe { napi_get_value_string_utf8(self.0, value, null_mut(), 0, &mut length) })?;
        let mut bytes: Vec<u8> = Vec::with_capacity(length + 1);
        // SAFETY: the host writes at most `length` bytes and a NUL into the reserved space.
        ok(unsafe { napi_get_value_string_utf8(self.0, value, bytes.as_mut_ptr(), length + 1, &mut length) })?;
        unsafe { bytes.set_len(length) };
        String::from_utf8(bytes).map_err(|_| Broken)
    }

    /// A missing list is empty.
    fn list<T>(self, value: Value, item: impl Fn(Value) -> Js<T>) -> Js<Vec<T>> {
        if matches!(self.kind(value)?, TYPE_UNDEFINED | TYPE_NULL) {
            return Ok(Vec::new());
        }
        let (mut is_array, mut length) = (false, 0);
        ok(unsafe { napi_is_array(self.0, value, &mut is_array) })?;
        if !is_array {
            return Err(Broken);
        }
        ok(unsafe { napi_get_array_length(self.0, value, &mut length) })?;
        (0..length).map(|index| item(self.make(|out| unsafe { napi_get_element(self.0, value, index, out) })?)).collect()
    }

    fn request(self, info: Info) -> Js<Request> {
        let mut args = [null_mut(); 4];
        let mut count = args.len();
        ok(unsafe { napi_get_cb_info(self.0, info, &mut count, args.as_mut_ptr(), null_mut(), null_mut()) })?;
        let pair = |value| {
            let pair = self.list(value, |text| self.string(text))?;
            <[String; 2]>::try_from(pair).map(|[prefix, target]| (prefix, target)).map_err(|_| Broken)
        };
        Ok(Request {
            entry: self.string(args[0])?,
            code: self.string(args[1])?.into_bytes(),
            config: Config::new(self.list(args[2], pair)?, self.list(args[3], |text| self.string(text))?),
        })
    }

    fn error(self, failure: &Failure) -> Js<Value> {
        let message = self.text(failure.message.as_bytes())?;
        let code = self.text(b"ERR_SOLIDITY_IMPORT")?;
        let error = self.make(|out| unsafe { napi_create_error(self.0, code, message, out) })?;
        self.set(error, self.text(b"path")?, self.text(failure.file.as_bytes())?)?;
        for (name, number) in [(&b"line"[..], failure.line), (b"column", failure.column)] {
            self.set(error, self.text(name)?, self.make(|out| unsafe { napi_create_uint32(self.0, number as u32, out) })?)?;
        }
        Ok(error)
    }

    /// `Record<id, { id, code, rawCode, importedIds }>` in breadth-first order.
    fn graph(self, modules: &[Module]) -> Js<Value> {
        let keys = [&b"id"[..], b"code", b"rawCode", b"importedIds"];
        let [id_key, code_key, raw_key, imports_key] = keys.map(|key| self.text(key));
        let (id_key, code_key, raw_key, imports_key) = (id_key?, code_key?, raw_key?, imports_key?);
        let ids = modules.iter().map(|m| self.text(m.id.as_bytes())).collect::<Js<Vec<Value>>>()?;
        let result = self.object()?;
        for (module, &id) in modules.iter().zip(&ids) {
            let object = self.object()?;
            let raw = self.text(&module.raw)?;
            let code = module.code.as_ref().map_or(Ok(raw), |code| self.text(code))?;
            self.set(object, id_key, id)?;
            self.set(object, code_key, code)?;
            self.set(object, raw_key, raw)?;
            self.set(object, imports_key, self.array(module.targets.iter().map(|&target| Ok(ids[target])))?)?;
            self.set(result, id, object)?;
        }
        Ok(result)
    }

    /// `{ original, absolute, updated }[]` for the imports of the entry.
    fn imports(self, modules: &[Module]) -> Js<Value> {
        let keys = [&b"original"[..], b"absolute", b"updated"];
        let [original_key, absolute_key, updated_key] = keys.map(|key| self.text(key));
        let (original_key, absolute_key, updated_key) = (original_key?, absolute_key?, updated_key?);
        let entry = &modules[0];
        self.array(entry.imports.iter().zip(&entry.targets).map(|(import, &target)| {
            let object = self.object()?;
            let absolute = self.text(modules[target].id.as_bytes())?;
            self.set(object, original_key, self.text(&entry.raw[import.start + 1..import.end - 1])?)?;
            self.set(object, absolute_key, absolute)?;
            self.set(object, updated_key, absolute)?;
            Ok(object)
        }))
    }

    fn answer(self, outcome: &Outcome, deep: bool) -> Result<Js<Value>, Js<Value>> {
        match outcome {
            Ok(modules) if deep => Ok(self.graph(modules)),
            Ok(modules) => Ok(self.imports(modules)),
            Err(failure) => Err(self.error(failure)),
        }
    }

    fn bad_arguments(self) -> Value {
        let message = b"Expected (filePath: string, code: string, remappings?: [string, string][], libs?: string[])\0";
        // SAFETY: both strings are NUL-terminated.
        unsafe { napi_throw_type_error(self.0, b"ERR_INVALID_ARG_TYPE\0".as_ptr(), message.as_ptr()) };
        null_mut()
    }
}

type Outcome = Result<Vec<Module>, Failure>;

struct Request {
    entry: String,
    code: Vec<u8>,
    config: Config,
}

impl Request {
    fn run(&mut self, pool: &impl Pool, deep: bool) -> Outcome {
        walk(&Disk, pool, &self.entry, core::mem::take(&mut self.code), &self.config, deep)
    }
}

/// State of one asynchronous call. The walk fills `outcome` on a pool thread.
struct Job {
    request: Request,
    deep: bool,
    outcome: Option<Outcome>,
    deferred: *mut c_void,
    work: Work,
    crew: Arc<Crew>,
}

struct Helper {
    work: Work,
    crew: Arc<Crew>,
}

unsafe extern "C" fn walk_execute(_: Env, data: *mut c_void) {
    // SAFETY: Node-API gives `data` to one thread at a time.
    let job = &mut *(data as *mut Job);
    job.outcome = Some(job.request.run(&&*job.crew, job.deep));
    job.crew.close();
}

unsafe extern "C" fn walk_complete(env: Env, _: Status, data: *mut c_void) {
    // SAFETY: created by `Box::into_raw`, and this callback runs exactly once.
    let job = Box::from_raw(data as *mut Job);
    let scope = Scope(env);
    job.crew.close();
    if let Some(outcome) = &job.outcome {
        // The host is shutting down when a value cannot be created. Nobody waits for the promise then.
        let _ = match scope.answer(outcome, job.deep) {
            Ok(value) => value.and_then(|value| ok(napi_resolve_deferred(env, job.deferred, value))),
            Err(error) => error.and_then(|error| ok(napi_reject_deferred(env, job.deferred, error))),
        };
    }
    napi_delete_async_work(env, job.work);
}

unsafe extern "C" fn help_execute(_: Env, data: *mut c_void) {
    (*(data as *const Helper)).crew.help();
}

unsafe extern "C" fn help_complete(env: Env, _: Status, data: *mut c_void) {
    // SAFETY: created by `Box::into_raw`, and this callback runs exactly once.
    let helper = Box::from_raw(data as *mut Helper);
    napi_delete_async_work(env, helper.work);
}

impl Scope {
    fn start(self, request: Request, deep: bool) -> Js<Value> {
        let name = self.text(b"solidity-imports")?;
        let (mut deferred, mut promise) = (null_mut(), null_mut());
        ok(unsafe { napi_create_promise(self.0, &mut deferred, &mut promise) })?;
        let crew = Arc::new(Crew::new());
        let job = Box::into_raw(Box::new(Job { request, deep, outcome: None, deferred, work: null_mut(), crew: crew.clone() }));
        // SAFETY: `job` stays alive until `walk_complete`, or is taken back here when nothing was queued.
        unsafe {
            let created = napi_create_async_work(self.0, null_mut(), name, walk_execute, walk_complete, job as *mut c_void, &mut (*job).work);
            if created != 0 || napi_queue_async_work(self.0, (*job).work) != 0 {
                drop(Box::from_raw(job));
                return Err(Broken);
            }
        }
        for _ in 0..if deep { HELPERS } else { 0 } {
            let helper = Box::into_raw(Box::new(Helper { work: null_mut(), crew: crew.clone() }));
            // SAFETY: as above. The walk does not need helpers, so a failure here is ignored.
            unsafe {
                let created = napi_create_async_work(self.0, null_mut(), name, help_execute, help_complete, helper as *mut c_void, &mut (*helper).work);
                if created != 0 || napi_queue_async_work(self.0, (*helper).work) != 0 {
                    drop(Box::from_raw(helper));
                    break;
                }
            }
        }
        Ok(promise)
    }

    fn call_async(self, info: Info, deep: bool) -> Value {
        match self.request(info) {
            Ok(request) => self.start(request, deep).unwrap_or(null_mut()),
            Err(Broken) => self.bad_arguments(),
        }
    }

    fn call_sync(self, info: Info, deep: bool) -> Value {
        let Ok(mut request) = self.request(info) else {
            return self.bad_arguments();
        };
        match self.answer(&request.run(&Serial, deep), deep) {
            Ok(value) => value.unwrap_or(null_mut()),
            Err(error) => {
                if let Ok(error) = error {
                    unsafe { napi_throw(self.0, error) };
                }
                null_mut()
            }
        }
    }
}

unsafe extern "C" fn module_factory(env: Env, info: Info) -> Value {
    Scope(env).call_async(info, true)
}
unsafe extern "C" fn resolve_imports(env: Env, info: Info) -> Value {
    Scope(env).call_async(info, false)
}
unsafe extern "C" fn module_factory_sync(env: Env, info: Info) -> Value {
    Scope(env).call_sync(info, true)
}
unsafe extern "C" fn resolve_imports_sync(env: Env, info: Info) -> Value {
    Scope(env).call_sync(info, false)
}

/// # Safety
/// Called by the host with a live environment.
#[no_mangle]
pub unsafe extern "C" fn napi_register_module_v1(env: Env, exports: Value) -> Value {
    let functions: [(&[u8], Callback); 4] = [
        (b"moduleFactoryJs\0", module_factory),
        (b"resolveImportsJs\0", resolve_imports),
        (b"moduleFactorySync\0", module_factory_sync),
        (b"resolveImportsSync\0", resolve_imports_sync),
    ];
    for (name, call) in functions {
        let mut function = null_mut();
        if napi_create_function(env, name.as_ptr(), AUTO_LENGTH, call, null_mut(), &mut function) == 0 {
            napi_set_named_property(env, exports, name.as_ptr(), function);
        }
    }
    exports
}

#[no_mangle]
pub extern "C" fn node_api_module_get_api_version_v1() -> i32 {
    3
}
