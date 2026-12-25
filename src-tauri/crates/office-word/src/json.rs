use serde_json::{Map, Value};

pub type Attrs = Map<String, Value>;

const MARK_ORDER: [&str; 14] = ["link", "textStyle", "bold", "code", "italic", "strike", "underline", "highlight", "subscript", "superscript", "comment", "insertion", "deletion", "formatChange"];

#[derive(Clone, Debug, PartialEq)]
pub struct Mark {
    pub name: &'static str,
    pub attrs: Attrs,
}

impl Mark {
    pub fn new(name: &'static str, attrs: Attrs) -> Self {
        Self { name, attrs }
    }

    fn rank(&self) -> usize {
        MARK_ORDER.iter().position(|name| *name == self.name).unwrap_or(MARK_ORDER.len())
    }

    fn to_value(&self) -> Value {
        let mut out = Map::from_iter([("type".to_owned(), Value::from(self.name))]);
        if !self.attrs.is_empty() {
            out.insert("attrs".to_owned(), Value::Object(self.attrs.clone()));
        }
        Value::Object(out)
    }
}

pub fn attrs<const N: usize>(entries: [(&str, Value); N]) -> Attrs {
    entries.into_iter().map(|(name, value)| (name.to_owned(), value)).collect()
}

pub fn node(kind: &str, attrs: Attrs, content: Vec<Value>) -> Value {
    let mut out = Map::from_iter([("type".to_owned(), Value::from(kind))]);
    if !attrs.is_empty() {
        out.insert("attrs".to_owned(), Value::Object(attrs));
    }
    if !content.is_empty() {
        out.insert("content".to_owned(), Value::Array(content));
    }
    Value::Object(out)
}

pub fn marked(mut node: Value, marks: &[Mark]) -> Value {
    if marks.is_empty() {
        return node;
    }
    let mut marks: Vec<&Mark> = marks.iter().collect();
    marks.sort_by_key(|mark| mark.rank());
    node["marks"] = marks.into_iter().map(Mark::to_value).collect();
    node
}

pub fn text(text: &str) -> Value {
    Value::Object(attrs([("type", Value::from("text")), ("text", Value::from(text))]))
}

pub fn paragraph() -> Value {
    node("paragraph", Map::new(), Vec::new())
}

pub fn kind(node: &Value) -> &str {
    node["type"].as_str().unwrap_or_default()
}

pub fn content(node: &Value) -> &[Value] {
    node["content"].as_array().map_or(&[], Vec::as_slice)
}
