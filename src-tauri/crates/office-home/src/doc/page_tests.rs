use super::tests::{stored, submit, write, writing};
use crate::{Act, Ask, PointerStep, Popup};
use serde_json::json;
use slint::Model;

#[test]
fn page_menus_set_undo_and_save_what_they_say() {
    let (bench, id) = writing();
    write(&bench, "Nội dung");
    bench.act(Act::PageSetting, "columns=2");
    bench.act(Act::PageSetting, "lineNumbers=true;lineNumberMode=page");
    bench.act(Act::PageSetting, "differentFirstPage=!");
    bench.act(Act::Watermark, "MẬT");
    bench.act(Act::PageColor, "#fefce8");
    bench.act(Act::PageSetting, "verticalAlign=center");
    bench.act(Act::Undo, "");
    bench.act(Act::Save, "");
    let page = stored(&bench, &id).page().clone();
    let read = ["columns", "lineNumbers", "lineNumberMode", "differentFirstPage", "watermark", "pageColor"].map(|key| page.json(key).unwrap());
    assert_eq!(read, [json!(2), json!(true), json!("page"), json!(true), json!("MẬT"), json!("#fefce8")]);
    assert!(!page.has("verticalAlign"));
    bench.app.fill_popup(Popup::PageColumns);
    let on: Vec<String> = bench.app.editor().get_rows().iter().filter(|row| row.on).map(|row| row.label.to_string()).collect();
    assert_eq!(on, ["Hai cột"]);
}

#[test]
fn headers_open_from_the_menu_and_from_the_margin() {
    let (bench, id) = writing();
    bench.act(Act::PageForm, "header");
    submit(&bench, &["Trái", "", "Phải", "{page}/{pages}"]);
    bench.app.docs().invoke_pointer(PointerStep::Double, 400.0, 40.0, false, false);
    let editor = bench.app.editor();
    assert_eq!(editor.get_ask(), Ask::Form);
    assert_eq!(editor.get_fields().row_data(0).unwrap().value, "Trái");
    editor.invoke_cancel_ask();
    bench.act(Act::PageForm, "number");
    submit(&bench, &["", "", "0"]);
    assert_eq!(editor.get_ask(), Ask::Form);
    submit(&bench, &["", "", "5"]);
    bench.act(Act::Save, "");
    let page = stored(&bench, &id).page().clone();
    assert_eq!((page.text("header"), page.text("footer")), (Some("Trái\t\tPhải".into()), Some("{page}/{pages}".into())));
    assert_eq!((page.json("pageNumberStart"), page.text("pageNumberPosition")), (Some(json!(5)), Some("bottom-right".into())));
}

#[test]
fn forms_refuse_what_the_page_cannot_hold() {
    let (bench, _) = writing();
    for (form, wrong, right) in [("columns", ["9", "1", ""], ["3", "1,5", ""]), ("border", ["", "đỏ", "2"], ["", "#dc2626", "3"])] {
        bench.act(Act::PageForm, form);
        submit(&bench, &wrong);
        assert_eq!(bench.app.editor().get_ask(), Ask::Form, "{form}");
        submit(&bench, &right);
        assert_eq!(bench.app.editor().get_ask(), Ask::None, "{form}");
    }
    let page = bench.app.with_writing(|writing| writing.document.page().clone()).unwrap();
    assert_eq!((page.number("columns"), page.number("columnGap"), page.text("pageBorder")), (Some(3.0), Some(57.0), Some("single".into())));
}

#[test]
fn letters_and_paragraphs_take_their_effects() {
    let (bench, id) = writing();
    write(&bench, "Chữ");
    bench.act(Act::DocBreak, "next");
    bench.act(Act::SelectAll, "");
    bench.act(Act::TextEffect, "1px 1px 2px rgba(0,0,0,0.35)");
    bench.act(Act::UnderlineStyle, "wavy");
    bench.act(Act::ParagraphSetting, "dropCap=true;dropCapMode=dropped;dropCapLines=3");
    bench.act(Act::Save, "");
    let bytes = String::from_utf8(stored(&bench, &id).bytes().unwrap()).unwrap();
    for part in ["\"textShadow\":\"1px 1px 2px", "\"underlineStyle\":\"wavy\"", "\"dropCap\":true", "\"kind\":\"next\""] {
        assert!(bytes.contains(part), "{part} in {bytes}");
    }
}
