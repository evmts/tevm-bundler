//! JSON values and the exact text that `JSON.stringify(value, null, 2)` produces.

#[derive(Clone, Debug, PartialEq)]
pub enum J {
    Bool(bool),
    Num(u32),
    Str(String),
    Arr(Vec<J>),
    /// Keys in output order.
    Obj(Vec<(String, J)>),
}

pub fn obj<const N: usize>(v: [(&str, J); N]) -> J {
    J::Obj(v.into_iter().map(|(k, v)| (k.to_owned(), v)).collect())
}
pub fn s(v: impl Into<String>) -> J {
    J::Str(v.into())
}

impl J {
    pub fn get(&self, key: &str) -> Option<&J> {
        match self {
            J::Obj(v) => v.iter().find(|(k, _)| k == key).map(|(_, v)| v),
            _ => None,
        }
    }
    pub fn str(&self) -> &str {
        if let J::Str(s) = self { s } else { "" }
    }
    pub fn items(&self) -> &[J] {
        if let J::Arr(v) = self { v } else { &[] }
    }

    pub fn compact(&self) -> String {
        let mut o = String::new();
        self.write(&mut o, None);
        o
    }
    pub fn pretty(&self) -> String {
        let mut o = String::new();
        self.write(&mut o, Some(0));
        o
    }

    fn write(&self, o: &mut String, indent: Option<usize>) {
        let line = |o: &mut String, n: Option<usize>| {
            if let Some(n) = n {
                o.push('\n');
                o.extend(std::iter::repeat_n(' ', n));
            }
        };
        let inner = indent.map(|n| n + 2);
        match self {
            J::Bool(b) => o.push_str(if *b { "true" } else { "false" }),
            J::Num(n) => o.push_str(&n.to_string()),
            J::Str(s) => quote(s, o),
            J::Arr(v) if v.is_empty() => o.push_str("[]"),
            J::Obj(v) if v.is_empty() => o.push_str("{}"),
            J::Arr(v) => {
                o.push('[');
                for (i, x) in v.iter().enumerate() {
                    if i > 0 {
                        o.push(',');
                    }
                    line(o, inner);
                    x.write(o, inner);
                }
                line(o, indent);
                o.push(']');
            }
            J::Obj(v) => {
                o.push('{');
                for (i, (k, x)) in v.iter().enumerate() {
                    if i > 0 {
                        o.push(',');
                    }
                    line(o, inner);
                    quote(k, o);
                    o.push_str(if indent.is_some() { ": " } else { ":" });
                    x.write(o, inner);
                }
                line(o, indent);
                o.push('}');
            }
        }
    }
}

pub fn quote(s: &str, o: &mut String) {
    o.push('"');
    for c in s.chars() {
        match c {
            '"' => o.push_str("\\\""),
            '\\' => o.push_str("\\\\"),
            '\n' => o.push_str("\\n"),
            '\r' => o.push_str("\\r"),
            '\t' => o.push_str("\\t"),
            '\u{8}' => o.push_str("\\b"),
            '\u{c}' => o.push_str("\\f"),
            c if c < ' ' => o.push_str(&format!("\\u{:04x}", c as u32)),
            c => o.push(c),
        }
    }
    o.push('"');
}
