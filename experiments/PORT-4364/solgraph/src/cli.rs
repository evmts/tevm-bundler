//! The same file as a command: the kernel maps it, `solgraph_start` relocates it, and it runs
//! with no interpreter, no libc and no Node.

use crate::graph::{expand, Entry, Graph};
use crate::resolve::{Config, Resolver};
use crate::{report, sys};
use alloc::vec::Vec;

const USAGE: &[u8] = b"Solidity import graph\n\n\
	solgraph graph    [options] <file|dir>...  print {\"file\":[\"import\",...]} as JSON\n\
	solgraph affected [options] <file|dir>...  print the entries that reach a changed file\n\n\
	-c, --changed <file|->      changed file, or a list on standard input\n\
	-r, --remap <prefix=target> import remapping\n\
	-l, --lib <dir>             library directory\n\n\
	Exit status: 0 complete, 1 usage or I/O error, 2 some file could not be read or resolved.\n\
	With status 2, `affected` also prints every entry whose graph is incomplete.\n";

fn json_string(out: &mut Vec<u8>, text: &[u8]) {
    out.push(b'"');
    for &b in text {
        match b {
            b'"' | b'\\' => out.extend_from_slice(&[b'\\', b]),
            0..=0x1f => {
                out.extend_from_slice(b"\\u00");
                out.push(b'0' + (b >> 4));
                out.push(b"0123456789abcdef"[b as usize & 15]);
            }
            _ => out.push(b),
        }
    }
    out.push(b'"');
}

fn json(graph: &Graph) -> Vec<u8> {
    let mut out = Vec::from(*b"{");
    for (id, node) in graph.nodes.iter().enumerate() {
        out.extend_from_slice(if id == 0 { b"\n" } else { b",\n" });
        json_string(&mut out, &node.path);
        out.extend_from_slice(b":[");
        for (i, edge) in node.edges.iter().enumerate() {
            if i > 0 {
                out.push(b',');
            }
            json_string(&mut out, &graph.nodes[edge.target].path);
        }
        out.push(b']');
    }
    out.extend_from_slice(b"\n}\n");
    out
}

fn fail(message: &[u8]) -> i32 {
    let mut line = Vec::from(*b"solgraph: ");
    line.extend_from_slice(message);
    line.push(b'\n');
    let _ = sys::write_all(2, &line);
    1
}

pub fn run(args: &[&[u8]]) -> i32 {
    let mut config = Config {
        remappings: Vec::new(),
        libs: Vec::new(),
    };
    let mut roots = Vec::new();
    let mut changed = Vec::new();
    let Some((&command, mut rest)) = args.split_first() else {
        return fail(USAGE);
    };
    if !matches!(command, b"graph" | b"affected") {
        return fail(USAGE);
    }
    while let Some((&arg, tail)) = rest.split_first() {
        rest = tail;
        if !arg.starts_with(b"-") {
            roots.push(arg.to_vec());
            continue;
        }
        let Some((&value, tail)) = rest.split_first() else {
            return fail(USAGE);
        };
        rest = tail;
        match arg {
            b"-r" | b"--remap" => match value.iter().position(|&b| b == b'=') {
                Some(at) => config
                    .remappings
                    .push((value[..at].to_vec(), value[at + 1..].to_vec())),
                None => return fail(USAGE),
            },
            b"-l" | b"--lib" => config.libs.push(value.to_vec()),
            b"-c" | b"--changed" if value == b"-" => match sys::read_stdin() {
                Ok(list) => changed.extend(
                    list.split(|&b| b == b'\n')
                        .filter(|line| !line.is_empty())
                        .map(<[u8]>::to_vec),
                ),
                Err(_) => return fail(b"cannot read standard input"),
            },
            b"-c" | b"--changed" => changed.push(value.to_vec()),
            _ => return fail(USAGE),
        }
    }
    if roots.is_empty() {
        return fail(USAGE);
    }
    let mut resolver = Resolver::new(config);
    let files = match expand(&mut resolver, &roots) {
        Ok(files) => files,
        Err((path, errno)) => {
            let mut message = Vec::new();
            report::io(&mut message, &path, errno);
            return fail(&message);
        }
    };
    let entries = files
        .iter()
        .map(|path| Entry {
            path: path.clone(),
            source: None,
        })
        .collect();
    let graph = Graph::load(&mut resolver, entries, false, false);
    let out = if command == b"graph" {
        json(&graph)
    } else {
        let Ok(affected) = graph.affected(&mut resolver, &changed) else {
            return fail(b"cannot read a changed file");
        };
        let mut out = Vec::new();
        for i in affected {
            out.extend_from_slice(&files[i]);
            out.push(b'\n');
        }
        out
    };
    let mut faults = Vec::new();
    for node in &graph.nodes {
        if let Some(fault) = &node.fault {
            faults.extend_from_slice(b"solgraph: ");
            report::fault(&mut faults, &node.path, fault);
            faults.push(b'\n');
        }
    }
    let _ = sys::write_all(2, &faults);
    match sys::write_all(1, &out) {
        Err(_) => 1,
        Ok(()) if faults.is_empty() => 0,
        Ok(()) => 2,
    }
}
