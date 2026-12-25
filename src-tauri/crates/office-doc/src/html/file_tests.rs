use super::document_of;
use crate::tests::{place, ready, shape, undone};
use crate::{Document, Missing, Opened};
use serde_json::{json, Value};

const TEMPLATES: [&str; 8] = ["blank", "report", "official", "contract", "minutes", "resume", "letter", "cover"];

fn known() -> Value {
    serde_json::from_str(include_str!("web.json")).unwrap()
}

fn case<'a>(known: &'a Value, name: &str) -> &'a Value {
    known["cases"].as_array().unwrap().iter().find(|case| case["name"] == name).unwrap()
}

fn plain(node: &Value, defaults: &Value) -> Value {
    let mut node = node.clone();
    let usual = &defaults[node["type"].as_str().unwrap()];
    if let Some(attrs) = node["attrs"].as_object_mut() {
        attrs.retain(|key, value| usual.get(key) != Some(value));
    }
    let map = node.as_object_mut().unwrap();
    if map.get("attrs").is_some_and(|attrs| attrs.as_object().is_none_or(|attrs| attrs.is_empty())) {
        map.remove("attrs");
    }
    for key in ["content", "marks"] {
        if let Some(list) = map.get_mut(key).and_then(Value::as_array_mut) {
            list.iter_mut().for_each(|child| *child = plain(child, defaults));
        }
    }
    node
}

fn file(html: &str) -> Vec<u8> {
    json!({"kind": "doc", "json": html, "page": {"size": "A4", "orientation": "portrait", "margins": {"top": 96, "right": 96, "bottom": 96, "left": 96}, "header": "", "footer": "", "pageNumbers": true}, "later": 1}).to_string().into_bytes()
}

fn missing(html: &str) -> Vec<Missing> {
    match Document::open(&file(html)).unwrap() {
        Opened::Ready(_) => Vec::new(),
        Opened::NeedsFullEditor(missing) => missing,
    }
}

#[test]
fn html_files_become_the_tree_the_web_makes() {
    let known = known();
    let wrong: Vec<String> = known["cases"].as_array().unwrap().iter().filter_map(|case| {
        let read = plain(&document_of(case["html"].as_str().unwrap()).unwrap(), &known["defaults"]);
        (read != case["tree"]).then(|| format!("{}\n  read {read}\n  want {}", case["name"], case["tree"]))
    }).collect();
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

#[test]
fn every_template_opens_and_keeps_its_edits() {
    let known = known();
    for name in TEMPLATES {
        let mut document = ready(&file(case(&known, name)["html"].as_str().unwrap()));
        let before = document.bytes().unwrap();
        document.type_text("Mới ");
        let after = shape(&document);
        let written: Value = serde_json::from_slice(&document.bytes().unwrap()).unwrap();
        assert!(written["json"].is_object() && written["later"] == 1, "{name}");
        assert_eq!(shape(&ready(&document.bytes().unwrap())), after, "{name}");
        undone(&mut document, &before);
    }
}

#[test]
fn an_html_file_is_not_changed_by_opening_it() {
    let mut document = ready(&file("<p>một <strong>hai</strong></p>"));
    assert!(!document.is_changed());
    place(&mut document, &[0], 0);
    document.type_text("x");
    assert!(document.is_changed());
}

#[test]
fn unsupported_html_names_what_it_holds() {
    assert_eq!(missing("<p><span data-merge-block=\"next\"></span></p>"), [Missing::MergeField]);
    assert_eq!(missing(&"<blockquote>".repeat(5000)), [Missing::Html]);
}
