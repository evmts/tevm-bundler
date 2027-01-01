//! The Node-API surface. Node and Bun export these C functions themselves, so the addon's only
//! undefined symbols are supplied by whichever runtime loads it, whatever libc that uses.

use crate::graph::{self, Entry, Fault, Graph};
use crate::resolve::{normalize, parent, Config, Resolver};
use crate::{report, scan};
use alloc::vec::Vec;
use core::ffi::{c_char, c_void};
use core::ptr::null_mut;

type Env = *mut c_void;
type Value = *mut c_void;
type Status = i32;
type Callback = unsafe extern "C" fn(Env, *mut c_void) -> Value;

const OK: Status = 0;

extern "C" {
    fn napi_get_cb_info(
        env: Env,
        info: *mut c_void,
        argc: *mut usize,
        argv: *mut Value,
        this: *mut Value,
        data: *mut *mut c_void,
    ) -> Status;
    fn napi_get_value_string_utf8(
        env: Env,
        value: Value,
        buf: *mut c_char,
        size: usize,
        len: *mut usize,
    ) -> Status;
    fn napi_get_array_length(env: Env, value: Value, len: *mut u32) -> Status;
    fn napi_get_element(env: Env, value: Value, index: u32, out: *mut Value) -> Status;
    fn napi_set_element(env: Env, array: Value, index: u32, value: Value) -> Status;
    fn napi_create_array_with_length(env: Env, len: usize, out: *mut Value) -> Status;
    fn napi_create_string_utf8(
        env: Env,
        text: *const c_char,
        len: usize,
        out: *mut Value,
    ) -> Status;
    fn napi_create_string_latin1(
        env: Env,
        text: *const c_char,
        len: usize,
        out: *mut Value,
    ) -> Status;
    fn napi_create_uint32(env: Env, n: u32, out: *mut Value) -> Status;
    fn napi_create_function(
        env: Env,
        name: *const c_char,
        len: usize,
        f: Callback,
        data: *mut c_void,
        out: *mut Value,
    ) -> Status;
    fn napi_set_named_property(
        env: Env,
        object: Value,
        name: *const c_char,
        value: Value,
    ) -> Status;
    fn napi_throw_error(env: Env, code: *const c_char, message: *const c_char) -> Status;
    fn napi_is_exception_pending(env: Env, out: *mut bool) -> Status;
}

/// A failed Node-API call, or an error with a code and message.
enum Error {
    Api,
    Message(&'static [u8], Vec<u8>),
}

type Result<T> = core::result::Result<T, Error>;

fn check(status: Status) -> Result<()> {
    if status == OK {
        Ok(())
    } else {
        Err(Error::Api)
    }
}

#[derive(Clone, Copy)]
struct Js(Env);

impl Js {
    fn string(self, value: Value) -> Result<Vec<u8>> {
        let mut len = 0;
        // SAFETY: the first call only measures. The second writes `len` bytes and a NUL into
        // `len + 1` bytes of spare capacity.
        unsafe {
            check(napi_get_value_string_utf8(
                self.0,
                value,
                null_mut(),
                0,
                &mut len,
            ))?;
            let mut buf: Vec<u8> = Vec::with_capacity(len + 1);
            check(napi_get_value_string_utf8(
                self.0,
                value,
                buf.as_mut_ptr().cast(),
                len + 1,
                &mut len,
            ))?;
            buf.set_len(len);
            Ok(buf)
        }
    }

    fn strings(self, value: Value) -> Result<Vec<Vec<u8>>> {
        let mut len = 0;
        // SAFETY: out-parameters are live locals.
        check(unsafe { napi_get_array_length(self.0, value, &mut len) })?;
        (0..len)
            .map(|i| {
                let mut item = null_mut();
                check(unsafe { napi_get_element(self.0, value, i, &mut item) })?;
                self.string(item)
            })
            .collect()
    }

    fn text(self, bytes: &[u8]) -> Result<Value> {
        let mut out = null_mut();
        let (at, len) = (bytes.as_ptr().cast(), bytes.len());
        // SAFETY: the runtime copies `len` bytes. ASCII is valid Latin-1 and skips decoding.
        check(unsafe {
            if bytes.is_ascii() {
                napi_create_string_latin1(self.0, at, len, &mut out)
            } else {
                napi_create_string_utf8(self.0, at, len, &mut out)
            }
        })?;
        Ok(out)
    }

    fn number(self, n: usize) -> Result<Value> {
        let mut out = null_mut();
        // SAFETY: the out-parameter is a live local.
        check(unsafe { napi_create_uint32(self.0, n as u32, &mut out) })?;
        Ok(out)
    }

    fn array(self, items: impl ExactSizeIterator<Item = Result<Value>>) -> Result<Value> {
        let mut out = null_mut();
        // SAFETY: the out-parameter is a live local and every index is in range.
        check(unsafe { napi_create_array_with_length(self.0, items.len(), &mut out) })?;
        for (i, item) in items.enumerate() {
            check(unsafe { napi_set_element(self.0, out, i as u32, item?) })?;
        }
        Ok(out)
    }

    fn config(self, remappings: Value, libs: Value) -> Result<Config> {
        let mut flat = self.strings(remappings)?.into_iter();
        let mut pairs = Vec::new();
        while let (Some(prefix), Some(target)) = (flat.next(), flat.next()) {
            pairs.push((prefix, target));
        }
        Ok(Config {
            remappings: pairs,
            libs: self.strings(libs)?,
        })
    }
}

fn failure(path: &[u8], fault: &Fault) -> Error {
    let mut message = Vec::new();
    report::fault(&mut message, path, fault);
    Error::Message(report::code(fault), message)
}

/// Runs `body` with exactly `N` arguments and turns its error into a JavaScript exception.
unsafe fn call<const N: usize>(
    env: Env,
    info: *mut c_void,
    body: impl FnOnce(Js, [Value; N]) -> Result<Value>,
) -> Value {
    let mut args = [null_mut(); N];
    let mut argc = N;
    let status = napi_get_cb_info(
        env,
        info,
        &mut argc,
        args.as_mut_ptr(),
        null_mut(),
        null_mut(),
    );
    let error = match check(status).and_then(|()| body(Js(env), args)) {
        Ok(value) => return value,
        Err(error) => error,
    };
    let mut pending = false;
    napi_is_exception_pending(env, &mut pending);
    if !pending {
        let (code, mut message) = match error {
            Error::Api => (
                &b"SOLGRAPH_ARGUMENT"[..],
                b"unexpected argument type".to_vec(),
            ),
            Error::Message(code, message) => (code, message),
        };
        let mut code = code.to_vec();
        code.push(0);
        message.retain(|&b| b != 0);
        message.push(0);
        napi_throw_error(env, code.as_ptr().cast(), message.as_ptr().cast());
    }
    null_mut()
}

/// `resolveImports(path, code, remappings, libs)` returns `[original, absolute, ...]`.
unsafe extern "C" fn resolve_imports(env: Env, info: *mut c_void) -> Value {
    call(env, info, |js, [path, code, remappings, libs]| {
        let path = js.string(path)?;
        let source = js.string(code)?;
        let mut resolver = Resolver::new(js.config(remappings, libs)?);
        let mut literals = Vec::new();
        scan::scan(&source, &mut literals)
            .map_err(|error| failure(&path, &Fault::Syntax(error)))?;
        let is_dir = crate::sys::stat(&path).is_ok_and(|stat| !stat.is_file());
        let dir = if is_dir {
            &path
        } else {
            parent(&path).unwrap_or(&path)
        };
        let normal = normalize(dir);
        let mut out = Vec::with_capacity(literals.len() * 2);
        for literal in literals {
            let raw = literal.text(&source);
            let import = scan::decode(raw, literal.start as usize + 1)
                .map_err(|error| failure(&path, &Fault::Syntax(error)))?;
            let found = resolver.resolve(dir, &normal, &import).map_err(|why| {
                failure(
                    &path,
                    &Fault::Unresolved {
                        import: import.to_vec(),
                        why,
                    },
                )
            })?;
            out.push(js.text(raw));
            out.push(js.text(&found));
        }
        js.array(out.into_iter())
    })
}

/// `moduleFactory(path, code, remappings, libs)` returns `[id, code, rawCode, importedIds, ...]`.
unsafe extern "C" fn module_factory(env: Env, info: *mut c_void) -> Value {
    call(env, info, |js, [path, code, remappings, libs]| {
        let entry = Entry {
            path: js.string(path)?,
            source: Some(js.string(code)?),
        };
        let mut resolver = Resolver::new(js.config(remappings, libs)?);
        let graph = Graph::load(&mut resolver, Vec::from([entry]), true, true);
        if let Some(node) = graph.nodes.iter().find(|node| node.fault.is_some()) {
            return Err(node
                .fault
                .as_ref()
                .map_or(Error::Api, |fault| failure(&node.path, fault)));
        }
        let ids: Vec<Value> = graph
            .nodes
            .iter()
            .map(|node| js.text(&node.path))
            .collect::<Result<_>>()?;
        let mut out = Vec::with_capacity(ids.len() * 4);
        for (node, &id) in graph.nodes.iter().zip(&ids) {
            let raw = js.text(&node.source)?;
            let code = if node.edges.is_empty() {
                raw
            } else {
                let targets = node.edges.iter().map(|edge| {
                    (
                        edge.literal,
                        edge.spelling
                            .as_deref()
                            .unwrap_or(&graph.nodes[edge.target].path),
                    )
                });
                js.text(&scan::rewrite(&node.source, targets))?
            };
            let imported = js.array(node.edges.iter().map(|edge| match &edge.spelling {
                Some(path) => js.text(path),
                None => Ok(ids[edge.target]),
            }))?;
            out.extend([Ok(id), Ok(code), Ok(raw), Ok(imported)]);
        }
        js.array(out.into_iter())
    })
}

/// `graph(roots, changed, remappings, libs)` returns
/// `[paths, importsByPath, entries, affected, faults]`, where files are indexes into `paths`
/// and `faults` is `[file, code, message, ...]`.
unsafe extern "C" fn load_graph(env: Env, info: *mut c_void) -> Value {
    call(env, info, |js, [roots, changed, remappings, libs]| {
        let roots = js.strings(roots)?;
        let changed = js.strings(changed)?;
        let mut resolver = Resolver::new(js.config(remappings, libs)?);
        let read_error = |(path, errno): (Vec<u8>, i32)| {
            let mut message = Vec::new();
            report::io(&mut message, &path, errno);
            Error::Message(b"SOLGRAPH_READ", message)
        };
        let files = graph::expand(&mut resolver, &roots).map_err(read_error)?;
        let entries = files
            .into_iter()
            .map(|path| Entry { path, source: None })
            .collect();
        let graph = Graph::load(&mut resolver, entries, false, false);
        let affected = graph
            .affected(&mut resolver, &changed)
            .map_err(|errno| read_error((b"changed file".to_vec(), errno)))?;
        let paths = js.array(graph.nodes.iter().map(|node| js.text(&node.path)))?;
        let imports = js.array(
            graph
                .nodes
                .iter()
                .map(|node| js.array(node.edges.iter().map(|edge| js.number(edge.target)))),
        )?;
        let entries = js.array(graph.entries.iter().map(|&id| js.number(id)))?;
        let affected = js.array(affected.iter().map(|&i| js.number(graph.entries[i])))?;
        let mut faults = Vec::new();
        for (id, node) in graph.nodes.iter().enumerate() {
            if let Some(fault) = &node.fault {
                let mut message = Vec::new();
                report::fault(&mut message, &node.path, fault);
                faults.extend([
                    js.number(id),
                    js.text(report::code(fault)),
                    js.text(&message),
                ]);
            }
        }
        let faults = js.array(faults.into_iter())?;
        js.array(
            [paths, imports, entries, affected, faults]
                .into_iter()
                .map(Ok),
        )
    })
}

/// Both runtimes look this symbol up after loading the file.
#[no_mangle]
pub unsafe extern "C" fn napi_register_module_v1(env: Env, exports: Value) -> Value {
    let functions: [(&[u8], Callback); 3] = [
        (b"resolveImports\0", resolve_imports),
        (b"moduleFactory\0", module_factory),
        (b"graph\0", load_graph),
    ];
    for (name, callback) in functions {
        let mut function = null_mut();
        let name = name.as_ptr().cast();
        if napi_create_function(env, name, usize::MAX, callback, null_mut(), &mut function) == OK {
            napi_set_named_property(env, exports, name, function);
        }
    }
    exports
}

#[no_mangle]
pub extern "C" fn node_api_module_get_api_version_v1() -> i32 {
    8
}
