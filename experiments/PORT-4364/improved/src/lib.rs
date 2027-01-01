//! The strongest version of today's stack that keeps its shape: napi-rs, `std`, Solar and one
//! binary per libc. It keeps the current resolver and adds what a whole-repository query needs:
//! a shared visited set, Solar's lexer instead of its parser, memoised package lookups, worker
//! threads and mimalloc. The query and its result match the candidate's `graph`.

use napi::{Error, Result, Status};
use napi_derive::napi;
use solar::ast::token::{BinOpToken, Delimiter};
use solar::ast::StrKind;
use solar::parse::lexer::{
    token::{RawLiteralKind, RawToken, RawTokenKind},
    unescape::try_parse_string_literal,
    Cursor,
};
use std::collections::{BTreeSet, HashMap, HashSet, VecDeque};
use std::fs::File;
use std::os::fd::AsRawFd;
use std::path::{absolute, Path, PathBuf};
use std::sync::Mutex;
use tevm_resolutions_rs::{resolve_import_path, Config};

#[global_allocator]
static ALLOCATOR: mimalloc::MiMalloc = mimalloc::MiMalloc;

/// Below this many files a level is faster on the calling thread.
const PARALLEL_THRESHOLD: usize = 64;
/// Files each thread opens before their turn, the same read-ahead the candidate has.
const AHEAD: usize = 64;

#[napi(object)]
pub struct Graph {
    pub files: Vec<String>,
    pub imports: Vec<Vec<u32>>,
    pub entries: Vec<String>,
    pub affected: Vec<String>,
    pub errors: Vec<Fault>,
}

#[napi(object)]
pub struct Fault {
    pub file: String,
    pub message: String,
}

fn directive<'a>(
    tokens: &mut impl Iterator<Item = (usize, RawToken)>,
    src: &'a str,
) -> std::result::Result<&'a str, String> {
    let fail = || Err("malformed import".to_owned());
    let mut next = || tokens.next().ok_or("malformed import");
    let ident = |(at, token): (usize, RawToken)| {
        (token.kind == RawTokenKind::Ident).then(|| &src[at..at + token.len as usize])
    };
    let mut token = next()?;
    let mut named = false;
    match token.1.kind {
        RawTokenKind::BinOp(BinOpToken::Star) => {
            if ident(next()?) != Some("as") || ident(next()?).is_none() {
                return fail();
            }
            named = true;
        }
        RawTokenKind::OpenDelim(Delimiter::Brace) => {
            while next()?.1.kind != RawTokenKind::CloseDelim(Delimiter::Brace) {}
            named = true;
        }
        _ => {}
    }
    if named {
        if ident(next()?) != Some("from") {
            return fail();
        }
        token = next()?;
    }
    let (at, literal) = token;
    let RawTokenKind::Literal {
        kind:
            RawLiteralKind::Str {
                kind: StrKind::Str,
                terminated: true,
            },
    } = literal.kind
    else {
        return fail();
    };
    while next()?.1.kind != RawTokenKind::Semi {}
    Ok(&src[at + 1..at + literal.len as usize - 1])
}

/// Decoded import paths of `src`, and the first problem found.
fn imports(src: &str) -> (Vec<String>, Option<String>) {
    let mut out = Vec::new();
    let mut depth = 0i64;
    let mut fault = None;
    let mut tokens = Cursor::new(src).with_position().filter(|(_, token)| {
        !matches!(
            token.kind,
            RawTokenKind::Whitespace
                | RawTokenKind::LineComment { .. }
                | RawTokenKind::BlockComment {
                    terminated: true,
                    ..
                }
        )
    });
    while let Some((at, token)) = tokens.next() {
        match token.kind {
            RawTokenKind::OpenDelim(Delimiter::Brace) => depth += 1,
            RawTokenKind::CloseDelim(Delimiter::Brace) => depth -= 1,
            RawTokenKind::BlockComment { .. }
            | RawTokenKind::Literal {
                kind:
                    RawLiteralKind::Str {
                        terminated: false, ..
                    },
            } => {
                fault.get_or_insert_with(|| "unterminated token".to_owned());
            }
            RawTokenKind::Ident if depth == 0 && &src[at..at + token.len as usize] == "pragma" => {
                // The tokens of a pragma are free text up to the `;`.
                if !tokens.any(|(_, token)| token.kind == RawTokenKind::Semi) {
                    fault.get_or_insert_with(|| "unterminated pragma".to_owned());
                }
            }
            RawTokenKind::Ident if depth == 0 && &src[at..at + token.len as usize] == "import" => {
                match directive(&mut tokens, src) {
                    Ok(raw) => {
                        let mut bad = raw.is_empty();
                        let bytes = try_parse_string_literal(raw, StrKind::Str, |_, _| bad = true);
                        match String::from_utf8(bytes.into_owned()) {
                            Ok(path) if !bad => out.push(path),
                            _ => {
                                fault.get_or_insert_with(|| "invalid import path".to_owned());
                            }
                        }
                    }
                    Err(message) => {
                        fault.get_or_insert(message);
                        break;
                    }
                }
            }
            _ => {}
        }
    }
    if depth != 0 {
        fault.get_or_insert_with(|| "unbalanced braces".to_owned());
    }
    (out, fault)
}

type Memo = Mutex<HashMap<(PathBuf, String), Option<PathBuf>>>;

struct Loaded {
    targets: Vec<PathBuf>,
    fault: Option<String>,
}

/// Opens a file and asks the kernel to start reading it, without waiting for the disk.
fn open_ahead(path: &Path) -> std::io::Result<File> {
    let file = File::open(path)?;
    // SAFETY: takes no pointers. This is a hint: failure only means no read-ahead.
    unsafe { libc::posix_fadvise(file.as_raw_fd(), 0, 0, libc::POSIX_FADV_WILLNEED) };
    Ok(file)
}

fn load_all(paths: &[PathBuf], config: &Config, memo: &Memo) -> Vec<Loaded> {
    let mut opened = VecDeque::with_capacity(AHEAD);
    let mut waiting = paths.iter();
    paths
        .iter()
        .map(|path| {
            let room = AHEAD - opened.len();
            opened.extend(waiting.by_ref().take(room).map(|path| open_ahead(path)));
            let ahead = opened.pop_front().and_then(std::io::Result::ok);
            load(path, ahead, config, memo)
        })
        .collect()
}

fn load(path: &Path, ahead: Option<File>, config: &Config, memo: &Memo) -> Loaded {
    let read = ahead
        .map_or_else(|| File::open(path), Ok)
        .and_then(std::io::read_to_string);
    let src = match read {
        Ok(src) => src,
        Err(error) => {
            return Loaded {
                targets: Vec::new(),
                fault: Some(error.to_string()),
            }
        }
    };
    let (imports, mut fault) = imports(&src);
    let mut targets = Vec::with_capacity(imports.len());
    for import in imports {
        let found = if import.starts_with("./") || import.starts_with("../") {
            resolve_import_path(path.to_owned(), &import, config).ok()
        } else {
            let key = (path.parent().unwrap_or(path).to_owned(), import);
            let known = memo.lock().ok().and_then(|memo| memo.get(&key).cloned());
            known.unwrap_or_else(|| {
                let found = resolve_import_path(path.to_owned(), &key.1, config).ok();
                if let Ok(mut memo) = memo.lock() {
                    memo.insert(key, found.clone());
                }
                found
            })
        };
        match found {
            Some(target) => targets.push(target),
            None => {
                fault.get_or_insert_with(|| "cannot resolve an import".to_owned());
            }
        }
    }
    Loaded { targets, fault }
}

fn load_level(level: &[PathBuf], config: &Config, memo: &Memo) -> Vec<Loaded> {
    let threads = std::thread::available_parallelism().map_or(1, |n| n.get());
    if threads == 1 || level.len() < PARALLEL_THRESHOLD {
        return load_all(level, config, memo);
    }
    let size = level.len().div_ceil(threads);
    std::thread::scope(|scope| {
        let workers: Vec<_> = level
            .chunks(size)
            .map(|chunk| scope.spawn(move || load_all(chunk, config, memo)))
            .collect();
        workers
            .into_iter()
            .flat_map(|worker| worker.join().unwrap_or_default())
            .collect()
    })
}

fn expand(root: PathBuf, out: &mut Vec<PathBuf>) -> std::io::Result<()> {
    if !root.is_dir() {
        out.push(root);
        return Ok(());
    }
    let start = out.len();
    let mut dirs = vec![root];
    while let Some(dir) = dirs.pop() {
        for item in std::fs::read_dir(dir)? {
            let item = item?;
            let (name, kind) = (item.file_name(), item.file_type()?);
            let name = name.to_string_lossy();
            if kind.is_dir() {
                if name != "node_modules" && !name.starts_with('.') {
                    dirs.push(item.path());
                }
            } else if name.ends_with(".sol")
                && name != ".sol"
                && (kind.is_file() || item.path().is_file())
            {
                out.push(item.path());
            }
        }
    }
    out[start..].sort_unstable();
    Ok(())
}

#[napi]
pub fn graph_js(
    roots: Vec<String>,
    changed: Vec<String>,
    remappings: Vec<(String, String)>,
    libs: Vec<String>,
) -> Result<Graph> {
    let io = |error: std::io::Error| Error::new(Status::GenericFailure, error.to_string());
    let config = Config::from((Some(libs), Some(remappings)));
    let mut paths = Vec::new();
    for root in roots {
        expand(absolute(root).map_err(io)?, &mut paths)?;
    }
    let mut index: HashMap<PathBuf, u32> = HashMap::new();
    let mut files: Vec<PathBuf> = Vec::new();
    let mut intern = |path: PathBuf, files: &mut Vec<PathBuf>| {
        *index.entry(path).or_insert_with_key(|path| {
            files.push(path.clone());
            files.len() as u32 - 1
        })
    };
    let entries: Vec<u32> = paths
        .into_iter()
        .map(|path| intern(path, &mut files))
        .collect();
    let memo = Memo::default();
    let mut imports: Vec<Vec<u32>> = Vec::new();
    let mut faults: Vec<Option<String>> = Vec::new();
    while imports.len() < files.len() {
        let level = files[imports.len()..].to_vec();
        for loaded in load_level(&level, &config, &memo) {
            imports.push(
                loaded
                    .targets
                    .into_iter()
                    .map(|path| intern(path, &mut files))
                    .collect(),
            );
            faults.push(loaded.fault);
        }
    }
    let mut importers = vec![Vec::new(); files.len()];
    for (id, targets) in imports.iter().enumerate() {
        for &target in targets {
            importers[target as usize].push(id as u32);
        }
    }
    let changed: HashSet<PathBuf> = changed
        .into_iter()
        .filter_map(|path| absolute(path).ok())
        .collect();
    let mut marked: Vec<bool> = files
        .iter()
        .zip(&faults)
        .map(|(path, fault)| fault.is_some() || changed.contains(path))
        .collect();
    let mut work: Vec<usize> = (0..files.len()).filter(|&id| marked[id]).collect();
    while let Some(id) = work.pop() {
        for &importer in &importers[id] {
            if !std::mem::replace(&mut marked[importer as usize], true) {
                work.push(importer as usize);
            }
        }
    }
    let text = |id: u32| files[id as usize].to_string_lossy().into_owned();
    let unique: BTreeSet<u32> = entries
        .iter()
        .copied()
        .filter(|&id| marked[id as usize])
        .collect();
    Ok(Graph {
        entries: entries.iter().map(|&id| text(id)).collect(),
        affected: unique.into_iter().map(text).collect(),
        errors: faults
            .into_iter()
            .enumerate()
            .filter_map(|(id, fault)| {
                Some(Fault {
                    file: text(id as u32),
                    message: fault?,
                })
            })
            .collect(),
        files: (0..files.len() as u32).map(text).collect(),
        imports,
    })
}
