#![allow(dead_code)]

use office_deck::{read, write};
use serde_json::{json, Value};
use std::io::{Cursor, Read, Write};
use zip::write::SimpleFileOptions;
use zip::{ZipArchive, ZipWriter};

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

pub fn names(package: &[u8]) -> Vec<String> {
    let mut archive = ZipArchive::new(Cursor::new(package)).expect("zip");
    (0..archive.len()).map(|index| archive.by_index(index).expect("part").name().expect("name").to_string()).collect()
}

pub type Change<'a> = (&'a str, &'a dyn Fn(&str) -> String);

pub fn altered(package: &[u8], changes: &[Change]) -> Vec<u8> {
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    let own = names(package);
    let added = changes.iter().map(|(path, _)| (*path).to_owned()).filter(|path| !own.contains(path));
    for name in own.iter().cloned().chain(added) {
        let data = if own.contains(&name) { bytes(package, &name) } else { Vec::new() };
        let change = changes.iter().find(|(path, _)| *path == name);
        writer.start_file(name.as_str(), SimpleFileOptions::default()).expect("part");
        writer.write_all(&change.map_or(data.clone(), |(_, change)| change(std::str::from_utf8(&data).expect("text")).into_bytes())).expect("data");
    }
    writer.finish().expect("zip").into_inner()
}

fn target_of(rels: &str, target: &str) -> String {
    let part = rels.replace("_rels/", "");
    let mut folders: Vec<&str> = part.split('/').collect();
    folders.pop();
    if let Some(absolute) = target.strip_prefix('/') {
        return absolute.to_owned();
    }
    for piece in target.split('/') {
        if piece == ".." {
            folders.pop();
        } else {
            folders.push(piece);
        }
    }
    folders.join("/")
}

pub fn assert_whole(package: &[u8]) {
    let (names, types) = (names(package), part(package, "[Content_Types].xml"));
    for name in names.iter().filter(|name| *name != "[Content_Types].xml") {
        let (_, extension) = name.rsplit_once('.').expect("extension");
        let known = types.contains(&format!("PartName=\"/{name}\"")) || (extension != "xml" && types.contains(&format!("Extension=\"{extension}\"")));
        assert!(known, "{name} has no type");
    }
    for name in names.iter().filter(|name| name.ends_with(".rels")) {
        let text = part(package, name);
        for link in text.split("<Relationship ").skip(1).filter(|link| !link.contains("TargetMode=\"External\"")) {
            let target = link.split_once("Target=\"").and_then(|(_, rest)| rest.split_once('"')).expect("target").0;
            assert!(names.contains(&target_of(name, target)), "{name} points to {target}");
        }
        let ids: Vec<&str> = text.split(" Id=\"").skip(1).filter_map(|rest| rest.split_once('"')).map(|(id, _)| id).collect();
        assert_eq!(ids.len(), ids.iter().collect::<std::collections::BTreeSet<_>>().len(), "{name}");
    }
}
