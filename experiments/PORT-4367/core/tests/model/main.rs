mod disk;

use disk::{Disk, SECOND};
use proptest::prelude::*;
use solgraph::{store::Store, Config, Freshness, Graph, OpCounts, Project, Reason};
use std::path::PathBuf;

/// Two project files, one package of three files and one remapped library.
/// Every run also opens the `package.json` of each package it uses, present or not.
const PACKAGES: u64 = 1;
const FILES: &[(&str, &str)] = &[
    (
        "C:/p/src/Token.sol",
        "import \"@oz/contracts/token/ERC20.sol\";\nimport \"./lib/Math.sol\";\nimport \"solmate/Owned.sol\";",
    ),
    ("C:/p/src/lib/Math.sol", "library Math {}"),
    ("C:/p/node_modules/@oz/contracts/token/ERC20.sol", "import \"./IERC20.sol\";\nimport \"../utils/Context.sol\";"),
    ("C:/p/node_modules/@oz/contracts/token/IERC20.sol", "interface IERC20 {}"),
    ("C:/p/node_modules/@oz/contracts/utils/Context.sol", "contract Context {}"),
    ("C:/p/lib/solmate/src/Owned.sol", "contract Owned {}"),
];
const ENTRY: &str = "C:/p/src/Token.sol";

struct Run {
    graph: Graph,
    ops: OpCounts,
}

struct Workspace<'d> {
    disk: &'d Disk,
    config: Config,
    _dir: tempfile::TempDir,
}

impl<'d> Workspace<'d> {
    fn new(disk: &'d Disk) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let config = Config {
            root: r"c:\p".into(),
            remappings: vec![("solmate/".into(), r"lib\solmate\src".into())],
            store: Some(dir.path().join("cache/graph")),
            ..Config::default()
        };
        Workspace {
            disk,
            config,
            _dir: dir,
        }
    }

    fn store(&self) -> PathBuf {
        self.config.store.clone().unwrap()
    }

    /// One process: open, resolve, save.
    fn run(&self) -> Run {
        self.run_entry(ENTRY)
    }

    fn run_entry(&self, entry: &str) -> Run {
        self.disk.ops.take();
        let mut project = Project::open(self.disk, self.config.clone()).unwrap();
        let graph = project.graph(entry, None);
        project.save().unwrap();
        Run {
            graph,
            ops: self.disk.ops.take(),
        }
    }

    /// The answer of a run that knows nothing.
    fn cold(&self) -> Graph {
        let config = Config {
            store: None,
            ..self.config.clone()
        };
        Project::open(self.disk, config).unwrap().graph(ENTRY, None)
    }
}

fn ids(graph: &Graph) -> Vec<&str> {
    graph.modules.keys().map(String::as_str).collect()
}

/// Id, source and code of each module.
type Modules = Vec<(String, String, String)>;

/// Everything a caller can observe.
fn facts(graph: &Graph) -> (Modules, Vec<String>, Vec<String>) {
    let text = |list: &[solgraph::Problem]| {
        let mut all: Vec<_> = list.iter().map(ToString::to_string).collect();
        all.sort();
        all
    };
    let modules = graph
        .modules
        .values()
        .map(|m| (m.id.clone(), m.source.to_string(), m.code()))
        .collect();
    (modules, text(&graph.errors), text(&graph.warnings))
}

fn clean(graph: &Graph) {
    assert_eq!((&graph.errors, &graph.warnings), (&vec![], &vec![]));
}

#[test]
fn a_warm_run_opens_no_source_file_and_an_edit_opens_one() {
    let disk = Disk::new(FILES);
    let work = Workspace::new(&disk);
    let cold = work.run();
    clean(&cold.graph);
    assert_eq!(ids(&cold.graph).len(), FILES.len());
    assert_eq!(cold.ops.read, FILES.len() as u64 + PACKAGES);
    // The scope directories and the package root answer the walk to the files. No file is probed one by one.
    assert_eq!(cold.ops.stat, 0);

    let warm = work.run();
    assert_eq!(facts(&warm.graph), facts(&cold.graph));
    assert_eq!((warm.ops.read, warm.ops.stat), (PACKAGES, 0));
    assert_eq!(
        (warm.ops.list, warm.ops.real),
        (cold.ops.list, cold.ops.real)
    );

    disk.write("C:/p/src/lib/Math.sol", "library Math { }");
    disk.pass(10 * SECOND);
    let edited = work.run();
    assert_eq!((edited.ops.read, edited.ops.stat), (1 + PACKAGES, 0));
    assert_eq!(facts(&edited.graph), facts(&work.cold()));
    assert_eq!(work.run().ops.read, PACKAGES);
}

#[test]
fn a_long_lived_project_sees_edits_after_a_refresh() {
    let disk = Disk::new(FILES);
    let work = Workspace::new(&disk);
    let mut project = Project::open(&disk, work.config.clone()).unwrap();
    project.graph(ENTRY, None);
    disk.write("C:/p/src/lib/Math.sol", "import \"./New.sol\";");
    disk.write("C:/p/src/lib/New.sol", "contract New {}");
    disk.pass(10 * SECOND);
    assert_eq!(
        project.graph(ENTRY, None).modules.len(),
        FILES.len(),
        "one view until refresh"
    );
    disk.ops.take();
    project.refresh();
    let graph = project.graph(ENTRY, None);
    assert_eq!(facts(&graph), facts(&work.cold()));
    assert!(graph.modules.contains_key("C:/p/src/lib/New.sol"));
}

#[test]
fn one_file_has_one_id_however_it_is_reached() {
    let mut files = FILES.to_vec();
    files.push((
        "C:/p/src/Routes.sol",
        r#"import "./lib/Math.sol";
import "./LIB/math.sol";
import "../src/lib/Math.sol";
import ".\\lib\\Math.sol";
import "@src/lib/Math.sol";
import "c:/p/src/lib/Math.sol";
import "\\\\?\\C:\\p\\src\\lib\\Math.sol";
import "/p/src/lib/Math.sol";
import "./Routes.sol";"#,
    ));
    let disk = Disk::new(&files);
    let mut work = Workspace::new(&disk);
    work.config
        .remappings
        .push(("@src/".into(), r"C:\P\SRC".into()));
    for entry in [
        r"c:\p\src\Routes.sol",
        "C:/P/src/ROUTES.sol",
        r"\\?\C:\p\src\Routes.sol",
        r"src\Routes.sol",
    ] {
        let graph = work.run_entry(entry).graph;
        assert_eq!(graph.errors, []);
        assert_eq!(graph.entry, "C:/p/src/Routes.sol");
        assert_eq!(
            ids(&graph),
            ["C:/p/src/Routes.sol", "C:/p/src/lib/Math.sol"],
            "{entry}"
        );
    }
}

#[test]
fn win32_aliases_of_a_file_do_not_resolve() {
    // CreateFileW opens Math.sol for each of these. A case-sensitive disk opens nothing.
    for alias in [
        "./lib/Math.sol.",
        "./lib/Math.sol ",
        "./lib/Math.sol::$DATA",
        "./lib./Math.sol",
        "./lib/*.sol",
        "./lib/MAT~1",
        // Names in node_modules are looked up one by one, not in a listing.
        "@oz./contracts/utils/Context.sol",
        "openzeppelin~1/A.sol",
    ] {
        let mut files = FILES.to_vec();
        files.push(("C:/p/src/Alias.sol", ""));
        files.push(("C:/p/node_modules/openzeppelin-contracts/A.sol", ""));
        let disk = Disk::new(&files);
        disk.write("C:/p/src/Alias.sol", &format!("import \"{alias}\";"));
        let graph = Workspace::new(&disk).run_entry("C:/p/src/Alias.sol").graph;
        assert_eq!(graph.modules.len(), 1, "{alias}");
        assert_eq!(
            graph.errors[0].reason,
            Reason::NotFound { similar: None },
            "{alias}"
        );
    }
}

#[test]
fn a_wrong_case_import_resolves_here_and_names_the_portable_spelling() {
    let disk = Disk::new(FILES);
    disk.write(
        ENTRY,
        "contract A {}\nimport \"@OZ/contracts/Token/erc20.sol\";\nimport \"./lib/Math.sol\";",
    );
    let work = Workspace::new(&disk);
    let graph = work.run().graph;
    assert_eq!(graph.errors, []);
    assert_eq!(
        graph.warnings.iter().map(ToString::to_string).collect::<Vec<_>>(),
        ["C:/p/src/Token.sol:2: import \"@OZ/contracts/Token/erc20.sol\" fails on a case-sensitive disk; \
          write \"@oz/contracts/token/ERC20.sol\""]
    );
    // The importers inside the package agree on the same ids.
    assert_eq!(graph.modules.len(), 5);
}

#[test]
fn links_lead_to_one_real_id_and_may_not_leave_a_remapping() {
    let disk = Disk::new(FILES);
    // pnpm: node_modules/pkg is a junction into a store that holds the package next to its dependencies.
    disk.write(
        "C:/p/node_modules/.pnpm/pkg@1/node_modules/pkg/A.sol",
        "import \"dep/B.sol\";",
    );
    disk.write(
        "C:/p/node_modules/.pnpm/dep@1/node_modules/dep/B.sol",
        "contract B {}",
    );
    disk.junction(
        "C:/p/node_modules/.pnpm/pkg@1/node_modules/dep",
        "C:/p/node_modules/.pnpm/dep@1/node_modules/dep",
    );
    disk.junction(
        "C:/p/node_modules/pkg",
        "C:/p/node_modules/.pnpm/pkg@1/node_modules/pkg",
    );
    disk.junction("C:/p/node_modules/same-parent", "C:/p/node_modules/other");
    disk.write("C:/p/node_modules/other/O.sol", "");
    disk.write("C:/outside/Secret.sol", "contract Secret {}");
    disk.junction("C:/p/lib/solmate/src/out", "C:/outside");
    disk.write(
        ENTRY,
        "import \"pkg/A.sol\";\nimport \"direct/A.sol\";\nimport \"same-parent/O.sol\";",
    );
    let mut work = Workspace::new(&disk);
    work.config
        .remappings
        .push(("direct/".into(), "node_modules/pkg".into()));
    let graph = work.run().graph;
    clean(&graph);
    assert_eq!(
        ids(&graph),
        [
            "C:/p/node_modules/.pnpm/dep@1/node_modules/dep/B.sol",
            "C:/p/node_modules/.pnpm/pkg@1/node_modules/pkg/A.sol",
            "C:/p/node_modules/other/O.sol",
            ENTRY
        ]
    );
    for escape in [
        "solmate/out/Secret.sol",
        "solmate/../../../../outside/Secret.sol",
        "solmate/..\\\\..\\\\x.sol",
    ] {
        disk.write(ENTRY, &format!("import \"{escape}\";"));
        let graph = work.run().graph;
        assert!(
            matches!(graph.errors[0].reason, Reason::LeavesRemapping { .. }),
            "{escape}: {graph:?}"
        );
        assert_eq!(graph.modules.len(), 1);
    }
}

#[test]
fn a_nearer_package_shadows_and_a_deleted_file_is_an_error() {
    let disk = Disk::new(FILES);
    let work = Workspace::new(&disk);
    work.run();
    // Nothing the first run read has changed.
    disk.write(
        "C:/p/src/node_modules/@oz/contracts/token/ERC20.sol",
        "contract Nearer {}",
    );
    disk.pass(10 * SECOND);
    let shadowed = work.run();
    assert_eq!(shadowed.ops.read, 1 + PACKAGES);
    assert_eq!(facts(&shadowed.graph), facts(&work.cold()));
    assert_eq!(shadowed.graph.modules.len(), 4);
    disk.remove("C:/p/src/node_modules/@oz/contracts/token/ERC20.sol");
    disk.remove("C:/p/src/lib/Math.sol");
    let deleted = work.run().graph;
    assert_eq!(facts(&deleted), facts(&work.cold()));
    assert_eq!(deleted.errors[0].spec, "./lib/Math.sol");
    // The rest of the graph is still there.
    assert_eq!(deleted.modules.len(), 5);
}

#[test]
fn an_edit_within_the_clock_step_of_the_first_read_is_seen() {
    let disk = Disk::new(FILES);
    let work = Workspace::new(&disk);
    disk.write("C:/p/src/lib/Math.sol", "library MathA {}");
    assert_eq!(work.run().ops.read, FILES.len() as u64 + PACKAGES);
    // Same size, same time stamp.
    disk.write("C:/p/src/lib/Math.sol", "library MathB {}");
    let graph = work.run().graph;
    assert_eq!(
        &*graph.modules["C:/p/src/lib/Math.sol"].source,
        "library MathB {}"
    );
    disk.pass(10 * SECOND);
    assert_eq!(
        work.run().ops.read,
        1 + PACKAGES,
        "still in doubt, so read once more"
    );
    assert_eq!(work.run().ops.read, PACKAGES, "settled");
}

#[test]
fn a_same_size_reinstall_with_a_fixed_modification_time_is_seen() {
    let disk = Disk::new(FILES);
    let package = "C:/p/node_modules/@oz/contracts/utils/Context.sol";
    disk.extract(package, "// v5.6.0\n");
    disk.pass(10 * SECOND);
    let work = Workspace::new(&disk);
    work.run();
    // Past the 15 seconds in which a deleted name hands down its creation time.
    disk.remove(package);
    disk.pass(20 * SECOND);
    disk.extract(package, "// v5.6.1\n");
    disk.pass(10 * SECOND);
    let run = work.run();
    assert_eq!(&*run.graph.modules[package].source, "// v5.6.1\n");
    assert_eq!(run.ops.read, 1 + PACKAGES);
}

#[test]
fn a_reinstall_that_leaves_every_stamp_in_place_is_seen_by_its_version() {
    let disk = Disk::new(FILES);
    let (manifest, file) = (
        "C:/p/node_modules/@oz/contracts/package.json",
        "C:/p/node_modules/@oz/contracts/utils/Context.sol",
    );
    let work = Workspace::new(&disk);
    for (version, new_version) in [(true, "5.6.0"), (true, "5.6.1"), (false, "5.6.2")] {
        // Deleted and written again within 15 seconds: the creation time tunnels through.
        if version {
            disk.extract(manifest, &format!("{{\"version\":\"{new_version}\"}}"));
        }
        disk.extract(file, &format!("// v{new_version}\n"));
        disk.pass(5 * SECOND);
        let graph = work.run().graph;
        // The control: without a new version nothing gives the change away, and the old text comes back.
        let expected = if version { new_version } else { "5.6.1" };
        assert_eq!(&*graph.modules[file].source, format!("// v{expected}\n"));
    }
}

#[test]
fn a_save_is_seen_once_the_writer_has_closed_the_file() {
    let disk = Disk::new(FILES);
    let work = Workspace::new(&disk);
    work.run();
    let file = "C:/p/src/lib/Math.sol";
    disk.write_unclosed(file, "library Changed {}");
    disk.pass(10 * SECOND);
    assert_eq!(&*work.run().graph.modules[file].source, "library Math {}");
    disk.close(file);
    assert_eq!(
        &*work.run().graph.modules[file].source,
        "library Changed {}"
    );
}

/// The known limit of trusting directory records, and what covers it.
#[test]
fn a_write_through_another_hard_link() {
    let disk = Disk::new(FILES);
    let ours = "C:/p/src/lib/Math.sol";
    let package = "C:/p/node_modules/@oz/contracts/utils/Context.sol";
    disk.hard_link(ours, "C:/elsewhere/Math.sol");
    disk.hard_link(package, "C:/store/Context.sol");
    let work = Workspace::new(&disk);
    work.run();
    assert_eq!(
        work.run().ops.stat,
        1,
        "only the hard-linked project file is asked directly"
    );

    disk.write("C:/elsewhere/Math.sol", "library Changed {}");
    disk.write("C:/store/Context.sol", "contract Changed {}");
    disk.pass(10 * SECOND);
    let listing = work.run().graph;
    assert_eq!(&*listing.modules[ours].source, "library Changed {}");
    // Editing a package manager's store in place is not seen. This is the price of `Freshness::Listing`.
    assert_eq!(&*listing.modules[package].source, "contract Context {}");

    let mut careful = Workspace::new(&disk);
    careful.config.store = work.config.store.clone();
    careful.config.freshness = Freshness::Content;
    let content = careful.run();
    assert_eq!(
        &*content.graph.modules[package].source,
        "contract Changed {}"
    );
    assert_eq!(content.ops.read, FILES.len() as u64 + PACKAGES);
}

#[test]
fn a_huge_directory_is_listed_once_and_probed_afterwards() {
    let disk = Disk::new(FILES);
    for i in 0..3000 {
        disk.write(&format!("C:/p/src/lib/Generated{i}.sol"), "");
    }
    disk.pass(10 * SECOND);
    let work = Workspace::new(&disk);
    let cold = work.run();
    let warm = work.run();
    assert_eq!(warm.ops.list, cold.ops.list - 1);
    assert_eq!(
        (warm.ops.real, warm.ops.stat, warm.ops.read),
        (cold.ops.real + 1, 1, PACKAGES)
    );
    assert_eq!(facts(&warm.graph), facts(&cold.graph));
}

#[test]
fn an_unsaved_buffer_changes_only_its_own_graph() {
    let disk = Disk::new(FILES);
    let work = Workspace::new(&disk);
    let mut project = Project::open(&disk, work.config.clone()).unwrap();
    let typed = project.graph(
        ENTRY,
        Some("import \"./lib/Math.sol\";\ncontract Half { function f("),
    );
    assert_eq!(ids(&typed), [ENTRY, "C:/p/src/lib/Math.sol"]);
    let saved = project.graph(ENTRY, None);
    assert_eq!(facts(&saved), facts(&work.cold()));
    let unsaved = project.graph("C:/p/src/Untitled.sol", Some("import \"./Token.sol\";"));
    assert_eq!(unsaved.modules.len(), FILES.len() + 1);
}

#[test]
fn a_foreign_or_damaged_store_is_ignored() {
    let disk = Disk::new(FILES);
    let work = Workspace::new(&disk);
    let cold = facts(&work.run().graph);
    let good = std::fs::read(work.store()).unwrap();
    for bad in [
        vec![],
        b"SOLGRAF0".to_vec(),
        good[..good.len() / 2].to_vec(),
        {
            let mut flipped = good.clone();
            let middle = flipped.len() / 2;
            flipped[middle] ^= 1;
            flipped
        },
    ] {
        std::fs::write(work.store(), bad).unwrap();
        let run = work.run();
        assert_eq!(run.ops.read, FILES.len() as u64 + PACKAGES);
        assert_eq!(facts(&run.graph), cold);
        assert_eq!(
            std::fs::read(work.store()).unwrap().len(),
            good.len(),
            "rewritten"
        );
    }
}

/// Re-hashes damaged content, so the field checks behind the checksum are what is tested.
fn reseal(mut file: Vec<u8>) -> Vec<u8> {
    if file.len() >= 40 {
        let hash = blake3::hash(&file[40..]);
        file[8..40].copy_from_slice(hash.as_bytes());
    }
    file
}

#[test]
fn an_empty_path_is_an_error_like_in_solc() {
    let disk = Disk::new(FILES);
    disk.write(ENTRY, "import \"\";\nimport \"./lib/Math.sol\";");
    let graph = Workspace::new(&disk).run().graph;
    assert_eq!((graph.modules.len(), graph.errors.len()), (2, 1));
    assert_eq!((graph.errors[0].line, &*graph.errors[0].spec), (1, ""));
}

#[test]
fn a_literal_outside_its_source_is_rejected() {
    let disk = Disk::new(FILES);
    let work = Workspace::new(&disk);
    work.run();
    let good = Store::load(&work.store());
    assert_eq!(good.files.len(), FILES.len());
    for (start, end) in [(0, 0), (4, 5), (9, 8), (8, 4000)] {
        let mut store = Store::load(&work.store());
        let record = store.files.get_mut(ENTRY).unwrap();
        let mut literals = record.literals.to_vec();
        (literals[0].start, literals[0].end) = (start, end);
        record.literals = literals.into();
        assert!(Store::decode(&store.encode()).is_none(), "{start}..{end}");
    }
}

#[derive(Clone, Debug)]
enum Change {
    Write(usize, usize),
    Remove(usize),
    Reinstall(usize, usize),
    Wait(u64),
    Restart,
}

const PLACES: &[&str] = &[
    ENTRY,
    "C:/p/src/lib/Math.sol",
    "C:/p/src/Math.sol",
    "C:/p/node_modules/pkg/Math.sol",
    "C:/p/src/node_modules/pkg/Math.sol",
    "C:/p/lib/solmate/src/Math.sol",
];
/// Package directories of two of the places.
const PACKAGES_AT: &[&str] = &["C:/p/node_modules/pkg", "C:/p/src/node_modules/pkg"];
/// Equal lengths, so size alone never gives a change away.
const TEXTS: &[&str] = &[
    "import \"./Math.sol\";    ",
    "import \"./lib/math.sol\";",
    "import \"pkg/Math.sol\";  ",
    "import \"solmate/Math.sol\"",
    "contract Nothing { }     ",
    "import \"./TOKEN.sol\";   ",
];

fn change() -> impl Strategy<Value = Change> {
    prop_oneof![
        6 => (0..PLACES.len(), 0..TEXTS.len()).prop_map(|(p, t)| Change::Write(p, t)),
        2 => (0..PLACES.len()).prop_map(Change::Remove),
        2 => (0..PACKAGES_AT.len(), 0..TEXTS.len()).prop_map(|(p, t)| Change::Reinstall(p, t)),
        3 => prop_oneof![Just(0), Just(1), Just(SECOND), Just(5 * SECOND)].prop_map(Change::Wait),
        3 => Just(Change::Restart),
    ]
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 400, failure_persistence: None, ..ProptestConfig::default() })]

    /// AGENTS.md invariant 3: a warm answer equals the cold answer after any history.
    #[test]
    fn fuzz_warm_equals_cold(changes in proptest::collection::vec(change(), 1..40)) {
        let disk = Disk::new(&[(ENTRY, TEXTS[0])]);
        let work = Workspace::new(&disk);
        let mut project = Project::open(&disk, work.config.clone()).unwrap();
        for (step, change) in changes.into_iter().enumerate() {
            match change {
                Change::Write(place, text) => disk.write(PLACES[place], TEXTS[text]),
                Change::Remove(place) => disk.remove(PLACES[place]),
                Change::Reinstall(place, text) => {
                    disk.extract(&format!("{}/package.json", PACKAGES_AT[place]), &format!("{{\"version\":\"1.0.{step:02}\"}}"));
                    disk.extract(&format!("{}/Math.sol", PACKAGES_AT[place]), TEXTS[text]);
                }
                Change::Wait(nanos) => disk.pass(nanos),
                Change::Restart => {
                    project.save().unwrap();
                    project = Project::open(&disk, work.config.clone()).unwrap();
                }
            }
            project.refresh();
            prop_assert_eq!(facts(&project.graph(ENTRY, None)), facts(&work.cold()));
        }
    }

    /// The warnings on a case-insensitive disk are exactly the failures on a case-sensitive one.
    #[test]
    fn fuzz_warnings_predict_a_case_sensitive_disk(flips in proptest::collection::vec(any::<u32>(), FILES.len())) {
        let flipped: Vec<(String, String)> = FILES.iter().zip(&flips).map(|((path, text), flips)| {
            // Flip some letters inside the import literals only.
            let mut in_text = false;
            let mut letter = 0;
            let text = text.chars().map(|c| {
                in_text ^= c == '"';
                letter += u32::from(in_text && c.is_ascii_alphabetic());
                let flip = in_text && c.is_ascii_alphabetic() && flips.rotate_left(letter) & 7 == 7;
                match flip {
                    true if c.is_ascii_uppercase() => c.to_ascii_lowercase(),
                    true => c.to_ascii_uppercase(),
                    false => c,
                }
            }).collect();
            (path.to_string(), text)
        }).collect();
        let files: Vec<(&str, &str)> = flipped.iter().map(|(p, t)| (p.as_str(), t.as_str())).collect();
        let folded = Disk::new(&files);
        let windows = Workspace::new(&folded).run().graph;
        let exact = Disk::case_sensitive(&files);
        // Look at every module, because a failed import hides what is behind it.
        let mut fails = vec![];
        for (path, _) in &files {
            let mut config = Workspace::new(&exact).config;
            config.root = "C:/p".into();
            let graph = Project::open(&exact, config).unwrap().graph(path, None);
            fails.extend(graph.errors.into_iter().filter(|p| p.importer == *path).map(|p| (p.importer, p.line)));
        }
        let mut warns: Vec<_> = windows.warnings.iter().map(|p| (p.importer.clone(), p.line)).collect();
        warns.extend(windows.errors.iter().map(|p| (p.importer.clone(), p.line)));
        fails.sort();
        warns.sort();
        // The remapping prefix is matched exactly on both, so a flipped prefix fails on both.
        prop_assert_eq!(warns, fails);
        // Applying the suggestions removes every warning.
        let mut fixed = std::collections::BTreeMap::new();
        for problem in &windows.warnings {
            let Reason::Spelling { portable } = &problem.reason else { panic!("{problem:?}") };
            let text = fixed.entry(&problem.importer).or_insert_with(|| {
                windows.modules[&problem.importer].source.to_string()
            });
            *text = text.replace(&format!("\"{}\"", problem.spec), &format!("\"{portable}\""));
        }
        fixed.iter().for_each(|(path, text)| folded.write(path, text));
        prop_assert_eq!(Workspace::new(&folded).run().graph.warnings, vec![]);
    }

    #[test]
    fn fuzz_store_never_panics_and_never_lies(at in any::<prop::sample::Index>(), byte in any::<u8>(), cut in any::<bool>()) {
        let disk = Disk::new(FILES);
        let work = Workspace::new(&disk);
        work.run();
        let good = std::fs::read(work.store()).unwrap();
        let original = Store::decode(&good).unwrap();
        prop_assert_eq!(original.encode(), good.clone());
        let mut bad = good.clone();
        let at = at.index(bad.len());
        if cut { bad.truncate(at) } else { bad[at] = byte }
        if bad != good {
            prop_assert!(Store::decode(&bad).is_none());
            // With a valid checksum the content may differ, but decoding must stay total.
            let _ = Store::decode(&reseal(bad));
        }
    }
}
