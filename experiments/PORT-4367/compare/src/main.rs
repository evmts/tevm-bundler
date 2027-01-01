//! Resolves the same entries with one of three designs and prints one JSON line. Run without arguments for usage.

mod improved;

use improved::Improved;
use serde_json::{json, Map, Value};
use solgraph::{scan::rewrite, Config, Freshness, OpCounts, OsFs, Project};
use std::{collections::BTreeSet, fs, path::PathBuf, time::Instant};

const USAGE: &str = "compare <today|improved|listing|content|scan> --root DIR [--map PREFIX=TARGET]... [--lib DIR]...
        [--store FILE] [--graph OUT.json] [--repeat N] ENTRY...

today     packages/resolutions-rs as it is, one module_factory call per entry
improved  the same design with every question asked once
listing   the candidate; with --store it keeps file contents between runs
content   the candidate, but it reads every file to check the store
scan      compares the candidate's import scanner with the solar parser on each ENTRY

--repeat resolves all entries N times in one process, as a dev server does. Every round looks at the disk again.";

#[derive(Default)]
struct Args {
    design: String,
    root: String,
    maps: Vec<(String, String)>,
    libs: Vec<String>,
    store: Option<PathBuf>,
    graph: Option<PathBuf>,
    repeat: usize,
    entries: Vec<String>,
}

fn args() -> Option<Args> {
    let mut words = std::env::args().skip(1);
    let mut args = Args {
        design: words.next()?,
        repeat: 1,
        ..Args::default()
    };
    while let Some(word) = words.next() {
        match word.as_str() {
            "--root" => args.root = words.next()?,
            "--map" => {
                let map = words.next()?;
                let (prefix, target) = map.split_once('=')?;
                args.maps.push((prefix.into(), target.into()));
            }
            "--lib" => args.libs.push(words.next()?),
            "--store" => args.store = Some(words.next()?.into()),
            "--repeat" => args.repeat = words.next()?.parse().ok().filter(|n| *n > 0)?,
            "--graph" => args.graph = Some(words.next()?.into()),
            // A file with one entry per line keeps command lines short on Windows.
            list if list.starts_with('@') => {
                args.entries.extend(
                    fs::read_to_string(&list[1..])
                        .ok()?
                        .lines()
                        .map(str::to_owned),
                );
            }
            _ => args.entries.push(word),
        }
    }
    Some(args)
}

/// What one design produced for all entries.
#[derive(Default)]
struct Outcome {
    /// (entry, id, code, imported ids)
    modules: Vec<(String, String, String, Vec<String>)>,
    errors: Vec<String>,
    warnings: BTreeSet<String>,
    /// File-system operations of each round.
    ops: Vec<OpCounts>,
    /// Time of each round. The first one includes loading the store.
    round_us: Vec<u64>,
    save_us: Option<u64>,
}

fn micros(start: Instant) -> u64 {
    start.elapsed().as_micros() as u64
}

fn absolute(args: &Args, path: &str) -> String {
    solgraph::paths::normalize(solgraph::paths::Flavor::HOST, Some(&args.root), path)
        .unwrap_or_else(|| path.to_owned())
}

fn today(args: &Args) -> Outcome {
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("tokio runtime");
    // Today's crate has no project root, so relative targets are made absolute for it, with native separators.
    let native = |path: &str| {
        let path = absolute(args, path);
        if cfg!(windows) {
            path.replace('/', "\\")
        } else {
            path
        }
    };
    let maps: Vec<(String, String)> = args
        .maps
        .iter()
        .map(|(k, v)| (k.clone(), native(v)))
        .collect();
    let libs: Vec<String> = args.libs.iter().map(|lib| native(lib)).collect();
    let mut out = Outcome::default();
    let mut graphs = vec![];
    for _ in 0..args.repeat {
        graphs.clear();
        let start = Instant::now();
        for entry in &args.entries {
            let path = PathBuf::from(native(entry));
            let config =
                tevm_resolutions_rs::Config::from((Some(libs.clone()), Some(maps.clone())));
            let graph = fs::read_to_string(&path)
                .map_err(|err| err.to_string())
                .and_then(|code| {
                    let graph =
                        runtime.block_on(tevm_resolutions_rs::module_factory(path, &code, config));
                    graph.map_err(|errors| format!("{errors:?}"))
                });
            graphs.push((entry, graph));
        }
        out.round_us.push(micros(start));
    }
    for (entry, graph) in graphs {
        match graph {
            Ok(graph) => out.modules.extend(graph.into_iter().map(|(id, module)| {
                let imports = module
                    .imported_ids
                    .iter()
                    .map(|id| id.to_string_lossy().into_owned())
                    .collect();
                (entry.clone(), id, module.code, imports)
            })),
            Err(err) => out.errors.push(format!("{entry}: {err}")),
        }
    }
    out
}

fn improved(args: &Args) -> Outcome {
    let mut out = Outcome::default();
    let round = |out: &mut Outcome| -> std::io::Result<_> {
        let start = Instant::now();
        let mut session = Improved::new(&args.root, args.maps.clone(), args.libs.clone())?;
        let entries: Vec<_> = args
            .entries
            .iter()
            .map(|entry| (entry, session.add(entry)))
            .collect();
        out.round_us.push(micros(start));
        out.ops.push(session.fs.ops.take());
        Ok((session, entries))
    };
    for _ in 1..args.repeat {
        let _ = round(&mut out);
    }
    let (mut session, entries) = match round(&mut out) {
        Ok(done) => done,
        Err(err) => {
            out.errors.push(err.to_string());
            return out;
        }
    };
    out.warnings = session.warnings.drain(..).collect();
    for (entry, added) in entries {
        let mut stack = match added {
            Ok(id) => vec![id],
            Err(err) => {
                out.errors.push(err);
                continue;
            }
        };
        let mut seen: BTreeSet<String> = stack.iter().cloned().collect();
        while let Some(id) = stack.pop() {
            let Some(file) = session.files.get(&id) else {
                continue;
            };
            let code = rewrite(&file.source, &file.literals, |i| {
                file.targets.get(i).map_or("", String::as_str)
            });
            let imports = file.targets.clone();
            stack.extend(
                imports
                    .iter()
                    .filter(|id| seen.insert((*id).clone()))
                    .cloned(),
            );
            out.modules.push((entry.clone(), id, code, imports));
        }
    }
    out
}

fn listing(args: &Args, freshness: Freshness) -> Outcome {
    let mut out = Outcome::default();
    let config = Config {
        root: args.root.clone(),
        remappings: args.maps.clone(),
        libs: args.libs.clone(),
        store: args.store.clone(),
        freshness,
    };
    let start = Instant::now();
    let mut project = match Project::open(OsFs::default(), config) {
        Ok(project) => project,
        Err(err) => {
            out.errors.push(err.to_string());
            return out;
        }
    };
    let resolve = |project: &mut Project<OsFs>| -> Vec<_> {
        args.entries
            .iter()
            .map(|entry| (entry, project.graph(entry, None)))
            .collect()
    };
    let mut graphs = resolve(&mut project);
    out.round_us.push(micros(start));
    out.ops.push(project.fs.ops.take());
    for _ in 1..args.repeat {
        drop(std::mem::take(&mut graphs));
        let start = Instant::now();
        project.refresh();
        graphs = resolve(&mut project);
        out.round_us.push(micros(start));
        out.ops.push(project.fs.ops.take());
    }
    let start = Instant::now();
    match project.save() {
        Ok(true) => out.save_us = Some(micros(start)),
        Ok(false) => {}
        Err(err) => out.errors.push(format!("cannot save the store: {err}")),
    }
    for (entry, graph) in graphs {
        out.errors
            .extend(graph.errors.iter().map(ToString::to_string));
        out.warnings
            .extend(graph.warnings.iter().map(ToString::to_string));
        out.modules
            .extend(graph.modules.into_values().map(|module| {
                let imports = module.targets.iter().flatten().cloned().collect();
                (entry.clone(), module.id.clone(), module.code(), imports)
            }));
    }
    out
}

/// Checks the import scanner against the parser. Prints each disagreement.
fn scan(args: &Args) -> Value {
    let (mut files, mut imports, mut unparsed, mut differ) = (0, 0, 0, vec![]);
    for entry in &args.entries {
        let Ok(source) = fs::read_to_string(entry) else {
            continue;
        };
        files += 1;
        let found: Vec<_> = solgraph::scan::scan_imports(&source)
            .iter()
            .map(|l| (l.start as usize..l.end as usize, l.path.clone()))
            .collect();
        match improved::parse(entry, &source) {
            Ok(parsed) if parsed == found => imports += found.len(),
            Ok(_) => differ.push(entry.clone()),
            Err(_) => unparsed += 1,
        }
    }
    json!({ "files": files, "imports": imports, "unparsed": unparsed, "differ": differ })
}

fn main() {
    let Some(args) = args() else {
        eprintln!("{USAGE}");
        std::process::exit(2);
    };
    let out = match args.design.as_str() {
        "today" => today(&args),
        "improved" => improved(&args),
        "listing" => listing(&args, Freshness::Listing),
        "content" => listing(&args, Freshness::Content),
        "scan" => return println!("{}", scan(&args)),
        _ => {
            eprintln!("{USAGE}");
            std::process::exit(2);
        }
    };
    let ids: BTreeSet<&str> = out.modules.iter().map(|(_, id, ..)| id.as_str()).collect();
    let mut line = json!({
        "design": args.design,
        "entries": args.entries.len(),
        "modules": out.modules.len(),
        "ids": ids.len(),
        "edges": out.modules.iter().map(|(.., imports)| imports.len()).sum::<usize>(),
        "roundUs": out.round_us,
        "saveUs": out.save_us,
        "errors": out.errors.iter().take(5).collect::<Vec<_>>(),
        "errorCount": out.errors.len(),
        "warnings": out.warnings.iter().take(5).collect::<Vec<_>>(),
        "warningCount": out.warnings.len(),
    });
    let counts = |ops: &OpCounts| json!({ "list": ops.list, "stat": ops.stat, "real": ops.real, "read": ops.read });
    if let (Some(first), Some(last)) = (out.ops.first(), out.ops.last()) {
        line["ops"] = counts(first);
        line["lastOps"] = counts(last);
    }
    println!("{line}");
    if let Some(path) = args.graph {
        let mut graphs = Map::new();
        for (entry, id, code, imports) in out.modules {
            let graph = graphs.entry(entry).or_insert_with(|| json!({}));
            graph[id] = json!({ "code": code, "importedIds": imports });
        }
        if let Err(err) = fs::write(&path, Value::Object(graphs).to_string()) {
            eprintln!("cannot write {}: {err}", path.display());
            std::process::exit(1);
        }
    }
}
