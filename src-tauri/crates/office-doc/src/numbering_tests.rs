use crate::numbering::has_number;
use crate::tests::{doc, place, ready, undone};
use crate::{BlockStyle, Document};
use serde_json::{json, Value};

fn heading(level: u8, label: Option<&str>, text: &str) -> Value {
    json!({"type": "heading", "attrs": {"level": level, "numberLabel": label}, "content": [{"type": "text", "text": text}]})
}

fn labels(document: &Document) -> Vec<String> {
    document.blocks().iter().map(|node| node.word("numberLabel").unwrap_or_default()).collect()
}

fn chapters() -> Document {
    doc(json!([heading(1, Some("1."), "Mở đầu"), heading(2, Some("1.1."), "Lý do"), heading(2, Some("1.2."), "Mục tiêu"), heading(1, Some("2."), "Nội dung"), heading(2, Some("2.1."), "Khảo sát")]))
}

#[test]
fn removing_a_numbered_heading_renumbers_the_rest_in_one_step() {
    let mut document = chapters();
    let before = document.bytes().unwrap();
    crate::tests::select(&mut document, (&[1], 0), (&[2], 0));
    document.backspace(crate::Unit::Letter);
    assert_eq!(labels(&document), ["1.", "1.1.", "2.", "2.1."]);
    undone(&mut document, &before);
    assert_eq!(labels(&document), ["1.", "1.1.", "1.2.", "2.", "2.1."]);
}

#[test]
fn a_heading_made_between_others_takes_the_next_number() {
    let mut document = chapters();
    let before = document.bytes().unwrap();
    place(&mut document, &[1], "Lý do".len());
    document.enter();
    document.type_text("Phạm vi");
    assert_eq!(labels(&document), ["1.", "1.1.", "", "1.2.", "2.", "2.1."]);
    document.set_block_style(&BlockStyle::Heading(2));
    assert_eq!(labels(&document), ["1.", "1.1.", "1.2.", "1.3.", "2.", "2.1."]);
    undone(&mut document, &before);
}

#[test]
fn turning_a_heading_into_text_drops_its_number() {
    let mut document = chapters();
    place(&mut document, &[0], 0);
    document.set_block_style(&BlockStyle::Paragraph);
    assert_eq!(labels(&document)[0], "");
    let saved: Value = serde_json::from_slice(&document.bytes().unwrap()).unwrap();
    assert!(saved["json"]["content"][0]["attrs"]["numberLabel"].is_null());
}

#[test]
fn typing_in_a_heading_keeps_numbers_and_unknown_slots() {
    let mut content = json!([heading(1, Some("Chương I"), "Mở đầu"), heading(1, Some("Chương II"), "Kết quả")]);
    content[0]["attrs"]["numberSlot"] = "abc".into();
    let mut document = doc(content);
    place(&mut document, &[0], 0);
    document.type_text("A");
    let saved: Value = serde_json::from_slice(&document.bytes().unwrap()).unwrap();
    assert_eq!(saved["json"]["content"][0]["attrs"], json!({"level": 1, "numberLabel": "Chương I", "numberSlot": "abc"}));
    assert_eq!(labels(&document), ["Chương I", "Chương II"]);
    assert!(has_number("Chương I"));
}

fn item(text: &str) -> Value {
    json!({"type": "listItem", "content": [{"type": "paragraph", "content": [{"type": "text", "text": text}]}]})
}

fn starts(document: &Document) -> Vec<f64> {
    document.blocks().iter().filter(|node| node.kind == crate::Kind::OrderedList).map(|node| node.number("start").unwrap_or(1.0)).collect()
}

#[test]
fn a_divided_list_goes_on_counting() {
    let mut document = doc(json!([{"type": "orderedList", "attrs": {"start": 1}, "content": [item("a"), item("b"), item("c"), item("d")]}]));
    let before = document.bytes().unwrap();
    place(&mut document, &[0, 1, 0], 0);
    document.toggle_list(crate::ListKind::Numbered);
    assert_eq!(starts(&document), [1.0, 2.0]);
    let series: Vec<_> = document.blocks().iter().filter_map(|node| node.word("series")).collect();
    assert_eq!((series.len(), &series[0]), (2, &series[1]));
    place(&mut document, &[0, 0, 0], 1);
    document.enter();
    assert_eq!(starts(&document), [1.0, 3.0]);
    undone(&mut document, &before);
}

#[test]
fn a_list_with_its_own_labels_opens_and_round_trips() {
    let bytes = json!({"kind": "doc", "json": {"type": "doc", "content": [{"type": "orderedList", "attrs": {"start": 1, "listStyle": "label:upper-roman:Điều %N.", "levelIndent": "24,0", "series": "x:1"}, "content": [item("a")]}]}, "page": {"size": "A4"}}).to_string();
    let mut document = ready(bytes.as_bytes());
    let before = document.bytes().unwrap();
    document.type_text("b");
    document.undo();
    assert_eq!(document.bytes().unwrap(), before);
}
