//! Reads the project settings that `@tevm/config` reads: `tevm.config.json`, `tevm.json` or the
//! `@tevm/ts-plugin` entry of `tsconfig.json`, plus `remappings.txt`.

use serde_json::Value;
use std::path::Path;

pub struct Config {
    /// Prefix and target, longest prefix first.
    pub remappings: Vec<(String, String)>,
    pub libs: Vec<String>,
}

pub fn load(cwd: &Path) -> Result<Config, String> {
    let root = cwd.to_str().ok_or("the project path is not valid UTF-8")?;
    let mut remappings: Vec<(String, String)> = Vec::new();
    let mut libs = Vec::new();

    if let Some((name, settings)) = settings(cwd, root)? {
        if settings.foundry {
            return Err(format!(
                "{name} sets foundryProject, which this experiment does not read. Run `forge remappings > remappings.txt`."
            ));
        }
        remappings.extend(settings.remappings);
        libs.extend(settings.libs);
    }
    if let Ok(text) = std::fs::read_to_string(cwd.join("remappings.txt")) {
        for line in text.split(['\n', '\r']).map(str::trim).filter(|l| !l.is_empty()) {
            let (prefix, target) = line
                .split_once('=')
                .filter(|(prefix, _)| !prefix.is_empty())
                .ok_or_else(|| format!("remappings.txt: {line:?} is not prefix=target"))?;
            let target = target.trim();
            let target = if target.starts_with('/') { target.to_owned() } else { format!("{root}/{target}") };
            remappings.push((prefix.trim().to_owned(), target));
        }
    }
    // A later source of the same prefix wins, and the longest matching prefix is used.
    let mut unique: Vec<(String, String)> = Vec::new();
    for (prefix, target) in remappings {
        match unique.iter_mut().find(|(p, _)| *p == prefix) {
            Some(existing) => existing.1 = target,
            None => unique.push((prefix, target)),
        }
    }
    unique.sort_by_key(|(prefix, _)| std::cmp::Reverse(prefix.len()));
    Ok(Config { remappings: unique, libs })
}

struct Settings {
    remappings: Vec<(String, String)>,
    libs: Vec<String>,
    foundry: bool,
}

fn settings(cwd: &Path, root: &str) -> Result<Option<(&'static str, Settings)>, String> {
    for name in ["tevm.config.json", "tevm.json"] {
        if let Ok(text) = std::fs::read_to_string(cwd.join(name)) {
            return Ok(Some((name, compiler_settings(&parse_jsonc(name, &text)?))));
        }
    }
    for name in ["jsconfig.json", "tsconfig.json"] {
        let Ok(text) = std::fs::read_to_string(cwd.join(name)) else { continue };
        let json = parse_jsonc(name, &text)?;
        let options = &json["compilerOptions"];
        let plugin = options["plugins"]
            .as_array()
            .and_then(|plugins| plugins.iter().find(|p| p["name"] == "@tevm/ts-plugin"));
        let Some(plugin) = plugin else { return Ok(None) };
        let mut settings = compiler_settings(plugin);
        let base = options["baseUrl"].as_str();
        let base_dir = base.map_or_else(|| root.to_owned(), |b| crate::paths::resolve(root, b));
        let mut from_paths = Vec::new();
        for (key, targets) in options["paths"].as_object().into_iter().flatten() {
            let Some(target) = targets[0].as_str() else { continue };
            let target = crate::paths::resolve(&base_dir, target.strip_suffix("/*").unwrap_or(target));
            let key = key.strip_suffix('*').filter(|k| k.ends_with('/')).unwrap_or(key);
            from_paths.push((key.to_owned(), format!("{target}/")));
        }
        if base.is_some() {
            // With baseUrl the plugin's own remappings win over `paths`. Without it they lose.
            from_paths.append(&mut settings.remappings);
            settings.remappings = from_paths;
            settings.libs.insert(0, base_dir);
        } else {
            settings.remappings.append(&mut from_paths);
        }
        return Ok(Some((name, settings)));
    }
    Ok(None)
}

fn compiler_settings(json: &Value) -> Settings {
    let text = |v: &Value| v.as_str().map(str::to_owned);
    Settings {
        remappings: json["remappings"]
            .as_object()
            .into_iter()
            .flatten()
            .filter_map(|(prefix, target)| Some((prefix.clone(), text(target)?)))
            .collect(),
        libs: json["libs"].as_array().into_iter().flatten().filter_map(text).collect(),
        foundry: !matches!(json["foundryProject"], Value::Null | Value::Bool(false)),
    }
}

/// JSON with comments and trailing commas, the dialect tsconfig files use.
fn parse_jsonc(name: &str, text: &str) -> Result<Value, String> {
    let bytes = text.trim_start_matches('\u{feff}').as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'"' => {
                let start = i;
                i += 1;
                while i < bytes.len() && bytes[i] != b'"' {
                    i += if bytes[i] == b'\\' { 2 } else { 1 };
                }
                i = (i + 1).min(bytes.len());
                out.extend(&bytes[start..i]);
            }
            b'/' if bytes.get(i + 1) == Some(&b'/') => {
                while i < bytes.len() && bytes[i] != b'\n' {
                    i += 1;
                }
            }
            b'/' if bytes.get(i + 1) == Some(&b'*') => {
                i = bytes[i + 2..].windows(2).position(|w| w == b"*/").map_or(bytes.len(), |n| i + n + 4);
            }
            b @ (b'}' | b']') => {
                while out.last().is_some_and(u8::is_ascii_whitespace) {
                    out.pop();
                }
                if out.last() == Some(&b',') {
                    out.pop();
                }
                out.push(b);
                i += 1;
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    serde_json::from_slice(&out).map_err(|e| format!("{name} is not valid JSON: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_jsonc() {
        let json = parse_jsonc("t", "{ // c\n \"a//\": [1, /* , */ 2, ], \"b\\\"}\": \",]\", }").unwrap();
        assert_eq!(json, serde_json::json!({ "a//": [1, 2], "b\"}": ",]" }));
        assert!(parse_jsonc("t", "{ \"a\" }").is_err());
        assert!(parse_jsonc("t", "{ \"a").is_err());
    }
}
