//! Turns entry files into contracts: import graph, cache lookup, then as few solc runs as possible.

use crate::cache::{hash, Cache};
use crate::config::Config;
use crate::graph::Graph;
use serde_json::{json, Map, Value};
use std::collections::{BTreeSet, HashMap};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Instant;

pub struct Options {
    pub jobs: usize,
    pub cache: Option<PathBuf>,
    pub solc: PathBuf,
    pub solc_version: Option<String>,
    pub relocatable: bool,
}

pub struct Module {
    /// Contract name to `abi`, `userdoc` and `evm`, in solc's order.
    pub contracts: Map<String, Value>,
    /// Project files whose change should rebuild this module.
    pub files: Vec<String>,
}

pub struct Outcome {
    /// One result per requested entry, in order.
    pub modules: Vec<Result<Module, String>>,
    pub warnings: Vec<String>,
}

pub struct Compiler {
    graph: Graph,
    options: Options,
    cache: Cache,
    solc_version: String,
    entries: usize,
    hits: usize,
    runs: usize,
    graph_ms: f64,
    solc_ms: f64,
}

struct Job {
    index: usize,
    name: String,
    bytecode: bool,
    closure: Vec<String>,
    key: String,
}

type Compiled = Result<Map<String, Value>, String>;

pub fn find_solc(explicit: Option<&str>) -> Result<PathBuf, String> {
    if let Some(path) = explicit {
        return Ok(PathBuf::from(path));
    }
    if let Some(path) = std::env::var_os("TEVMC_SOLC") {
        return Ok(PathBuf::from(path));
    }
    let beside = std::env::current_exe().ok().and_then(|exe| Some(exe.parent()?.join("solc")));
    let on_path = std::env::var_os("PATH").into_iter().flat_map(|p| std::env::split_paths(&p).collect::<Vec<_>>());
    beside
        .into_iter()
        .chain(on_path.map(|dir| dir.join("solc")))
        .find(|p| p.is_file())
        .ok_or_else(|| "no solc found. Pass --solc PATH or set TEVMC_SOLC.".to_owned())
}

/// Linux reports a missing dynamic loader as a missing file, which misleads on musl systems.
fn cannot_run(solc: &Path, error: &std::io::Error) -> String {
    let hint = if error.kind() == std::io::ErrorKind::NotFound && solc.exists() {
        ". The file exists, but what it needs to start does not. Official solc builds 0.7.6 to 0.8.28 \
         need glibc. On a musl system pass --solc node_modules/.bin/solc-wasm, which uses the solc npm package"
    } else {
        ""
    };
    format!("cannot run solc at {}: {error}{hint}", solc.display())
}

/// `0.8.39+commit.ce47f2c8`, without the platform suffix, which does not affect output.
fn read_version(solc: &Path) -> Result<String, String> {
    let output = Command::new(solc).arg("--version").output().map_err(|e| cannot_run(solc, &e))?;
    let text = String::from_utf8_lossy(&output.stdout);
    let version = text.split_whitespace().find(|word| word.contains("+commit."));
    let version = version.ok_or_else(|| format!("{} does not report a solc version", solc.display()))?;
    Ok(version.split('.').take(4).collect::<Vec<_>>().join("."))
}

impl Compiler {
    pub fn new(cwd: &Path, config: Config, options: Options) -> Result<Self, String> {
        let root = cwd.to_str().ok_or("the project path is not valid UTF-8")?.to_owned();
        let solc_version = read_version(&options.solc)?;
        if let Some(wanted) = &options.solc_version {
            if solc_version.split('+').next() != Some(wanted.as_str()) {
                return Err(format!("solc is {solc_version}, but this project asks for {wanted}"));
            }
        }
        Ok(Self {
            graph: Graph::new(root, config, options.relocatable),
            cache: Cache::new(options.cache.clone()),
            options,
            solc_version,
            entries: 0,
            hits: 0,
            runs: 0,
            graph_ms: 0.0,
            solc_ms: 0.0,
        })
    }

    pub fn stats(&self) -> Value {
        let round = |ms: f64| (ms * 100.0).round() / 100.0;
        json!({
            "solc": self.solc_version,
            "entries": self.entries,
            "cacheHits": self.hits,
            "solcRuns": self.runs,
            "graphMs": round(self.graph_ms),
            "solcMs": round(self.solc_ms),
        })
    }

    /// Compiles `(absolute path, wants bytecode)` entries.
    pub fn compile(&mut self, entries: &[(String, bool)]) -> Outcome {
        let started = Instant::now();
        let mut results: Vec<Option<Compiled>> = entries.iter().map(|_| None).collect();
        let mut files: Vec<Vec<String>> = vec![Vec::new(); entries.len()];
        let mut hashes: HashMap<String, String> = HashMap::new();
        let mut jobs = Vec::new();
        for (index, (path, bytecode)) in entries.iter().enumerate() {
            let closure = match self.graph.closure(path) {
                Ok(closure) => closure,
                Err(message) => {
                    results[index] = Some(Err(message));
                    continue;
                }
            };
            files[index] = closure.iter().filter(|f| !f.contains("node_modules")).cloned().collect();
            let name = self.graph.name(path);
            let key = self.key(&name, *bytecode, &closure, &mut hashes);
            match self.cache.read(&key) {
                Some(Value::Object(contracts)) => {
                    self.hits += 1;
                    results[index] = Some(Ok(contracts));
                }
                _ => jobs.push(Job { index, name, bytecode: *bytecode, closure, key }),
            }
        }
        self.entries += entries.len();
        self.graph_ms += started.elapsed().as_secs_f64() * 1e3;

        let started = Instant::now();
        let mut warnings = BTreeSet::new();
        let batches = split(jobs, self.options.jobs, |path| self.graph.source(path).map_or(0, |s| s.code.len()));
        self.runs += batches.len();
        let mut retry = Vec::new();
        let mut complaints = BTreeSet::new();
        for (batch, compiled) in self.run_all(batches) {
            match compiled {
                Ok((mut contracts, batch_warnings)) => {
                    warnings.extend(batch_warnings);
                    for job in batch {
                        let own = contracts.remove(&job.name).unwrap_or_default();
                        complaints.extend(self.cache.write(&job.key, &Value::Object(own.clone())));
                        results[job.index] = Some(Ok(own));
                    }
                }
                // One bad file must not take its neighbours down, so give each its own run.
                Err(_) if batch.len() > 1 => retry.extend(batch.into_iter().map(|job| vec![job])),
                Err(message) => batch.iter().for_each(|job| results[job.index] = Some(Err(message.clone()))),
            }
        }
        while !retry.is_empty() {
            let round: Vec<Vec<Job>> = retry.drain(..retry.len().min(self.options.jobs)).collect();
            self.runs += round.len();
            for (batch, compiled) in self.run_all(round) {
                for job in batch {
                    results[job.index] = Some(match &compiled {
                        Ok((contracts, more)) => {
                            warnings.extend(more.iter().cloned());
                            let own = contracts.get(&job.name).cloned().unwrap_or_default();
                            complaints.extend(self.cache.write(&job.key, &Value::Object(own.clone())));
                            Ok(own)
                        }
                        Err(message) => Err(message.clone()),
                    });
                }
            }
        }
        if let Some(complaint) = complaints.first() {
            eprintln!("tevmc: {complaint}");
        }
        self.solc_ms += started.elapsed().as_secs_f64() * 1e3;

        let modules = results
            .into_iter()
            .zip(files)
            .map(|(result, files)| match result {
                Some(Ok(contracts)) => Ok(Module { contracts, files }),
                Some(Err(message)) => Err(message),
                None => Err("internal error: the entry was never compiled".to_owned()),
            })
            .collect();
        Outcome { modules, warnings: warnings.into_iter().collect() }
    }

    fn key(&self, name: &str, bytecode: bool, closure: &[String], hashes: &mut HashMap<String, String>) -> String {
        let mut inputs: Vec<(String, String)> = Vec::with_capacity(closure.len());
        for path in closure {
            let digest = hashes
                .entry(path.clone())
                .or_insert_with(|| hash(&[self.graph.source(path).map_or("", |s| s.code.as_str())]));
            inputs.push((self.graph.name(path), digest.clone()));
        }
        inputs.sort();
        let mut parts = vec![self.solc_version.as_str(), if bytecode { "bytecode" } else { "abi" }, name];
        parts.extend(inputs.iter().flat_map(|(name, digest)| [name.as_str(), digest.as_str()]));
        Cache::key(&parts)
    }

    /// Runs one solc per batch, all at once.
    fn run_all(&self, batches: Vec<Vec<Job>>) -> Vec<(Vec<Job>, Result<Solved, String>)> {
        std::thread::scope(|scope| {
            let running: Vec<_> = batches
                .into_iter()
                .map(|batch| {
                    let input = request(&self.graph, &batch);
                    (batch, scope.spawn(move || run_solc(&self.options.solc, &input)))
                })
                .collect();
            running
                .into_iter()
                .map(|(batch, thread)| {
                    let result = thread.join().unwrap_or_else(|_| Err("internal error: a solc thread panicked".into()));
                    (batch, result)
                })
                .collect()
        })
    }
}

/// solc's Standard JSON for one file and everything it imports, the form block explorers verify.
pub fn standard_json(graph: &mut Graph, path: &str, bytecode: bool) -> Result<String, String> {
    let (closure, name) = (graph.closure(path)?, graph.name(path));
    Ok(request(graph, &[Job { index: 0, name, bytecode, closure, key: String::new() }]))
}

/// Output is requested for the entry files only, so solc does not generate code for library
/// contracts that nobody asked to import.
fn request(graph: &Graph, batch: &[Job]) -> String {
    let mut sources = Map::new();
    let mut selection = Map::new();
    for job in batch {
        for path in &job.closure {
            if let Some(source) = graph.source(path) {
                sources.entry(graph.name(path)).or_insert_with(|| json!({ "content": source.code }));
            }
        }
        let mut outputs = vec!["abi", "userdoc"];
        if job.bytecode {
            outputs.extend(["evm.bytecode.object", "evm.deployedBytecode.object"]);
        }
        selection.insert(job.name.clone(), json!({ "*": outputs }));
    }
    json!({ "language": "Solidity", "sources": sources, "settings": { "outputSelection": selection } }).to_string()
}

/// Contracts by source name, and formatted warnings.
type Solved = (HashMap<String, Map<String, Value>>, Vec<String>);

fn run_solc(solc: &Path, input: &str) -> Result<Solved, String> {
    let error = |e: std::io::Error| cannot_run(solc, &e);
    let mut child = Command::new(solc)
        .arg("--standard-json")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(error)?;
    // solc reads all of stdin before it writes, so this cannot deadlock. It can fail if solc dies.
    let sent = child.stdin.take().map_or(Ok(()), |mut stdin| stdin.write_all(input.as_bytes()));
    let output = child.wait_with_output().map_err(error)?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("solc failed ({}). {}", output.status, stderr.trim()));
    }
    sent.map_err(error)?;
    let mut reply: Value =
        serde_json::from_slice(&output.stdout).map_err(|e| format!("solc did not answer with JSON: {e}"))?;

    let (mut errors, mut warnings) = (Vec::new(), Vec::new());
    for diagnostic in reply["errors"].as_array().into_iter().flatten() {
        let text = diagnostic["formattedMessage"].as_str().or(diagnostic["message"].as_str()).unwrap_or("unknown error");
        if diagnostic["severity"] == "error" { &mut errors } else { &mut warnings }.push(text.to_owned());
    }
    if !errors.is_empty() {
        return Err(errors.join(""));
    }
    let mut contracts = HashMap::new();
    if let Some(Value::Object(by_source)) = reply.get_mut("contracts").map(Value::take) {
        for (name, own) in by_source {
            if let Value::Object(own) = own {
                contracts.insert(name, own);
            }
        }
    }
    Ok((contracts, warnings))
}

/// Spreads jobs over at most `count` batches of similar source size.
fn split(mut jobs: Vec<Job>, count: usize, size: impl Fn(&str) -> usize) -> Vec<Vec<Job>> {
    let count = count.min(jobs.len());
    let weight = |job: &Job| job.closure.iter().map(|p| size(p)).sum::<usize>();
    jobs.sort_by_cached_key(|job| std::cmp::Reverse(weight(job)));
    let mut batches: Vec<(usize, Vec<Job>)> = (0..count).map(|_| (0, Vec::new())).collect();
    for job in jobs {
        if let Some(lightest) = batches.iter_mut().min_by_key(|(total, _)| *total) {
            lightest.0 += weight(&job);
            lightest.1.push(job);
        }
    }
    batches.into_iter().map(|(_, batch)| batch).collect()
}
