use super::tests::{stored, submit, write, writing};
use crate::{Act, Ask, Popup};
use office_doc::{AtomKind, Kind};
use slint::Model;

#[test]
fn references_come_from_forms_and_menus_and_are_saved() {
    let (bench, id) = writing();
    write(&bench, "Bê tông cốt thép");
    bench.act(Act::DocForm, "foot");
    submit(&bench, &[""]);
    assert_eq!(bench.app.editor().get_ask(), Ask::Form);
    submit(&bench, &["Theo hồ sơ mẫu"]);
    bench.act(Act::DocForm, "end");
    submit(&bench, &["Nguồn mẫu"]);
    bench.act(Act::DocForm, "bookmark");
    submit(&bench, &["moc thu nhat"]);
    bench.act(Act::DocForm, "source");
    submit(&bench, &["", "Nguyễn Văn A", "Sách mẫu", "2020", "", "", ""]);
    bench.act(Act::DocAdd, r#"bibliography|{"titleText":"TÀI LIỆU THAM KHẢO"}"#);
    bench.act(Act::DocAdd, r#"docField|{"kind":"page"}"#);
    bench.act(Act::DocForm, "signature");
    submit(&bench, &["Giám đốc", "Nguyễn Văn A", ""]);
    bench.act(Act::Save, "");
    let document = stored(&bench, &id);
    assert_eq!(document.atoms(AtomKind::Note).len(), 2);
    assert_eq!(document.atoms(AtomKind::Bookmark)[0].1.word("name"), "moc-thu-nhat");
    assert_eq!(document.page().json("sources").unwrap()[0]["authors"], "Nguyễn Văn A");
    assert_eq!(document.atoms(AtomKind::Citation).len(), 1);
    assert!(document.atoms(AtomKind::DocField)[0].1.word("fid").starts_with('f'));
    assert!(document.has(Kind::Sources) && document.has(Kind::EndNotes));
    assert!(document.blocks().iter().any(|node| node.inline().is_some_and(|inline| inline.text == "GIÁM ĐỐC")));
}

#[test]
fn equations_are_added_from_the_menu_and_changed_in_a_form() {
    let (bench, id) = writing();
    bench.app.fill_popup(Popup::Equations);
    assert!(bench.app.editor().get_rows().row_count() > 90);
    bench.act(Act::DocForm, "equation");
    submit(&bench, &[""]);
    assert_eq!(bench.app.editor().get_ask(), Ask::Form);
    submit(&bench, &[r"\frac{a}{b}"]);
    let (place, atom) = bench.app.with_writing(|writing| writing.document.atoms(AtomKind::Equation)[0].clone()).unwrap();
    assert!(atom.equation().display && !atom.equation().numbered);
    assert!(bench.app.edit_atom(&place));
    submit(&bench, &["x^2"]);
    bench.act(Act::Save, "");
    let kept = stored(&bench, &id).atoms(AtomKind::Equation);
    assert_eq!((kept.len(), kept[0].1.word("latex")), (1, "x^2".to_owned()));
}

#[test]
fn every_reference_menu_offers_lines() {
    let (bench, _) = writing();
    for popup in [Popup::Contents, Popup::Notes, Popup::Citations, Popup::Sources, Popup::Captions, Popup::IndexMarks, Popup::Dates, Popup::Symbols, Popup::Signatures, Popup::Chips] {
        bench.app.fill_popup(popup);
        assert!(bench.app.editor().get_rows().row_count() > 0, "{popup:?}");
    }
    bench.act(Act::DocRefs, "no-contents");
    bench.act(Act::DocAdd, r#"tableOfContents|{"levels":2}"#);
    assert!(bench.app.with_writing(|writing| writing.document.has(Kind::Contents)).unwrap());
    bench.act(Act::DocRefs, "no-contents");
    assert!(!bench.app.with_writing(|writing| writing.document.has(Kind::Contents)).unwrap());
}
