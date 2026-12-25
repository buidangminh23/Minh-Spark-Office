use crate::tests::{doc, paragraphs, place, ready, select, shape};
use crate::view_tests::{Screen, TEXT_X, TEXT_Y};
use crate::{ChangeKind, Document, Guard, MarkKind, Marks, Unit};
use office_paint::Rect;
use serde_json::{json, Value};

const ME: &str = "An";

fn tracked(lines: &[&str]) -> Document {
    let mut document = paragraphs(lines);
    document.set_tracking(Some(ME));
    document
}

fn seen(document: &Document) -> Vec<(ChangeKind, String)> {
    document.changes().into_iter().map(|change| (change.kind, change.text)).collect()
}

fn stored(document: &Document) -> Value {
    serde_json::from_slice(&document.bytes().unwrap()).unwrap()
}

fn all(document: &mut Document, accept: bool) {
    let changes = document.changes();
    document.resolve(&changes, accept);
}

fn both(document: &mut Document) -> (String, String) {
    all(document, true);
    let accepted = shape(document);
    document.undo();
    all(document, false);
    let rejected = shape(document);
    document.undo();
    (accepted, rejected)
}

#[test]
fn typing_and_deleting_are_recorded_then_accepted_or_rejected() {
    let mut document = tracked(&["Một hai ba"]);
    select(&mut document, (&[0], 6), (&[0], 9));
    document.type_text("bốn");
    assert_eq!(shape(&document), "paragraph:Một haibốn ba");
    assert_eq!(seen(&document), [(ChangeKind::Deleted, "hai".to_owned()), (ChangeKind::Inserted, "bốn".to_owned())]);
    assert_eq!(document.changes()[0].author, ME);
    let marks = &stored(&document)["json"]["content"][0]["content"][1]["marks"][0];
    assert_eq!((&marks["type"], &marks["attrs"]["author"]), (&json!("deletion"), &json!(ME)));
    assert!(marks["attrs"]["date"].as_i64().is_some_and(|date| date > 0));
    let again = ready(&document.bytes().unwrap());
    assert_eq!(seen(&again), seen(&document));
    assert_eq!(both(&mut document), ("paragraph:Một bốn ba".to_owned(), "paragraph:Một hai ba".to_owned()));
}

#[test]
fn own_new_text_really_goes_when_deleted() {
    let mut document = tracked(&["ab"]);
    place(&mut document, &[0], 1);
    document.type_text("xy");
    document.backspace(Unit::Letter);
    assert_eq!(shape(&document), "paragraph:axb");
    document.backspace(Unit::Letter);
    document.backspace(Unit::Letter);
    assert_eq!(shape(&document), "paragraph:ab");
    assert_eq!(document.selection().head.offset, 0);
    document.delete_forward(Unit::Letter);
    assert_eq!(document.selection().head.offset, 1);
    assert_eq!(seen(&document), [(ChangeKind::Deleted, "a".to_owned())]);
}

#[test]
fn paragraph_ends_are_recorded_too() {
    let mut document = tracked(&["Một hai", "ba"]);
    place(&mut document, &[0], 6);
    document.enter();
    assert_eq!(shape(&document), "paragraph:Một  paragraph:hai paragraph:ba");
    assert_eq!(seen(&document), [(ChangeKind::Inserted, "¶".to_owned())]);
    assert_eq!(both(&mut document), ("paragraph:Một  paragraph:hai paragraph:ba".to_owned(), "paragraph:Một hai paragraph:ba".to_owned()));
    let mut joined = tracked(&["Một", "hai"]);
    place(&mut joined, &[1], 0);
    joined.backspace(Unit::Letter);
    assert_eq!(shape(&joined), "paragraph:Một paragraph:hai");
    assert_eq!(joined.selection().head.path, [0]);
    assert_eq!(both(&mut joined), ("paragraph:Mộthai".to_owned(), "paragraph:Một paragraph:hai".to_owned()));
}

#[test]
fn a_deletion_over_paragraphs_joins_them_when_accepted() {
    let mut document = tracked(&["Một", "hai", "ba"]);
    select(&mut document, (&[0], 1), (&[2], 1));
    document.backspace(Unit::Letter);
    assert_eq!(document.selection().head.offset, 1);
    assert_eq!(shape(&document), "paragraph:Một paragraph:hai paragraph:ba");
    assert_eq!(both(&mut document), ("paragraph:Ma".to_owned(), "paragraph:Một paragraph:hai paragraph:ba".to_owned()));
    document.undo();
    assert!(document.changes().is_empty());
}

#[test]
fn new_formatting_can_be_taken_back() {
    let mut document = tracked(&["Một hai"]);
    select(&mut document, (&[0], 0), (&[0], 5));
    document.toggle(MarkKind::Bold);
    let changes = document.changes();
    assert_eq!((changes[0].kind, &changes[0].formats[..]), (ChangeKind::Formatted, &["Đậm"][..]));
    let bold = |document: &Document| document.blocks()[0].inline().unwrap().runs[0].marks.clone();
    document.resolve(&changes, true);
    assert_eq!(bold(&document), Marks::default().with(MarkKind::Bold, None));
    document.undo();
    document.resolve(&changes, false);
    assert!(bold(&document).is_empty());
}

#[test]
fn pasted_paragraphs_are_new_and_keep_the_last_end() {
    let mut document = tracked(&["đầu cuối"]);
    place(&mut document, &[0], "đầu ".len());
    document.paste_text("một\nhai");
    assert_eq!(shape(&document), "paragraph:đầu một paragraph:haicuối");
    assert_eq!(both(&mut document), ("paragraph:đầu một paragraph:haicuối".to_owned(), "paragraph:đầu cuối".to_owned()));
}

#[test]
fn a_web_deletion_with_scope_joins_its_neighbour() {
    let gone = |text: &str, scope: Value| json!({"type": "text", "text": text, "marks": [{"type": "deletion", "attrs": {"author": "Bình", "date": 5, "scope": scope}}]});
    let mut document = doc(json!([{"type": "paragraph", "content": [{"type": "text", "text": "a"}, gone("b", json!("a"))]}, {"type": "paragraph", "content": [{"type": "text", "text": "c"}]}, {"type": "paragraph", "content": [gone("d", json!("block:1"))]}]));
    all(&mut document, true);
    assert_eq!(shape(&document), "paragraph:ac");
}

#[test]
fn changes_are_drawn_in_their_colours() {
    let mut document = tracked(&["WWWW WWWW"]);
    let mut plain = Screen::new(&document);
    plain.paint(&document);
    let row = |screen: &Screen, of: fn([u8; 3]) -> bool| screen.count(Rect::new(TEXT_X, TEXT_Y, 200.0, 30.0), of);
    let green: fn([u8; 3]) -> bool = |[r, g, b]| g > r.saturating_add(40) && g > b.saturating_add(30);
    let red: fn([u8; 3]) -> bool = |[r, g, b]| r > g.saturating_add(60) && r > b.saturating_add(60);
    assert_eq!((row(&plain, green), row(&plain, red)), (0, 0));
    select(&mut document, (&[0], 0), (&[0], 4));
    document.type_text("MMMM");
    let mut screen = Screen::new(&document);
    screen.paint(&document);
    assert!(row(&screen, green) > 40 && row(&screen, red) > 40);
}

#[test]
fn comments_are_added_answered_solved_and_removed() {
    let mut document = paragraphs(&["Một hai ba"]);
    select(&mut document, (&[0], 0), (&[0], 5));
    let id = document.add_comment(ME, "Xem lại");
    let first = &document.comments()[0];
    assert_eq!((first.author.as_str(), first.text.as_str(), first.quote.as_str(), first.resolved), (ME, "Xem lại", "Một", false));
    document.reply_comment(&id, "Bình", "Đã xem");
    document.resolve_comment(&id, true);
    let again = ready(&document.bytes().unwrap());
    assert!(again.comments()[0].resolved && again.comments()[0].replies[0].text == "Đã xem");
    assert_eq!(again.comment_places()[0].1.head.offset, 5);
    document.remove_comments(std::slice::from_ref(&id));
    assert!(document.comments().is_empty() && document.comment_places().is_empty());
    document.undo();
    assert_eq!((document.comments().len(), document.comment_here()), (1, Some(id)));
}

#[test]
fn typing_does_not_stretch_a_comment() {
    let mut document = paragraphs(&["ab"]);
    select(&mut document, (&[0], 0), (&[0], 1));
    document.add_comment(ME, "x");
    place(&mut document, &[0], 1);
    document.type_text("c");
    assert_eq!(document.comment_places()[0].1.head.offset, 1);
}

#[test]
fn two_comments_may_cover_the_same_words() {
    let mut document = paragraphs(&["abc"]);
    document.select_all();
    let first = document.add_comment(ME, "một");
    let second = document.add_comment(ME, "hai");
    assert_ne!(first, second);
    assert_eq!(document.comment_places().len(), 2);
    document.remove_comments(&[first]);
    assert_eq!(document.comment_places()[0].0, second);
}

#[test]
fn a_protected_document_refuses_edits_until_the_password_is_given() {
    let mut document = paragraphs(&["abc"]);
    document.protect(Guard::Comments, "bí mật");
    assert_eq!(document.guard(), Guard::Comments);
    document.type_text("x");
    document.enter();
    assert_eq!(shape(&document), "paragraph:abc");
    assert!(!document.can_undo());
    document.select_all();
    document.add_comment(ME, "được");
    assert_eq!(document.comments().len(), 1);
    assert!(!document.unprotect("sai") && document.unprotect("bí mật"));
    document.type_text("x");
    assert_eq!(shape(&document), "paragraph:x");
}

#[test]
fn the_password_hash_is_the_one_the_web_makes() {
    let mut document = paragraphs(&["abc"]);
    document.lock_tracking("abc");
    assert_eq!(stored(&document)["page"]["trackLock"], "lock:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    assert!(document.is_tracking_forced() && !document.unlock_tracking("x") && document.unlock_tracking("abc"));
    assert!(!document.is_tracking_forced());
}

#[test]
fn a_locked_paragraph_cannot_be_changed() {
    let mut document = paragraphs(&["khoá", "mở"]);
    place(&mut document, &[0], 0);
    assert_eq!(document.lock_paragraphs(Some(ME), false), 1);
    document.type_text("x");
    document.select_all();
    document.delete_selection();
    place(&mut document, &[0], "khoá".len());
    document.enter();
    assert_eq!(shape(&document), "paragraph:khoá paragraph:mở");
    place(&mut document, &[1], 0);
    document.type_text("x");
    assert_eq!(shape(&document), "paragraph:khoá paragraph:xmở");
    assert_eq!((document.locked_paragraphs(), document.lock_paragraphs(None, true)), (1, 1));
}
