//! `solface [name=value ...]`: options as in `parse_request`, plus `out=DIR` to write files.
//! Without `out`, prints the JSON report. Exit code 3 means that some file needs the compiler.
#![forbid(unsafe_code)]

use solface::{emit::Format, parse_request, report, Session};
use std::io::Write;

fn main() {
    std::process::exit(run().unwrap_or_else(|e| {
        eprintln!("solface: {e}");
        2
    }));
}

fn run() -> Result<i32, String> {
    let cwd = std::env::current_dir().map_err(|e| e.to_string())?.to_string_lossy().into_owned();
    let absolute = |v: &str| if v.starts_with('/') { v.to_owned() } else { format!("{cwd}/{v}") };
    let mut out_dir = None;
    let mut lines = vec![];
    for a in std::env::args().skip(1) {
        match a.split_once('=') {
            Some(("out", v)) => out_dir = Some(v.to_owned()),
            Some(("entry", v)) => lines.push(format!("entry={}", absolute(v))),
            Some(("lib", v)) => lines.push(format!("lib={}", absolute(v))),
            Some(("remap", v)) => {
                let (k, t) = v.split_once('=').ok_or("write remap=prefix=target")?;
                lines.push(format!("remap={k}={}", absolute(t)));
            }
            _ => lines.push(a),
        }
    }
    let (options, entries) = parse_request(&lines.join("\n"))?;
    if entries.is_empty() {
        return Err("usage: solface entry=File.sol [format=mjs|cjs|ts|dts|json] [out=DIR] [remap=a=b] [lib=DIR]".into());
    }
    let suffix = match options.format {
        Format::Mjs => "mjs",
        Format::Cjs => "cjs",
        Format::Ts => "ts",
        Format::Dts => "d.ts",
        Format::Json => "json",
    };
    let mut session = Session::new(options);
    loop {
        let want = session.wanted(&entries);
        if want.is_empty() {
            break;
        }
        for p in want {
            let src = std::fs::read(&p).ok().map(|b| String::from_utf8_lossy(&b).into_owned());
            session.provide(&p, src.as_deref());
        }
    }
    let result = session.run(&entries);
    let undecided = result.values().filter(|o| o.code.is_err()).count();
    match out_dir {
        None => {
            let mut o = std::io::stdout().lock();
            o.write_all(report(&result).as_bytes()).and_then(|()| o.write_all(b"\n")).map_err(|e| e.to_string())?;
        }
        Some(dir) => {
            std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            for (p, o) in &result {
                match &o.code {
                    Ok(code) => {
                        let name = p.rsplit('/').next().unwrap_or(p);
                        let to = format!("{dir}/{name}.{suffix}");
                        std::fs::write(&to, code).map_err(|e| format!("{to}: {e}"))?;
                        println!("{to}");
                    }
                    Err(e) => eprintln!("needs solc: {p}: {e}"),
                }
            }
        }
    }
    Ok(if undecided > 0 { 3 } else { 0 })
}
