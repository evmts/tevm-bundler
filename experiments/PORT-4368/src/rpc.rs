//! TypeScript 7 content mapper protocol: JSON-RPC over stdio with `Content-Length` framing.

use crate::emit::{module, Module, Options};
use crate::json::Json;
use crate::world::{normalize, parse_remappings, Config, Good, World};
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::io::{self, BufRead, Write};
use std::path::{Path, PathBuf};
use std::rc::Rc;

/// Directories that never hold sources a project imports by relative path.
const SKIPPED: &[&str] = &["node_modules", "out", "cache", "artifacts", "dist", "broadcast"];
const MAX_MESSAGE: usize = 1 << 28;
const DIAGNOSTIC_CODE: f64 = 1001.0;

pub struct Project {
    pub world: World,
    package: String,
    check: bool,
}

fn is_solidity(path: &Path) -> bool {
    path.extension().is_some_and(|e| e == "sol")
}

fn sources(directory: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(directory) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        // `file_type` does not follow links, so a linked directory cannot cause a cycle.
        let Ok(kind) = entry.file_type() else { continue };
        if kind.is_dir() {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            if !name.starts_with('.') && !SKIPPED.contains(&&*name) {
                sources(&path, out);
            }
        } else if is_solidity(&path) {
            out.push(path);
        }
    }
}

fn contract_package(base: &Path) -> &'static str {
    let installed = |name: &str| base.ancestors().any(|d| d.join("node_modules").join(name).is_dir());
    if installed("tevm/contract") {
        "tevm/contract"
    } else {
        "@tevm/contract"
    }
}

impl Project {
    pub fn open(base: &Path, options: Option<&Json>) -> Project {
        let field = |name: &str| options.and_then(|o| o.get(name));
        let mut remappings = BTreeMap::new();
        if let Ok(text) = fs::read_to_string(base.join("remappings.txt")) {
            parse_remappings(&text, &mut remappings);
        }
        if let Some(Json::Object(entries)) = field("remappings") {
            remappings.extend(entries.iter().filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_owned()))));
        }
        let libs = match field("libs") {
            Some(Json::Array(items)) => items.iter().filter_map(Json::as_str).map(PathBuf::from).collect(),
            _ => Vec::new(),
        };
        let package = field("contractPackage").and_then(Json::as_str).unwrap_or_else(|| contract_package(base));
        Project {
            world: World::new(Config::new(base.to_owned(), remappings, libs)),
            package: package.to_owned(),
            check: field("check") == Some(&Json::Bool(true)),
        }
    }

    /// Loads every `.sol` file of the project, so that a change to any of them is noticed.
    fn scan(&mut self) {
        let mut files = Vec::new();
        sources(&self.world.config.base.clone(), &mut files);
        files.sort();
        for file in files {
            self.world.load(&file, None);
        }
    }

    pub fn transform(&mut self, path: &Path, text: Option<&str>) -> Option<Module> {
        let file = self.world.load(path, text)?;
        let bytecode = path.to_string_lossy().ends_with(".s.sol");
        Some(module(&self.world, file, &Options { package: &self.package, bytecode, check: self.check }))
    }
}

fn number(value: usize) -> Json {
    Json::Number(value as f64)
}

fn text(value: &str) -> Json {
    Json::String(value.to_owned())
}

fn object<const N: usize>(fields: [(&str, Json); N]) -> Json {
    Json::Object(fields.into_iter().map(|(name, value)| (name.to_owned(), value)).collect())
}

fn transformed(module: Module) -> Json {
    let mappings = module.mappings.iter().map(|m| Json::Array(m.iter().map(|n| number(*n)).collect())).collect();
    let diagnostics = module
        .problems
        .iter()
        .map(|(span, message)| {
            object([
                ("messageText", text(message)),
                ("start", number(span.start)),
                ("length", number(span.end - span.start)),
                ("code", Json::Number(DIAGNOSTIC_CODE)),
            ])
        })
        .collect();
    object([
        ("text", Json::String(module.text)),
        ("extension", text(".ts")),
        ("mappings", Json::Array(mappings)),
        ("diagnostics", Json::Array(diagnostics)),
    ])
}

#[derive(Default)]
pub struct Server {
    projects: HashMap<String, Project>,
    /// By configuration file. TypeScript reopens a project when a watched file changes, which
    /// must not cost the types of a contract that is unfinished at that moment.
    good: HashMap<PathBuf, Rc<Good>>,
}

impl Server {
    pub fn handle(&mut self, method: &str, params: &Json) -> Result<Json, String> {
        let field = |name: &str| params.get(name).and_then(Json::as_str);
        let handle = || field("projectHandle").map(str::to_owned).ok_or("Missing projectHandle");
        match method {
            "initialize" => {
                // Offsets are UTF-8 bytes throughout, so nothing has to be converted.
                let utf8 =
                    matches!(params.get("positionEncodings"), Some(Json::Array(e)) if e.contains(&text("utf-8")));
                if !utf8 {
                    return Err("The host does not accept UTF-8 positions".to_owned());
                }
                Ok(object([("positionEncoding", text("utf-8")), ("diagnosticSource", text("tevm"))]))
            }
            "openProject" => {
                let config = PathBuf::from(field("configFileName").unwrap_or_default());
                let base = normalize(config.parent().unwrap_or(Path::new("/")));
                let mut project = Project::open(&base, params.get("options"));
                project.world.good = Rc::clone(self.good.entry(config).or_default());
                project.scan();
                let mut watched: Vec<_> = project.world.loaded().map(|p| text(&p.to_string_lossy())).collect();
                watched.extend(project.world.missing.iter().map(|p| text(&p.to_string_lossy())));
                watched.push(text(&base.join("remappings.txt").to_string_lossy()));
                let identity = format!("{:016x}", project.world.fingerprint());
                self.projects.insert(handle()?, project);
                Ok(object([("configIdentity", Json::String(identity)), ("watchedFiles", Json::Array(watched))]))
            }
            "transform" => {
                let project = self.projects.get_mut(&handle()?).ok_or("Unknown projectHandle")?;
                let path = field("fileName").ok_or("Missing fileName")?;
                let content = field("content").ok_or("Missing content")?;
                project.transform(Path::new(path), Some(content)).map(transformed).ok_or_else(|| "Unreadable".into())
            }
            "closeProject" => {
                self.projects.remove(&handle()?);
                Ok(Json::Null)
            }
            _ => Err(format!("Unknown method {method}")),
        }
    }
}

fn read_message(input: &mut impl BufRead) -> io::Result<Option<String>> {
    let invalid = |message: &str| io::Error::new(io::ErrorKind::InvalidData, message.to_owned());
    let mut length = None;
    loop {
        let mut line = String::new();
        if input.read_line(&mut line)? == 0 {
            return Ok(None);
        }
        let line = line.trim_end();
        if line.is_empty() {
            break;
        }
        if let Some((name, value)) = line.split_once(':') {
            if name.eq_ignore_ascii_case("content-length") {
                length = value.trim().parse::<usize>().ok();
            }
        }
    }
    let length = length.filter(|n| *n <= MAX_MESSAGE).ok_or_else(|| invalid("Missing or oversized Content-Length"))?;
    let mut body = vec![0; length];
    input.read_exact(&mut body)?;
    String::from_utf8(body).map(Some).map_err(|_| invalid("Message is not UTF-8"))
}

pub fn serve(input: &mut impl BufRead, output: &mut impl Write) -> io::Result<()> {
    let mut server = Server::default();
    while let Some(message) = read_message(input)? {
        let request = Json::parse(&message).unwrap_or(Json::Null);
        let id = request.get("id").cloned();
        let method = request.get("method").and_then(Json::as_str).unwrap_or_default();
        let result = server.handle(method, request.get("params").unwrap_or(&Json::Null));
        // Notifications get no answer.
        let Some(id) = id else { continue };
        let answer = match result {
            Ok(result) => ("result", result),
            Err(message) => ("error", object([("code", Json::Number(-32603.0)), ("message", Json::String(message))])),
        };
        let mut body = String::new();
        object([("jsonrpc", text("2.0")), ("id", id), answer]).write(&mut body);
        write!(output, "Content-Length: {}\r\n\r\n{body}", body.len())?;
        output.flush()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(body: &str) -> String {
        format!("Content-Length: {}\r\n\r\n{body}", body.len())
    }

    #[test]
    fn answers_requests_and_reports_unknown_methods() {
        let input = [
            r#"{"jsonrpc":"2.0","id":"a","method":"initialize","params":{"positionEncodings":["utf-8"]}}"#,
            r#"{"jsonrpc":"2.0","method":"note"}"#,
            r#"{"jsonrpc":"2.0","id":2,"method":"nope","params":{}}"#,
            r#"{"jsonrpc":"2.0","id":3,"method":"transform","params":{"projectHandle":"x"}}"#,
        ]
        .map(frame)
        .concat();
        let mut output = Vec::new();
        serve(&mut input.as_bytes(), &mut output).expect("clean end of input");
        let output = String::from_utf8(output).expect("UTF-8");
        assert_eq!(output.matches("Content-Length").count(), 3);
        assert!(output.contains(r#""positionEncoding":"utf-8""#));
        assert!(output.contains("Unknown method nope") && output.contains("Unknown projectHandle"));
    }

    #[test]
    fn rejects_a_frame_without_a_length() {
        assert!(serve(&mut "X: 1\r\n\r\n{}".as_bytes(), &mut Vec::new()).is_err());
    }
}
