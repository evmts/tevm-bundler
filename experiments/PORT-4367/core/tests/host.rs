//! The same promises on the host's own file system. Runs on Linux and Windows; the expectations that differ say why.

use solgraph::{Config, Freshness, Graph, OpCounts, OsFs, Project, Reason};
use std::{fs, path::Path, thread::sleep, time::Duration};

fn write(root: &Path, files: &[(&str, &str)]) {
    for (path, text) in files {
        let path = root.join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }
}

fn run(root: &Path, entry: &str, freshness: Freshness) -> (Graph, OpCounts) {
    let config = Config {
        root: root.to_str().unwrap().into(),
        remappings: vec![("lib/".into(), "vendor/lib".into())],
        store: Some(root.join(".cache/graph")),
        freshness,
        ..Config::default()
    };
    let mut project = Project::open(OsFs::default(), config).unwrap();
    let graph = project.graph(entry, None);
    project.save().unwrap();
    (graph, project.fs.ops.take())
}

const FILES: &[(&str, &str)] = &[
    (
        "src/A.sol",
        "import \"./B.sol\";\nimport \"pkg/C.sol\";\nimport \"lib/D.sol\";",
    ),
    ("src/B.sol", "import \"./A.sol\";"),
    ("node_modules/pkg/C.sol", "contract C {}"),
    ("vendor/lib/D.sol", "contract D {}"),
];

/// Leaves the two seconds in which a file could change again without a new time stamp.
fn settle() {
    sleep(Duration::from_millis(2100));
}

#[test]
fn warm_runs_open_nothing_that_did_not_change() {
    let dir = tempfile::tempdir().unwrap();
    write(dir.path(), FILES);
    settle();
    let (cold, ops) = run(dir.path(), "src/A.sol", Freshness::Listing);
    assert_eq!((&cold.errors, &cold.warnings), (&vec![], &vec![]));
    // Four sources and one package.json.
    assert_eq!((cold.modules.len(), ops.read), (4, 5));
    let (warm, ops) = run(dir.path(), "src/A.sol", Freshness::Listing);
    assert_eq!(format!("{warm:?}"), format!("{cold:?}"));
    // A Windows listing carries sizes and times. Other systems need one stat per file.
    assert_eq!((ops.read, ops.stat), (1, if cfg!(windows) { 0 } else { 4 }));

    write(dir.path(), &[("vendor/lib/D.sol", "contract E {}")]);
    settle();
    let (edited, ops) = run(dir.path(), "src/A.sol", Freshness::Listing);
    assert_eq!(ops.read, 2);
    assert!(edited
        .modules
        .values()
        .any(|m| &*m.source == "contract E {}"));
    assert_eq!(run(dir.path(), "src/A.sol", Freshness::Content).1.read, 5);
}

#[test]
fn a_wrong_case_import_warns_or_fails_with_the_same_advice() {
    let dir = tempfile::tempdir().unwrap();
    write(dir.path(), FILES);
    write(dir.path(), &[("src/E.sol", "import \"./b.sol\";")]);
    let (graph, _) = run(dir.path(), "src/E.sol", Freshness::Listing);
    if cfg!(any(windows, target_os = "macos")) {
        assert_eq!(graph.errors, []);
        assert_eq!(
            graph.warnings[0].reason,
            Reason::Spelling {
                portable: "./B.sol".into()
            }
        );
        assert!(graph.modules.keys().any(|id| id.ends_with("/src/B.sol")));
    } else {
        assert_eq!(
            graph.errors[0].reason,
            Reason::NotFound {
                similar: Some("B.sol".into())
            }
        );
    }
}

#[test]
fn names_the_host_would_quietly_change_do_not_resolve() {
    let dir = tempfile::tempdir().unwrap();
    write(dir.path(), FILES);
    for alias in ["./B.sol.", "./B.sol ", "./B.sol::$DATA", "./NUL"] {
        write(
            dir.path(),
            &[("src/F.sol", &format!("import \"{alias}\";"))],
        );
        let opens = dir.path().join("src").join(alias).exists();
        println!("{alias:?} opens through the host API: {opens}");
        let (graph, _) = run(dir.path(), "src/F.sol", Freshness::Content);
        assert_eq!((graph.modules.len(), graph.errors.len()), (1, 1), "{alias}");
    }
}

#[test]
fn paths_beyond_260_characters_work_and_keep_plain_ids() {
    let dir = tempfile::tempdir().unwrap();
    let deep = "a-directory-name-of-forty-characters-00/".repeat(8);
    let root = dir.path().canonicalize().unwrap();
    write(
        &root,
        &[
            (&format!("{deep}G.sol"), "import \"./H.sol\";"),
            (&format!("{deep}H.sol"), ""),
        ],
    );
    let (graph, _) = run(&root, &format!("{deep}G.sol"), Freshness::Listing);
    assert_eq!(
        (graph.modules.len(), graph.errors.len()),
        (2, 0),
        "{graph:?}"
    );
    assert!(graph
        .modules
        .keys()
        .all(|id| id.len() > 260 && !id.contains('\\') && !id.contains('?')));
}

#[test]
fn bytes_that_are_not_text_are_an_error_at_that_file() {
    let dir = tempfile::tempdir().unwrap();
    write(dir.path(), FILES);
    fs::write(dir.path().join("src/B.sol"), b"import \"\xff\";").unwrap();
    let (graph, _) = run(dir.path(), "src/A.sol", Freshness::Listing);
    assert_eq!(graph.modules.len(), 3);
    assert!(matches!(graph.errors[0].reason, Reason::Unreadable(_)));
}

#[cfg(unix)]
#[test]
fn a_linked_package_has_its_real_id_and_a_link_may_not_leave_a_remapping() {
    use std::os::unix::fs::symlink;
    let dir = tempfile::tempdir().unwrap();
    write(dir.path(), FILES);
    write(
        dir.path(),
        &[
            ("store/pkg@2/C.sol", "contract C2 {}"),
            ("src/G.sol", "import \"pkg2/C.sol\";"),
        ],
    );
    symlink("../store/pkg@2", dir.path().join("node_modules/pkg2")).unwrap();
    symlink("../../store", dir.path().join("vendor/lib/out")).unwrap();
    let (graph, _) = run(dir.path(), "src/G.sol", Freshness::Listing);
    assert!(
        graph
            .modules
            .keys()
            .any(|id| id.ends_with("/store/pkg@2/C.sol")),
        "{graph:?}"
    );
    write(
        dir.path(),
        &[("src/G.sol", "import \"lib/out/pkg@2/C.sol\";")],
    );
    let (graph, _) = run(dir.path(), "src/G.sol", Freshness::Listing);
    assert!(matches!(
        graph.errors[0].reason,
        Reason::LeavesRemapping { .. }
    ));
}
