//! Messages for people, shared by the addon and the command.

use crate::graph::Fault;
use crate::resolve::ResolveError;
use crate::sys::{Errno, EISDIR, ELOOP, ENOENT, ENOTDIR};
use alloc::vec::Vec;

pub fn number(out: &mut Vec<u8>, mut n: usize) {
    let start = out.len();
    loop {
        out.push(b'0' + (n % 10) as u8);
        n /= 10;
        if n == 0 {
            break;
        }
    }
    out[start..].reverse();
}

fn errno(out: &mut Vec<u8>, errno: Errno) {
    let known: &[u8] = match errno {
        ENOENT => b"no such file",
        ENOTDIR => b"not a directory",
        EISDIR => b"is a directory",
        ELOOP => b"too many symbolic links",
        13 => b"permission denied",
        _ => b"system error ",
    };
    out.extend_from_slice(known);
    if known.ends_with(b" ") {
        number(out, errno as usize);
    }
}

/// Stable error code, exposed to JavaScript as `error.code`.
pub fn code(fault: &Fault) -> &'static [u8] {
    match fault {
        Fault::Read(_) | Fault::NotUtf8 => b"SOLGRAPH_READ",
        Fault::Syntax(_) => b"SOLGRAPH_SYNTAX",
        Fault::Unresolved { .. } => b"SOLGRAPH_UNRESOLVED",
    }
}

pub fn fault(out: &mut Vec<u8>, path: &[u8], fault: &Fault) {
    out.extend_from_slice(path);
    match fault {
        Fault::Read(error) => {
            out.extend_from_slice(b": cannot read: ");
            errno(out, *error);
        }
        Fault::NotUtf8 => out.extend_from_slice(b": not valid UTF-8"),
        Fault::Syntax(error) => {
            out.extend_from_slice(b": byte ");
            number(out, error.at);
            out.extend_from_slice(b": ");
            out.extend_from_slice(error.what.as_bytes());
        }
        Fault::Unresolved { import, why } => {
            out.extend_from_slice(b": cannot resolve \"");
            out.extend_from_slice(import);
            out.extend_from_slice(b"\": ");
            match why {
                ResolveError::NotFound => {
                    out.extend_from_slice(b"not in node_modules, remappings or libs")
                }
                ResolveError::LeavesTarget => {
                    out.extend_from_slice(b"path leaves its remapping target")
                }
                ResolveError::Nul => out.extend_from_slice(b"path contains a NUL byte"),
                ResolveError::Io(error) => errno(out, *error),
            }
        }
    }
}

pub fn io(out: &mut Vec<u8>, path: &[u8], error: Errno) {
    out.extend_from_slice(path);
    out.extend_from_slice(b": ");
    errno(out, error);
}
