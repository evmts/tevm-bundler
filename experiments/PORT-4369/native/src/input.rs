use serde::de::{MapAccess, Visitor};
use serde::{Deserialize, Deserializer};
use std::borrow::Cow;
use std::fmt;

#[derive(Deserialize)]
pub struct Param<'a> {
    #[serde(borrow, rename = "type")]
    pub kind: Cow<'a, str>,
    #[serde(borrow, default)]
    pub name: Cow<'a, str>,
    #[serde(default)]
    pub indexed: bool,
    #[serde(borrow, default)]
    pub components: Option<Vec<Param<'a>>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Item<'a> {
    #[serde(borrow, rename = "type")]
    pub kind: Cow<'a, str>,
    #[serde(borrow, default)]
    pub name: Cow<'a, str>,
    #[serde(borrow, default)]
    pub state_mutability: Cow<'a, str>,
    #[serde(default)]
    pub anonymous: bool,
    #[serde(borrow, default)]
    pub inputs: Vec<Param<'a>>,
    #[serde(borrow, default)]
    pub outputs: Vec<Param<'a>>,
}

#[derive(Deserialize, Default)]
pub struct Notice {
    #[serde(default)]
    pub notice: Option<String>,
}

#[derive(Deserialize, Default)]
pub struct Userdoc<'a> {
    #[serde(default)]
    pub notice: Option<String>,
    #[serde(borrow, default)]
    pub methods: Ordered<'a, Notice>,
}

#[derive(Deserialize, Default)]
pub struct Bytecode<'a> {
    #[serde(borrow, default)]
    pub object: Cow<'a, str>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Evm<'a> {
    #[serde(borrow, default)]
    pub bytecode: Bytecode<'a>,
    #[serde(borrow, default)]
    pub deployed_bytecode: Bytecode<'a>,
}

#[derive(Deserialize)]
pub struct Contract<'a> {
    #[serde(borrow)]
    pub abi: &'a serde_json::value::RawValue,
    #[serde(borrow, default)]
    pub userdoc: Userdoc<'a>,
    #[serde(borrow, default)]
    pub evm: Evm<'a>,
}

/// JSON object entries in source order.
pub struct Ordered<'a, V>(pub Vec<(Cow<'a, str>, V)>);

impl<V> Default for Ordered<'_, V> {
    fn default() -> Self {
        Self(Vec::new())
    }
}

#[derive(Deserialize)]
struct Key<'a>(#[serde(borrow)] Cow<'a, str>);

impl<'de: 'a, 'a, V: Deserialize<'de>> Deserialize<'de> for Ordered<'a, V> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Entries<V>(std::marker::PhantomData<V>);
        impl<'de, V: Deserialize<'de>> Visitor<'de> for Entries<V> {
            type Value = Vec<(Cow<'de, str>, V)>;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("an object")
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                let mut entries = Vec::new();
                while let Some((Key(key), value)) = map.next_entry()? {
                    entries.push((key, value));
                }
                Ok(entries)
            }
        }
        deserializer
            .deserialize_map(Entries(std::marker::PhantomData))
            .map(Ordered)
    }
}
