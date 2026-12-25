//! The best improvement found on today's stack: `../native`'s resolver behind napi-rs and `std`.
//! It separates the value of the algorithm from the value of dropping libc.

use napi::bindgen_prelude::{Array, AsyncTask, Object};
use napi::{Env, Error, Result, ScopedTask, Status};
use napi_derive::napi;
use sol_imports::graph::{walk, Config, Errno, Fs, Module, Serial};
use std::io::{ErrorKind, Read};
use std::os::unix::fs::OpenOptionsExt;

// musl's own allocator is slow under threads. This is the usual remedy.
#[cfg(feature = "mimalloc")]
#[global_allocator]
static HEAP: mimalloc::MiMalloc = mimalloc::MiMalloc;

#[cfg(target_arch = "aarch64")]
const O_NOFOLLOW: i32 = 0o100000;
#[cfg(target_arch = "x86_64")]
const O_NOFOLLOW: i32 = 0o400000;
const O_NONBLOCK: i32 = 0o4000;

struct Disk;

fn errno(error: std::io::Error) -> Errno {
    match error.kind() {
        ErrorKind::InvalidInput => Errno::EINVAL,
        _ => Errno(error.raw_os_error().unwrap_or(5)),
    }
}

impl Fs for Disk {
    fn read(&self, path: &str, follow: bool) -> std::result::Result<Vec<u8>, Errno> {
        let flags = O_NONBLOCK | if follow { 0 } else { O_NOFOLLOW };
        let mut file = std::fs::OpenOptions::new().read(true).custom_flags(flags).open(path).map_err(errno)?;
        let meta = file.metadata().map_err(errno)?;
        if !meta.is_file() {
            return Err(Errno::EISDIR);
        }
        let mut bytes = Vec::with_capacity(meta.len() as usize + 1);
        file.read_to_end(&mut bytes).map_err(errno)?;
        Ok(bytes)
    }
    fn readlink(&self, path: &str) -> std::result::Result<String, Errno> {
        // `std` reports EINVAL, "not a link", as `InvalidInput` too.
        let target = std::fs::read_link(path).map_err(errno)?;
        target.into_os_string().into_string().map_err(|_| Errno::EILSEQ)
    }
    fn cwd(&self) -> std::result::Result<String, Errno> {
        let path = std::env::current_dir().map_err(errno)?;
        path.into_os_string().into_string().map_err(|_| Errno::EILSEQ)
    }
}

type Remappings = Option<Vec<(String, String)>>;

pub struct Request {
    entry: String,
    code: String,
    config: Config,
}

impl Request {
    fn new(entry: String, code: String, remappings: Remappings, libs: Option<Vec<String>>) -> Self {
        let config = Config::new(remappings.unwrap_or_default(), libs.unwrap_or_default());
        Request { entry, code, config }
    }

    fn run(&mut self, deep: bool) -> Result<Vec<Module>> {
        let code = std::mem::take(&mut self.code).into_bytes();
        walk(&Disk, &Serial, &self.entry, code, &self.config, deep)
            .map_err(|failure| Error::new(Status::GenericFailure, failure.message))
    }
}

fn text(bytes: &[u8]) -> Result<&str> {
    std::str::from_utf8(bytes).map_err(|error| Error::new(Status::InvalidArg, error.to_string()))
}

fn graph<'env>(env: &'env Env, modules: &[Module]) -> Result<Object<'env>> {
    let mut graph = Object::new(env)?;
    for module in modules {
        let mut item = Object::new(env)?;
        let raw = env.create_string(text(&module.raw)?)?;
        let code = match &module.code {
            Some(code) => env.create_string(text(code)?)?,
            None => raw,
        };
        item.set("id", module.id.as_str())?;
        item.set("code", code)?;
        item.set("rawCode", raw)?;
        item.set("importedIds", module.targets.iter().map(|&target| modules[target].id.as_str()).collect::<Vec<_>>())?;
        graph.set(module.id.as_str(), item)?;
    }
    Ok(graph)
}

fn imports<'env>(env: &'env Env, modules: &[Module]) -> Result<Array<'env>> {
    let entry = &modules[0];
    let mut items = Vec::with_capacity(entry.imports.len());
    for (import, &target) in entry.imports.iter().zip(&entry.targets) {
        let mut item = Object::new(env)?;
        item.set("original", text(&entry.raw[import.start + 1..import.end - 1])?)?;
        item.set("absolute", modules[target].id.as_str())?;
        item.set("updated", modules[target].id.as_str())?;
        items.push(item);
    }
    Array::from_vec(env, items)
}

pub struct GraphTask(Request);
impl<'task> ScopedTask<'task> for GraphTask {
    type Output = Vec<Module>;
    type JsValue = Object<'task>;
    fn compute(&mut self) -> Result<Self::Output> {
        self.0.run(true)
    }
    fn resolve(&mut self, env: &'task Env, output: Self::Output) -> Result<Self::JsValue> {
        graph(env, &output)
    }
}

pub struct ImportsTask(Request);
impl<'task> ScopedTask<'task> for ImportsTask {
    type Output = Vec<Module>;
    type JsValue = Array<'task>;
    fn compute(&mut self) -> Result<Self::Output> {
        self.0.run(false)
    }
    fn resolve(&mut self, env: &'task Env, output: Self::Output) -> Result<Self::JsValue> {
        imports(env, &output)
    }
}

#[napi]
pub fn module_factory_js(path: String, code: String, remappings: Remappings, libs: Option<Vec<String>>) -> AsyncTask<GraphTask> {
    AsyncTask::new(GraphTask(Request::new(path, code, remappings, libs)))
}

#[napi]
pub fn resolve_imports_js(path: String, code: String, remappings: Remappings, libs: Option<Vec<String>>) -> AsyncTask<ImportsTask> {
    AsyncTask::new(ImportsTask(Request::new(path, code, remappings, libs)))
}

#[napi]
pub fn module_factory_sync<'env>(
    env: &'env Env,
    path: String,
    code: String,
    remappings: Remappings,
    libs: Option<Vec<String>>,
) -> Result<Object<'env>> {
    graph(env, &Request::new(path, code, remappings, libs).run(true)?)
}
