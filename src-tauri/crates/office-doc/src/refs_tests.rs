use crate::page_tests::sheet;
use crate::tests::place;
use crate::*;
use serde_json::{json, Value};

fn para(words: &str) -> Value {
    json!({"type": "paragraph", "content": [{"type": "text", "text": words}]})
}

fn reopened(document: &Document) -> Document {
    match Document::open(&document.bytes().unwrap()).unwrap() {
        Opened::Ready(document) => *document,
        Opened::NeedsFullEditor(missing) => panic!("{missing:?}"),
    }
}

fn words(document: &Document, slot: usize) -> String {
    document.blocks()[slot].inline().unwrap().words()
}

#[test]
fn notes_are_added_changed_and_moved_to_the_end() {
    let mut document = sheet(json!([para("Một hai")]), json!({}));
    place(&mut document, &[0], 4);
    document.insert_note("Đầu", false);
    document.insert_note("Sau", false);
    let notes = document.atoms(AtomKind::Note);
    assert_eq!(notes.iter().map(|(_, note)| note.word("text")).collect::<Vec<_>>(), ["Đầu", "Sau"]);
    document.change_atom(&notes[0].0, &json!({"text": "Đã sửa"}));
    document.convert_notes(Some("end"));
    let document = &mut reopened(&document);
    assert!(document.has(Kind::EndNotes));
    assert!(document.atoms(AtomKind::Note).iter().all(|(_, note)| note.is_end_note()));
    assert_eq!(document.atoms(AtomKind::Note)[0].1.word("text"), "Đã sửa");
    document.convert_notes(None);
    assert!(!document.atoms(AtomKind::Note)[0].1.is_end_note());
    document.undo();
    assert!(document.atoms(AtomKind::Note)[0].1.is_end_note());
}

#[test]
fn captions_number_themselves_by_kind_and_undo_in_one_step() {
    let mut document = sheet(json!([para("Ảnh"), para("Bảng"), para("Cuối")]), json!({}));
    let before = document.bytes().unwrap();
    let caption = |kind: &str, below| Caption { kind: kind.into(), format: "upper-roman".into(), text: "mô tả".into(), below, named: true };
    place(&mut document, &[2], 0);
    document.insert_caption(&caption("Hình", true));
    place(&mut document, &[0], 0);
    document.insert_caption(&caption("Hình", true));
    document.insert_caption(&caption("Bảng", true));
    assert_eq!([words(&document, 1), words(&document, 2), words(&document, 5)], ["Hình I: mô tả", "Bảng I: mô tả", "Hình II: mô tả"]);
    let document = &mut reopened(&document);
    assert_eq!(document.blocks()[5].word("captionKind").as_deref(), Some("Hình"));
    let mut again = sheet(json!([para("Ảnh"), para("Bảng"), para("Cuối")]), json!({}));
    again.insert_caption(&caption("Hình", false));
    again.undo();
    assert_eq!(again.bytes().unwrap(), before);
}

#[test]
fn a_reference_marks_its_target_and_every_word_can_be_indexed() {
    let heading = json!({"type": "heading", "attrs": {"level": 1}, "content": [{"type": "text", "text": "Bê tông"}]});
    let mut document = sheet(json!([heading, para("Đổ bê tông rồi bảo dưỡng bê tông")]), json!({}));
    let marks = document.landmarks();
    assert_eq!((marks.len(), marks[0].label.as_str(), marks[0].bookmark.is_none()), (1, "Bê tông", true));
    let end = document.end_of(&[1]);
    document.place(end.path, end.offset);
    document.refer_to(&marks[0].at, "ref1", (false, "text"));
    assert_eq!(document.landmarks()[0].bookmark.as_deref(), Some("ref1"));
    assert_eq!(document.atoms(AtomKind::CrossRef)[0].1.word("target"), "ref1");
    assert_eq!(document.mark_all("bê tông", AtomKind::IndexEntry, &json!({"term": "bê tông"})), 3);
    let mut document = reopened(&document);
    assert_eq!(document.atoms(AtomKind::IndexEntry).len(), 3);
    document.insert_leaf(Kind::Index, &json!({"columns": 2}));
    assert!(document.has(Kind::Index));
    document.remove_all(Kind::Index);
    assert!(!document.has(Kind::Index));
}
