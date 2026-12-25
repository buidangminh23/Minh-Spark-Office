#![allow(dead_code)]

use office_deck::{read, write};
use serde_json::{json, Value};
use std::io::{Cursor, Read};
use zip::ZipArchive;

pub fn save(presentation: Value) -> Vec<u8> {
    write(json!({"kind": "slide", "presentation": presentation}).to_string().as_bytes(), "Thử", None).expect("write")
}

pub fn open(bytes: &[u8]) -> Value {
    let deck = read(bytes, "thu.pptx").expect("read");
    serde_json::from_slice::<Value>(&deck.content).expect("json")["presentation"].clone()
}

pub fn bytes(package: &[u8], path: &str) -> Vec<u8> {
    let mut data = Vec::new();
    ZipArchive::new(Cursor::new(package)).expect("zip").by_name(path).expect("part").read_to_end(&mut data).expect("data");
    data
}

pub fn part(package: &[u8], path: &str) -> String {
    String::from_utf8(bytes(package, path)).expect("text")
}

pub fn one(element: Value) -> Value {
    let deck = open(&save(json!({"slides": [{"id": "s1", "elements": [element]}]})));
    assert_eq!(deck["slides"][0]["elements"].as_array().map(Vec::len), Some(1), "{deck}");
    deck["slides"][0]["elements"][0].clone()
}
