use crate::json::{content, kind};
use serde_json::{Map, Value};
use std::collections::hash_map::DefaultHasher;
use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write;
use std::hash::{Hash, Hasher};

const LEAVES: [&str; 2] = ["paragraph", "heading"];
const HOLDERS: [&str; 10] = ["bulletList", "orderedList", "taskList", "listItem", "taskItem", "table", "tableRow", "tableCell", "tableHeader", "blockquote"];
const TEXT_DEFAULTS: [(&str, &str); 6] = [("tableStyle", "grid"), ("ops", "[]"), ("show", "text"), ("wrap", "inline"), ("kind", "foot"), ("kind", "page")];
const NUMBER_DEFAULTS: [(&str, f64); 7] = [("colspan", 1.0), ("rowspan", 1.0), ("start", 1.0), ("indent", 0.0), ("firstLine", 0.0), ("indentRight", 0.0), ("size", 100.0)];
const SECTIONS: [&str; 3] = ["next", "even", "odd"];
const SHOWN: &str = "show";

pub type Threads = BTreeMap<String, String>;

#[derive(Clone, Copy, Debug)]
pub struct Leaf<'a> {
    pub node: &'a Value,
    pub quote: bool,
    pub spare: bool,
}

#[derive(Debug, Default)]
pub struct Skeleton<'a> {
    pub shape: String,
    pub leaves: Vec<Leaf<'a>>,
}

fn is_blank(name: &str, value: &Value) -> bool {
    match value {
        Value::Null => true,
        Value::Bool(value) => !value && !name.starts_with(SHOWN),
        Value::String(text) => text.is_empty() || TEXT_DEFAULTS.contains(&(name, text)),
        Value::Number(_) => NUMBER_DEFAULTS.iter().any(|known| known.0 == name && value.as_f64() == Some(known.1)),
        Value::Array(list) => list.is_empty() || list.iter().all(Value::is_null),
        Value::Object(own) => own.iter().all(|entry| is_blank(entry.0, entry.1)),
    }
}

fn put(out: &mut String, text: &dyn std::fmt::Debug) {
    write!(out, "{text:?}").expect("text grows in memory");
}

fn object(own: &Map<String, Value>, out: &mut String) {
    let mut entries: Vec<(&String, &Value)> = own.iter().filter(|entry| !is_blank(entry.0, entry.1)).collect();
    entries.sort_by_key(|entry| entry.0);
    out.push('{');
    for (name, value) in entries {
        put(out, name);
        plain(value, out);
    }
    out.push('}');
}

fn plain(value: &Value, out: &mut String) {
    match value {
        Value::Object(own) => object(own, out),
        Value::Array(list) => {
            out.push('[');
            list.iter().for_each(|item| plain(item, out));
            out.push(']');
        }
        Value::Number(number) => put(out, &number.as_f64()),
        Value::String(text) => put(out, text),
        Value::Bool(value) => put(out, value),
        Value::Null => out.push('-'),
    }
}

pub fn text_of(value: &Value) -> String {
    let mut out = String::new();
    plain(value, &mut out);
    out
}

pub fn threads(list: &Value) -> Threads {
    let id = |item: &Value| item["id"].as_str().unwrap_or_default().to_owned();
    list.as_array().into_iter().flatten().map(|item| (id(item), text_of(item))).collect()
}

fn marks(node: &Value, threads: &Threads) -> String {
    let own = |mark: &Value| {
        let mut out = kind(mark).to_owned();
        plain(&mark["attrs"], &mut out);
        let thread = mark["attrs"]["commentId"].as_str().and_then(|id| threads.get(id));
        out.push_str(thread.map_or("", String::as_str));
        out
    };
    let mut all: Vec<String> = node["marks"].as_array().into_iter().flatten().map(own).collect();
    all.sort();
    all.concat()
}

fn children(nodes: &[Value], threads: &Threads, out: &mut String) {
    let mut open: Option<(String, String)> = None;
    let close = |open: Option<(String, String)>, out: &mut String| {
        if let Some((marks, text)) = open {
            out.push_str(&marks);
            put(out, &text);
        }
    };
    for node in nodes {
        let Some(text) = node["text"].as_str() else {
            close(open.take(), out);
            written(node, threads, out);
            continue;
        };
        let marks = marks(node, threads);
        match &mut open {
            Some(last) if last.0 == marks => last.1.push_str(text),
            _ => close(open.replace((marks, text.to_owned())), out),
        }
    }
    close(open, out);
}

fn written(node: &Value, threads: &Threads, out: &mut String) {
    out.push('(');
    out.push_str(kind(node));
    plain(&node["attrs"], out);
    out.push_str(&marks(node, threads));
    children(content(node), threads, out);
    out.push(')');
}

pub fn canonical(node: &Value, threads: &Threads) -> String {
    let mut out = String::new();
    written(node, threads, &mut out);
    out
}

pub fn digest(node: &Value, threads: &Threads) -> u64 {
    let mut hasher = DefaultHasher::new();
    canonical(node, threads).hash(&mut hasher);
    hasher.finish()
}

fn is_bare_item(node: &Value) -> bool {
    let [head, next, ..] = content(node) else { return false };
    kind(node) == "listItem" && kind(head) == "paragraph" && content(head).is_empty() && is_blank("attrs", &head["attrs"]) && kind(next).ends_with("List")
}

fn outlined<'a>(node: &'a Value, quote: bool, out: &mut Skeleton<'a>) -> bool {
    if LEAVES.contains(&kind(node)) {
        out.shape.push('p');
        out.leaves.push(Leaf { node, quote, spare: false });
        return true;
    }
    if !HOLDERS.contains(&kind(node)) {
        return false;
    }
    out.shape.push_str(kind(node));
    plain(&node["attrs"], &mut out.shape);
    out.shape.push('(');
    let first = out.leaves.len();
    let whole = content(node).iter().all(|child| outlined(child, quote || kind(node) == "blockquote", out));
    if is_bare_item(node) {
        out.leaves[first].spare = true;
    }
    out.shape.push(')');
    whole
}

pub fn matched<'a>(old: &'a [Value], new: &'a [Value], count: usize) -> Option<Vec<(Leaf<'a>, Leaf<'a>)>> {
    let (old, new) = (skeleton(old)?, skeleton(new)?);
    let mut pairs: Vec<(Leaf<'a>, Leaf<'a>)> = old.leaves.into_iter().zip(new.leaves).collect();
    let level = pairs.iter().all(|pair| pair.0.spare == pair.1.spare);
    if pairs.len() != count && level {
        pairs.retain(|pair| !pair.0.spare);
    }
    (old.shape == new.shape && pairs.len() == count).then_some(pairs)
}

fn skeleton(nodes: &[Value]) -> Option<Skeleton<'_>> {
    let mut out = Skeleton::default();
    let ends_section = |node: &Value| kind(node) == "pageBreak" && node["attrs"]["kind"].as_str().is_some_and(|kind| SECTIONS.contains(&kind));
    let (body, tail) = match nodes {
        [body @ .., tail] if !body.is_empty() && ends_section(tail) => (body, Some(tail)),
        _ => (nodes, None),
    };
    let whole = body.iter().all(|node| outlined(node, false, &mut out));
    tail.into_iter().for_each(|tail| plain(&tail["attrs"], &mut out.shape));
    (whole && !out.leaves.is_empty()).then_some(out)
}

pub fn comments(node: &Value, out: &mut BTreeSet<String>) {
    let marks = node["marks"].as_array().into_iter().flatten();
    out.extend(marks.filter_map(|mark| mark["attrs"]["commentId"].as_str()).map(str::to_owned));
    content(node).iter().for_each(|child| comments(child, out));
}
