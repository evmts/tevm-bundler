//! The improved binding as a static musl command, the current stack's answer to an image without
//! Node: `solgraph_improved <changed file> <file|dir>...` prints the affected entries.

#[allow(dead_code)]
#[path = "lib.rs"]
mod graph;

use std::io::Write;

fn main() {
    let mut args = std::env::args().skip(1);
    let changed = args.next().into_iter().collect();
    match graph::graph_js(args.collect(), changed, Vec::new(), Vec::new()) {
        Ok(graph) => {
            let mut out = graph.affected.join("\n");
            out.push('\n');
            for fault in &graph.errors {
                eprintln!("{}: {}", fault.file, fault.message);
            }
            let written = std::io::stdout().write_all(out.as_bytes()).is_ok();
            std::process::exit(if !written {
                1
            } else if graph.errors.is_empty() {
                0
            } else {
                2
            });
        }
        Err(error) => {
            eprintln!("{}", error.reason);
            std::process::exit(1);
        }
    }
}
