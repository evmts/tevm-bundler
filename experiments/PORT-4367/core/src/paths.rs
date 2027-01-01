//! Path semantics as pure functions of a [`Flavor`], so the Windows rules run and are tested on any host.
//!
//! Every module id is absolute, uses `/`, has an upper-case drive letter, has no `\\?\` prefix and no dot segments.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Flavor {
    Posix,
    Windows,
}

impl Flavor {
    pub const HOST: Flavor = if cfg!(windows) {
        Flavor::Windows
    } else {
        Flavor::Posix
    };
}

/// Splits an absolute path into its root (`/`, `C:/` or `//server/share/`) and the rest.
/// Returns `None` for relative, drive-relative (`C:x`) and device (`\\.\`) paths.
fn split_root(flavor: Flavor, path: &str) -> Option<(String, &str)> {
    if flavor == Flavor::Posix {
        return path.starts_with('/').then(|| ("/".to_owned(), path));
    }
    let (path, unc) = match path.strip_prefix("//?/") {
        Some(rest) => match rest.strip_prefix("UNC/") {
            Some(share) => (share, true),
            None => (rest, false),
        },
        None => match path.strip_prefix("//") {
            Some(share) => (share, true),
            None => (path, false),
        },
    };
    if unc {
        let mut parts = path.splitn(3, '/');
        let server = parts.next().filter(|s| !s.is_empty() && *s != ".")?;
        let share = parts.next().filter(|s| !s.is_empty())?;
        return Some((format!("//{server}/{share}/"), parts.next().unwrap_or("")));
    }
    match path.as_bytes() {
        [drive, b':', b'/', ..] if drive.is_ascii_alphabetic() => Some((
            format!("{}:/", drive.to_ascii_uppercase() as char),
            &path[3..],
        )),
        _ => None,
    }
}

/// Appends `/`-separated `segments` to the absolute directory `base`, resolving `.` and `..` lexically.
/// `..` stops at the root, as it does in Win32 and POSIX.
pub fn join(base: &str, segments: &str) -> String {
    let root = root_len(base);
    let mut out = base.to_owned();
    for segment in segments.split('/') {
        match segment {
            "" | "." => {}
            ".." => {
                let cut = out.rfind('/').unwrap_or(0).max(root.saturating_sub(1));
                out.truncate(if cut < root { root } else { cut });
            }
            name => {
                if !out.ends_with('/') {
                    out.push('/');
                }
                out.push_str(name);
            }
        }
    }
    out
}

/// Length of the root prefix of a path this module produced, including its trailing `/`.
fn root_len(path: &str) -> usize {
    if let Some(share) = path.strip_prefix("//") {
        let mut slashes = share.match_indices('/').map(|(i, _)| i + 3);
        slashes.next();
        return slashes.next().unwrap_or(path.len());
    }
    match path.as_bytes() {
        [_, b':', b'/', ..] => 3,
        _ => 1,
    }
}

/// Normalizes a host path. Relative and drive-less paths resolve against `base`, which must already be normalized.
pub fn normalize(flavor: Flavor, base: Option<&str>, path: &str) -> Option<String> {
    let slashed;
    let path = if flavor == Flavor::Windows {
        slashed = path.replace('\\', "/");
        slashed.as_str()
    } else {
        path
    };
    if let Some((root, rest)) = split_root(flavor, path) {
        return Some(join(&root, rest));
    }
    let base = base?;
    match path.as_bytes() {
        // `C:x` depends on hidden per-drive process state.
        [_, b':', ..] if flavor == Flavor::Windows => None,
        [b'/', b'/', ..] if flavor == Flavor::Windows => None,
        [b'/', ..] => Some(join(&base[..root_len(base)], path)),
        _ => Some(join(base, path)),
    }
}

/// The parent directory, or `None` at a root.
pub fn parent(path: &str) -> Option<&str> {
    let root = root_len(path);
    if path.len() <= root {
        return None;
    }
    let cut = path.rfind('/')?;
    Some(&path[..cut.max(root - usize::from(cut >= root))])
}

pub fn file_name(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

/// Whether `path` is `dir` or lies below it.
pub fn is_within(dir: &str, path: &str) -> bool {
    path.strip_prefix(dir)
        .is_some_and(|rest| rest.is_empty() || dir.ends_with('/') || rest.starts_with('/'))
}

/// Folds a file name the way NTFS compares names: one UTF-16 unit at a time, with no multi-character mappings.
pub fn fold(name: &str) -> String {
    name.chars()
        .map(|c| {
            let mut upper = c.to_uppercase();
            match (upper.next(), upper.next()) {
                (Some(u), None) if (c as u32) < 0x1_0000 && (u as u32) < 0x1_0000 => u,
                _ => c,
            }
        })
        .collect()
}

/// Whether Win32 would open this component under a different name than the one written:
/// streams (`a.sol::$DATA`), stripped trailing dots and spaces, and wildcards.
pub fn is_win32_alias(name: &str) -> bool {
    name.ends_with(['.', ' '])
        || name
            .chars()
            .any(|c| c < ' ' || matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*'))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn win(path: &str) -> Option<String> {
        normalize(Flavor::Windows, Some("D:/base/dir"), path)
    }

    #[test]
    fn every_windows_spelling_of_one_file_has_one_id() {
        for spelling in [
            r"C:\proj\src\A.sol",
            r"c:\proj\src\A.sol",
            "C:/proj/src/A.sol",
            r"\\?\C:\proj\src\A.sol",
            "//?/c:/proj/src/A.sol",
            r"C:\proj\src\.\x\..\A.sol",
            r"C:\proj\\src\A.sol",
        ] {
            assert_eq!(
                win(spelling).as_deref(),
                Some("C:/proj/src/A.sol"),
                "{spelling}"
            );
        }
        for spelling in [
            r"\\srv\share\a\b.sol",
            r"\\?\UNC\srv\share\a\b.sol",
            "//srv/share/a/./b.sol",
        ] {
            assert_eq!(
                win(spelling).as_deref(),
                Some("//srv/share/a/b.sol"),
                "{spelling}"
            );
        }
    }

    #[test]
    fn relative_and_drive_less_windows_paths_use_the_base() {
        assert_eq!(win(r"lib\oz").as_deref(), Some("D:/base/dir/lib/oz"));
        assert_eq!(win(r"..\oz").as_deref(), Some("D:/base/oz"));
        assert_eq!(win(r"\oz\x").as_deref(), Some("D:/oz/x"));
        assert_eq!(win(r"..\..\..\..\x").as_deref(), Some("D:/x"));
        // Drive-relative and device paths depend on hidden state or name no file.
        for bad in ["C:x.sol", r"\\.\PhysicalDrive0", "//", r"\\srv"] {
            assert_eq!(win(bad), None, "{bad}");
        }
    }

    #[test]
    fn dot_dot_never_climbs_above_a_root() {
        for (base, up, expected) in [
            ("C:/a", "../../../b", "C:/b"),
            ("//s/h/a", "../../../b", "//s/h/b"),
            ("/a/b", "../../../c", "/c"),
            ("C:/a/b", "..", "C:/a"),
            ("C:/a", "..", "C:/"),
            ("/a", "..", "/"),
        ] {
            assert_eq!(join(base, up), expected);
        }
    }

    #[test]
    fn parents_stop_at_the_root() {
        let chain = |mut path: &'static str| {
            let mut all = vec![];
            while let Some(up) = parent(path) {
                all.push(up);
                path = up;
            }
            all
        };
        assert_eq!(chain("C:/a/b.sol"), ["C:/a", "C:/"]);
        assert_eq!(chain("/a/b.sol"), ["/a", "/"]);
        assert_eq!(chain("//s/h/a/b.sol"), ["//s/h/a", "//s/h/"]);
    }

    #[test]
    fn containment_needs_a_separator() {
        assert!(is_within("C:/lib", "C:/lib/a.sol"));
        assert!(is_within("C:/", "C:/lib"));
        assert!(!is_within("C:/lib", "C:/library/a.sol"));
    }

    #[test]
    fn posix_backslashes_are_ordinary_characters() {
        assert_eq!(
            normalize(Flavor::Posix, None, r"/a\b/c").as_deref(),
            Some(r"/a\b/c")
        );
        assert_eq!(
            normalize(Flavor::Posix, Some("/r"), "x/../y").as_deref(),
            Some("/r/y")
        );
    }

    #[test]
    fn folding_matches_ntfs_upcase_for_single_unit_mappings_only() {
        assert_eq!(fold("Straße-é.sol"), "STRAßE-É.SOL");
        assert_eq!(fold("ERC20.sol"), fold("erc20.SOL"));
        assert_ne!(fold("ß"), fold("ss"));
    }

    #[test]
    fn win32_aliases_are_recognized() {
        for alias in ["A.sol.", "A.sol ", "A.sol::$DATA", "A?.sol", "*"] {
            assert!(is_win32_alias(alias), "{alias}");
        }
        assert!(!is_win32_alias("A.t.sol"));
    }
}
