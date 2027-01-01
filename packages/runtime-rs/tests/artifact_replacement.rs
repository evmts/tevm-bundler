use foundry_compilers_artifacts_solc::Contract;
use serde_json::{json, Value};
use tevm_runtime_rs::{generate_runtime, ContractPackage, ModuleType};

fn contract(value: Value) -> Contract {
    serde_json::from_value(value).expect("valid Foundry artifact")
}

// Consume one JSON initializer, leaving the TS assertion or JS terminator behind.
fn initializer(text: &str) -> Value {
    serde_json::Deserializer::from_str(text)
        .into_iter()
        .next()
        .expect("missing initializer")
        .expect("invalid artifact JSON")
}

fn artifacts(module: &str) -> Value {
    initializer(module.split_once("artifacts = ").unwrap().1)
}

// A's preferred private name is also the second contract's public binding.
const NAMES: [&str; 2] = ["A", "_A"];

#[test]
fn repeated_names_replace_the_whole_artifact() {
    let event = json!({"type":"event", "name":"Ping", "anonymous":true, "inputs":[]});
    // PUSH20 with an unresolved Solidity library address. The other bytecode
    // field can still contain usable bytes and must survive independently.
    let unlinked = "73__$1234567890123456789012345678901234$__00";
    let variants = [
        (contract(json!({})), json!({"humanReadableAbi":[]})),
        (
            contract(json!({"evm":{"bytecode":{"object":"00AB"}}})),
            json!({"humanReadableAbi":[], "bytecode":"0x00ab"}),
        ),
        (
            contract(json!({"evm":{"deployedBytecode":{"object":"0x"}}})),
            json!({"humanReadableAbi":[], "deployedBytecode":"0x"}),
        ),
        (
            contract(json!({"abi":[event], "evm":{
                "bytecode":{"object":"01"}, "deployedBytecode":{"object":"02"}
            }})),
            json!({"humanReadableAbi":["event Ping()"], "abi":[event],
                   "bytecode":"0x01", "deployedBytecode":"0x02"}),
        ),
        (
            contract(json!({"evm":{
                "bytecode":{"object":unlinked}, "deployedBytecode":{"object":"AB00"}
            }})),
            json!({"humanReadableAbi":[], "deployedBytecode":"0xab00"}),
        ),
        (
            contract(json!({"evm":{
                "bytecode":{"object":"00FF"}, "deployedBytecode":{"object":unlinked}
            }})),
            json!({"humanReadableAbi":[], "bytecode":"0x00ff"}),
        ),
    ];

    // All 12^3 ordered triples over 2 names x 6 payloads, including A, _A, A.
    let choices: Vec<_> = NAMES
        .iter()
        .flat_map(|&name| (0..variants.len()).map(move |i| (name, i)))
        .collect();
    for &first in &choices {
        for &second in &choices {
            for &third in &choices {
                check_triple([first, second, third], &variants);
            }
        }
    }
}

fn check_triple(input: [(&str, usize); 3], variants: &[(Contract, Value)]) {
    // Model each key independently by reading the input backwards.
    let winners: Vec<_> = NAMES
        .iter()
        .filter_map(|name| input.iter().rfind(|(key, _)| key == name).copied())
        .collect();
    for include in [false, true] {
        let mut expected = json!({});
        for &(name, i) in &winners {
            let mut value = variants[i].1.clone();
            value["name"] = json!(name);
            if !include {
                let fields = value.as_object_mut().unwrap();
                fields.remove("bytecode");
                fields.remove("deployedBytecode");
            }
            expected[name] = value;
        }

        for kind in [
            ModuleType::Mjs,
            ModuleType::Cjs,
            ModuleType::Ts,
            ModuleType::Dts,
        ] {
            let render = |entries: &[(&str, usize)]| {
                let pairs = entries
                    .iter()
                    .map(|&(name, i)| (name.to_owned(), variants[i].0.clone()))
                    .collect();
                generate_runtime(pairs, kind, ContractPackage::TevmContract, include)
            };
            let module = render(&input);
            if !matches!(kind, ModuleType::Dts) {
                assert_eq!(
                    artifacts(&module),
                    expected,
                    "{input:?} {kind} include={include}"
                );
            }
            // Erasing superseded pairs must preserve the entire module,
            // including generated bindings and declaration literal types.
            assert_eq!(
                module,
                render(&winners),
                "{input:?} {kind} include={include}"
            );
        }
    }
}

#[test]
fn anonymous_events_select_json_arguments_per_surviving_contract() {
    let ordinary = json!({"type":"event","name":"Alpha","anonymous":false,"inputs":[]});
    let anonymous = json!({"type":"event","name":"Zulu","anonymous":true,"inputs":[
        {"name":"who","type":"address","indexed":true}
    ]});
    let mixed = contract(json!({"abi":[ordinary, anonymous]}));
    let plain = contract(json!({"abi":[ordinary]}));
    let pairs = vec![
        ("B".into(), mixed.clone()),
        ("A".into(), mixed),
        ("B".into(), plain),
    ];

    for kind in [ModuleType::Cjs, ModuleType::Mjs, ModuleType::Ts] {
        let module = generate_runtime(
            pairs.clone(),
            kind,
            ContractPackage::TevmContractScoped,
            true,
        );
        let arguments: Vec<_> = module
            .split("\nconst ")
            .skip(1)
            .map(|binding| initializer(binding.split_once(" = ").unwrap().1))
            .collect();
        assert_eq!(
            arguments,
            [
                json!({"name":"A","abi":[ordinary, anonymous]}),
                json!({"name":"B","humanReadableAbi":["event Alpha()"]}),
            ],
            "{kind}"
        );
        assert_eq!(
            artifacts(&module),
            json!({
                "A":{"name":"A","abi":[ordinary, anonymous],"humanReadableAbi":[
                    "event Alpha()", "event Zulu(address indexed who)"
                ]},
                "B":{"name":"B","humanReadableAbi":["event Alpha()"]}
            }),
            "{kind}"
        );
    }
}
