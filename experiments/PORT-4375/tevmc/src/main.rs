//! `tevmc`: Solidity files in, TEVM contract modules out, from one static executable.
//!
//! It has no dynamic loader, so the same file runs on glibc, musl and images with no libc at all.
//! `solc` runs as a separate process. The official Linux x64 build is static for the same reason.

mod cache;
mod codegen;
mod compile;
mod config;
mod graph;
mod paths;
mod scan;

use codegen::Format;
use compile::{Compiler, Options};
use serde_json::{json, Value};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::time::Instant;

const HELP: &str = "tevmc - compile Solidity into TEVM contract modules

  tevmc gen [DIR] [GLOB[,GLOB]]   write a module beside every matching file (default src/**/*.sol)
  tevmc load < request.json       compile the files a bundler asks for, answer on stdout
  tevmc input FILE [DIR]          print solc's Standard JSON input for FILE, without running solc

Options
  --solc PATH           solc executable (default: $TEVMC_SOLC, then beside tevmc, then PATH)
  --solc-version X.Y.Z  fail unless solc reports this version
  --format ts|mjs|cjs|dts   module format for gen (default ts)
  --package NAME        where createContract is imported from (default @tevm/contract)
  --bytecode always|script|never   default always for gen, script (.s.sol only) for load
  --jobs N              solc processes to run at once (default: CPUs this container may use)
  --cache DIR           content-addressed cache (default DIR/.tevm/__tevmc__), --no-cache to disable
  --relocatable         name sources relative to DIR, so bytecode does not depend on where DIR is
  --check               write nothing, exit 1 if a generated file is missing or out of date
  --quiet               do not print solc warnings
  --stats               print timings as JSON on stderr
";

pub fn fail(message: impl std::fmt::Display) -> ExitCode {
    eprintln!("tevmc: {message}");
    ExitCode::FAILURE
}

#[derive(Default)]
struct Args {
    positional: Vec<String>,
    values: std::collections::HashMap<String, String>,
    flags: std::collections::HashSet<String>,
}

fn parse_args() -> Result<Args, String> {
    let mut args = Args::default();
    let mut raw = std::env::args().skip(1);
    while let Some(arg) = raw.next() {
        match arg.as_str() {
            "--no-cache" | "--relocatable" | "--check" | "--quiet" | "--stats" | "--help" | "-h" => {
                args.flags.insert(arg.trim_start_matches('-').to_owned());
            }
            "--solc" | "--solc-version" | "--format" | "--package" | "--bytecode" | "--jobs" | "--cache" => {
                let value = raw.next().ok_or_else(|| format!("{arg} needs a value"))?;
                args.values.insert(arg[2..].to_owned(), value);
            }
            other if other.starts_with('-') => return Err(format!("unknown option {other}")),
            _ => args.positional.push(arg),
        }
    }
    Ok(args)
}

fn main() -> ExitCode {
    let args = match parse_args() {
        Ok(args) => args,
        Err(e) => return fail(e),
    };
    if args.flags.contains("help") || args.flags.contains("h") || args.positional.is_empty() {
        print!("{HELP}");
        return ExitCode::SUCCESS;
    }
    let result = match args.positional[0].as_str() {
        "gen" => gen(&args),
        "load" => load(&args),
        "input" => input(&args),
        other => Err(format!("unknown command {other}, see tevmc --help")),
    };
    match result {
        Ok(code) => code,
        Err(e) => fail(e),
    }
}

fn bytecode_for(mode: &str, id: &str) -> Result<bool, String> {
    match mode {
        "always" => Ok(true),
        "never" => Ok(false),
        "script" => Ok(id.ends_with(".s.sol")),
        other => Err(format!("--bytecode {other} is not always, script or never")),
    }
}

fn options(args: &Args, cwd: &Path) -> Result<Options, String> {
    let jobs = match args.values.get("jobs") {
        Some(n) => n.parse::<usize>().ok().filter(|n| *n > 0).ok_or("--jobs needs a positive number")?,
        // Reads the cgroup quota as well as the CPU count, so a container limit is respected.
        None => std::thread::available_parallelism().map_or(1, |n| n.get()),
    };
    let cache = if args.flags.contains("no-cache") {
        None
    } else {
        let dir = args.values.get("cache").map_or_else(|| PathBuf::from(".tevm/__tevmc__"), PathBuf::from);
        Some(cwd.join(dir))
    };
    Ok(Options {
        jobs,
        cache,
        solc: compile::find_solc(args.values.get("solc").map(String::as_str))?,
        solc_version: args.values.get("solc-version").cloned(),
        relocatable: args.flags.contains("relocatable"),
    })
}

fn absolute(dir: &str) -> Result<PathBuf, String> {
    let here = std::env::current_dir().map_err(|e| format!("cannot read the working directory: {e}"))?;
    let here = here.to_str().ok_or("the working directory is not valid UTF-8")?;
    Ok(PathBuf::from(paths::resolve(here, dir)))
}

fn print_warnings(args: &Args, warnings: &[String]) {
    if !args.flags.contains("quiet") {
        warnings.iter().for_each(|w| eprint!("{w}"));
    }
}

fn print_stats(args: &Args, started: Instant, compiler: &Compiler) {
    if args.flags.contains("stats") {
        let mut stats = compiler.stats();
        stats["totalMs"] = json!((started.elapsed().as_secs_f64() * 1e5).round() / 100.0);
        eprintln!("{stats}");
    }
}

fn gen(args: &Args) -> Result<ExitCode, String> {
    let started = Instant::now();
    let cwd = absolute(args.positional.get(1).map_or(".", String::as_str))?;
    let include = args.positional.get(2).map_or("src/**/*.sol", String::as_str);
    let format = Format::parse(args.values.get("format").map_or("ts", String::as_str))?;
    let package = args.values.get("package").map_or("@tevm/contract", String::as_str);
    let mode = args.values.get("bytecode").map_or("always", String::as_str);

    let files = paths::glob(&cwd, include);
    if files.is_empty() {
        return Err(format!("no files match {include} in {}", cwd.display()));
    }
    let mut entries = Vec::new();
    for file in &files {
        entries.push((file.clone(), bytecode_for(mode, file)?));
    }
    let config = config::load(&cwd)?;
    let mut compiler = Compiler::new(&cwd, config, options(args, &cwd)?)?;
    let outcome = compiler.compile(&entries);
    print_warnings(args, &outcome.warnings);

    let mut failed = false;
    let mut stale = Vec::new();
    let mut written = 0;
    for ((file, bytecode), result) in entries.iter().zip(&outcome.modules) {
        let module = match result {
            Ok(module) => module,
            Err(message) => {
                eprintln!("{file}: {message}");
                failed = true;
                continue;
            }
        };
        let code = codegen::generate(&module.contracts, format, *bytecode, package);
        let target = format!("{file}.{}", format.extension());
        if std::fs::read(&target).is_ok_and(|old| old == code.as_bytes()) {
            continue;
        }
        if args.flags.contains("check") {
            stale.push(target);
            continue;
        }
        std::fs::write(&target, code).map_err(|e| format!("cannot write {target}: {e}"))?;
        written += 1;
    }
    print_stats(args, started, &compiler);
    for target in &stale {
        eprintln!("out of date: {target}");
    }
    if failed || !stale.is_empty() {
        return Ok(ExitCode::FAILURE);
    }
    eprintln!("tevmc: {} modules, {written} written", entries.len());
    Ok(ExitCode::SUCCESS)
}

fn input(args: &Args) -> Result<ExitCode, String> {
    let file = args.positional.get(1).ok_or("input needs a file")?;
    let cwd = absolute(args.positional.get(2).map_or(".", String::as_str))?;
    let root = cwd.to_str().ok_or("the project path is not valid UTF-8")?;
    let bytecode = bytecode_for(args.values.get("bytecode").map_or("always", String::as_str), file)?;
    let mut graph = graph::Graph::new(root.to_owned(), config::load(&cwd)?, args.flags.contains("relocatable"));
    println!("{}", compile::standard_json(&mut graph, &paths::resolve(root, file), bytecode)?);
    Ok(ExitCode::SUCCESS)
}

fn load(args: &Args) -> Result<ExitCode, String> {
    let started = Instant::now();
    let mut text = String::new();
    std::io::stdin().read_to_string(&mut text).map_err(|e| format!("cannot read the request: {e}"))?;
    let request: Value = serde_json::from_str(&text).map_err(|e| format!("the request is not JSON: {e}"))?;
    let cwd = absolute(request["cwd"].as_str().unwrap_or("."))?;
    let root = cwd.to_str().ok_or("the project path is not valid UTF-8")?;
    let format = Format::parse(request["format"].as_str().unwrap_or("mjs"))?;
    let package = request["package"].as_str().unwrap_or("@tevm/contract");
    let mode = args.values.get("bytecode").map_or("script", String::as_str);
    let ids = request["ids"].as_array().ok_or("the request has no ids array")?;

    let mut entries = Vec::new();
    for id in ids {
        let id = id.as_str().ok_or("every id must be a string")?;
        entries.push((paths::resolve(root, id), bytecode_for(mode, id)?));
    }
    let config = config::load(&cwd)?;
    let mut compiler = Compiler::new(&cwd, config, options(args, &cwd)?)?;
    let outcome = compiler.compile(&entries);
    print_warnings(args, &outcome.warnings);

    let mut reply = serde_json::Map::new();
    for ((id, (_, bytecode)), result) in ids.iter().zip(&entries).zip(&outcome.modules) {
        let answer = match result {
            Ok(module) => json!({
                "code": codegen::generate(&module.contracts, format, *bytecode, package),
                "watch": module.files,
            }),
            Err(message) => json!({ "error": message }),
        };
        reply.insert(id.as_str().unwrap_or_default().to_owned(), answer);
    }
    print_stats(args, started, &compiler);
    println!("{}", Value::Object(reply));
    Ok(ExitCode::SUCCESS)
}
