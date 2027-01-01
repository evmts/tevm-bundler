//! `solmap`: typed `.sol` imports for TypeScript 7, without running solc.
//!
//! With no arguments it serves the content mapper protocol on stdio. Two commands exist for
//! tests and debugging:
//!
//! ```text
//! solmap abi  <base> <file.sol>...   JSON ABI per contract, as solc would print it
//! solmap emit <base> <file.sol>      virtual TypeScript module
//! ```

mod abi;
mod emit;
mod json;
mod lex;
mod rpc;
mod syntax;
mod world;

use json::quoted;
use rpc::Project;
use std::io::{self, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::ExitCode;

fn absolute(path: &str) -> io::Result<PathBuf> {
    Ok(world::normalize(&std::env::current_dir()?.join(path)))
}

/// One JSON line per file: `{"file", "contracts": {name: {"abi", "human"}}, "problems"}`.
fn print_abi(project: &mut Project, file: &Path, out: &mut impl Write) -> io::Result<()> {
    let Some(id) = project.world.load(file, None) else {
        return writeln!(out, "{{\"file\":{},\"error\":\"unreadable\"}}", quoted(&file.to_string_lossy()));
    };
    let resolver = abi::Resolver { world: &project.world };
    let mut contracts = Vec::new();
    let mut problems: Vec<String> = project.world.unit(id).problems.iter().map(|p| quoted(&p.1)).collect();
    problems.extend(project.world.unresolved(id).map(|p| quoted(p.1)));
    for (index, contract) in project.world.unit(id).contracts.iter().enumerate() {
        let interface = resolver.interface(world::ContractId(id, index));
        problems.extend(interface.problems.iter().map(|p| quoted(&p.2)));
        let human: Vec<_> = interface.entries.iter().map(|e| quoted(&emit::human(e))).collect();
        contracts.push(format!(
            "{}:{{\"abi\":{},\"human\":[{}]}}",
            quoted(&contract.name.name),
            emit::solc_abi(&interface),
            human.join(",")
        ));
    }
    let file = quoted(&file.to_string_lossy());
    writeln!(out, "{{\"file\":{file},\"contracts\":{{{}}},\"problems\":[{}]}}", contracts.join(","), problems.join(","))
}

fn run() -> io::Result<ExitCode> {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    let mut stdout = io::stdout().lock();
    match arguments.iter().map(String::as_str).collect::<Vec<_>>().as_slice() {
        [] => rpc::serve(&mut BufReader::new(io::stdin().lock()), &mut stdout)?,
        ["abi", base, files @ ..] => {
            let mut project = Project::open(&absolute(base)?, None);
            for file in files {
                print_abi(&mut project, &absolute(file)?, &mut stdout)?;
            }
        }
        ["emit", base, file] => match Project::open(&absolute(base)?, None).transform(&absolute(file)?, None) {
            Some(module) => {
                stdout.write_all(module.text.as_bytes())?;
                for (span, message) in module.problems {
                    eprintln!("{file}:{}: {message}", span.start);
                }
            }
            None => {
                eprintln!("Cannot read {file}");
                return Ok(ExitCode::FAILURE);
            }
        },
        _ => {
            eprintln!("Usage: solmap [abi <base> <file>... | emit <base> <file>]");
            return Ok(ExitCode::from(2));
        }
    }
    Ok(ExitCode::SUCCESS)
}

fn main() -> ExitCode {
    run().unwrap_or_else(|error| {
        eprintln!("solmap: {error}");
        ExitCode::FAILURE
    })
}
