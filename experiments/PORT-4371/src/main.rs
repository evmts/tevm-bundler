use std::path::Path;
use std::process::ExitCode;
use tevm_modgen::{generate_project, ModuleType, Options};

const USAGE: &str = "\
Usage: tevm-modgen <solc-output.json> --out <dir> [options]

Writes one module per Solidity source in a solc standard-JSON output, or in a
Hardhat or Foundry build-info file. Files that would not change are not written.

  --types <list>    ts, dts, mjs, cjs, separated by commas (default: ts)
  --no-bytecode     leave creation and deployed bytecode out
  --package <name>  @tevm/contract (default) or tevm/contract
  --root <dir>      absolute project directory, for absolute source names
  --stats           print counts and peak memory as JSON

Exit status: 0 done, 1 some or all modules were not generated, 2 usage error.
";

struct Arguments {
    input: String,
    out: String,
    types: Vec<ModuleType>,
    include_bytecode: bool,
    package: String,
    root: Option<String>,
    stats: bool,
}

fn parse(mut arguments: impl Iterator<Item = String>) -> Option<Arguments> {
    let (mut input, mut out) = (None, None);
    let mut parsed = Arguments {
        input: String::new(),
        out: String::new(),
        types: vec![ModuleType::Ts],
        include_bytecode: true,
        package: "@tevm/contract".to_owned(),
        root: None,
        stats: false,
    };
    while let Some(argument) = arguments.next() {
        match argument.as_str() {
            "--out" => out = Some(arguments.next()?),
            "--types" => {
                parsed.types = arguments
                    .next()?
                    .split(',')
                    .map(ModuleType::parse)
                    .collect::<Option<_>>()?
            }
            "--no-bytecode" => parsed.include_bytecode = false,
            "--package" => parsed.package = arguments.next()?,
            "--root" => parsed.root = Some(arguments.next().filter(|root| root.starts_with('/'))?),
            "--stats" => parsed.stats = true,
            flag if flag.starts_with('-') => return None,
            _ if input.is_none() => input = Some(argument),
            _ => return None,
        }
    }
    parsed.input = input?;
    parsed.out = out?;
    Some(parsed)
}

/// Peak resident memory of this process in KiB, as the kernel counted it.
fn peak_kib() -> Option<u64> {
    let status = std::fs::read_to_string("/proc/self/status").ok()?;
    let line = status
        .lines()
        .find_map(|line| line.strip_prefix("VmHWM:"))?;
    line.trim().trim_end_matches(" kB").parse().ok()
}

fn main() -> ExitCode {
    let Some(arguments) = parse(std::env::args().skip(1)) else {
        eprint!("{USAGE}");
        return ExitCode::from(2);
    };
    let options = Options {
        types: &arguments.types,
        include_bytecode: arguments.include_bytecode,
        package: &arguments.package,
        root: arguments.root.as_deref(),
    };
    match generate_project(
        Path::new(&arguments.input),
        Path::new(&arguments.out),
        &options,
    ) {
        Err(error) => {
            eprintln!("tevm-modgen: {error}");
            ExitCode::FAILURE
        }
        Ok(report) => {
            for failure in &report.failures {
                eprintln!("tevm-modgen: {failure}");
            }
            if arguments.stats {
                println!(
                    "{{\"modules\":{},\"contracts\":{},\"written\":{},\"unchanged\":{},\"failed\":{},\"peakKiB\":{}}}",
                    report.modules,
                    report.contracts,
                    report.written,
                    report.unchanged,
                    report.failures.len(),
                    peak_kib().unwrap_or(0),
                );
            }
            if report.failures.is_empty() {
                ExitCode::SUCCESS
            } else {
                ExitCode::FAILURE
            }
        }
    }
}
