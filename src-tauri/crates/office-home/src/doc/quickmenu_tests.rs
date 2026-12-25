use super::quickitems::{CHIPS, INSERTS};
use super::tests::{key, words, write, writing};
use crate::sheet::tests::Bench;
use crate::text::{Language, Translator};
use crate::{Act, Popup};
use office_doc::Kind;
use slint::platform::Key;
use slint::Model;

fn type_letters(bench: &Bench, text: &str) {
    text.chars().for_each(|letter| write(bench, &letter.to_string()));
}

fn shown(bench: &Bench) -> Vec<String> {
    bench.app.docs().get_quick_rows().iter().map(|row| row.to_string()).collect()
}

fn has(bench: &Bench, kind: Kind) -> bool {
    bench.app.with_writing(|writing| writing.document.has(kind)).unwrap()
}

#[test]
fn a_slash_filters_and_inserts_in_one_step() {
    let (bench, _) = writing();
    type_letters(&bench, "/");
    assert_eq!(shown(&bench).len(), 20);
    type_letters(&bench, "bang");
    assert_eq!(shown(&bench), ["Bảng 3×3"]);
    assert!(key(&bench, Key::Return, false, false));
    assert!(has(&bench, Kind::Table) && shown(&bench).is_empty());
    bench.act(Act::Undo, "");
    assert!(!has(&bench, Kind::Table));
    assert_eq!(words(&bench), "/bang");
}

#[test]
fn arrows_move_and_escape_closes_until_the_next_sign() {
    let (bench, _) = writing();
    type_letters(&bench, "/tieu de");
    assert!(shown(&bench).is_empty());
    bench.act(Act::SelectAll, "");
    type_letters(&bench, "/tieu");
    assert!(key(&bench, Key::UpArrow, false, false));
    assert_eq!(bench.app.docs().get_quick_at() as usize, shown(&bench).len() - 1);
    assert!(key(&bench, Key::Escape, false, false));
    type_letters(&bench, "d");
    assert!(shown(&bench).is_empty());
    type_letters(&bench, " /h1");
    assert_eq!(shown(&bench), ["Tiêu đề 1"]);
    bench.app.docs().invoke_quick_pick(0);
    assert_eq!(bench.app.with_writing(|writing| writing.document.style_here()).unwrap(), "h1");
}

#[test]
fn ready_blocks_and_popups_come_from_the_slash_menu() {
    let (bench, _) = writing();
    for (query, wanted) in [("callout", "Lưu ý:"), ("nghi", "CỘNG HÒA XÃ HỘI"), ("redact", "████████")] {
        bench.act(Act::SelectAll, "");
        type_letters(&bench, &format!("/{query}"));
        assert!(key(&bench, Key::Return, false, false));
        assert!(words(&bench).contains(wanted), "{query}: {}", words(&bench));
    }
    bench.act(Act::SelectAll, "");
    type_letters(&bench, "/chart");
    key(&bench, Key::Return, false, false);
    assert_eq!((bench.app.editor().get_popup(), words(&bench).trim()), (Popup::Charts, ""));
}

#[test]
fn a_mention_inserts_a_chip_only_when_chosen() {
    let (bench, _) = writing();
    type_letters(&bench, "@");
    assert_eq!(shown(&bench).len(), 7);
    key(&bench, Key::Return, false, false);
    assert!(words(&bench).starts_with('@'));
    type_letters(&bench, "@duyet");
    key(&bench, Key::DownArrow, false, false);
    key(&bench, Key::Return, false, false);
    let stored = String::from_utf8(bench.app.with_tab(|tab| tab.paper.bytes()).unwrap().unwrap()).unwrap();
    assert!(stored.contains(r#""value":"Đã duyệt""#), "{stored}");
}

#[test]
fn every_quick_item_has_an_english_name() {
    let english = Translator::new(Language::English);
    let missing: Vec<&str> = INSERTS.iter().chain(&CHIPS).map(|item| item.label).filter(|label| english.t(label) == *label).collect();
    assert_eq!(missing, Vec::<&str>::new());
}
