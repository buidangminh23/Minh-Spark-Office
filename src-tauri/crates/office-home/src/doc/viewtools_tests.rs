use crate::desk::Paper;
use crate::sheet::tests::bench;
use crate::{Act, RulerEdge};
use office_core::FileKind;
use serde_json::json;
use slint::Model;

const HTML: &str = "<h1>Một</h1><p>chữ</p><h2>Một a</h2><h1>Hai</h1><p>chữ</p>";

#[test]
fn view_tools_cover_and_reading_work_on_a_document() {
    let bench = bench();
    let app = &bench.app;
    let content = serde_json::to_vec(&json!({ "kind": "doc", "json": HTML })).unwrap();
    app.add_document("Kế hoạch.docx".into(), Paper::open(FileKind::Doc, &content).unwrap().unwrap());
    app.act(Act::DocPanel, "outline");
    let labels = || app.docs().get_outline().iter().map(|row| row.label.to_string()).collect::<Vec<_>>();
    assert_eq!(labels(), ["Một", "Một a", "Hai"]);
    app.change_section(0, |document, block| document.move_section(block, false));
    assert_eq!(labels(), ["Hai", "Một", "Một a"]);
    app.act(Act::DocCover, "admin");
    let words = || String::from_utf8(app.with_tab(|tab| tab.paper.bytes()).unwrap().unwrap()).unwrap();
    assert!(words().contains("KẾ HOẠCH") && words().contains("CỘNG HOÀ"));
    app.act(Act::DocCover, "remove");
    assert!(!words().contains("KẾ HOẠCH"));
    app.act(Act::DocRuler, "");
    assert_eq!(app.docs().get_across().near, 96.0 * app.with_writing(|writing| writing.view.zoom()).unwrap());
    app.pull_ruler(RulerEdge::Left, 0.0);
    let left = || app.with_writing(|writing| writing.document.page().json("margins")).unwrap().unwrap()["left"].as_f64();
    assert_eq!(left(), Some(0.0));
    let before = words();
    app.act(Act::DocReading, "");
    app.type_in_doc("không ghi");
    assert_eq!(words(), before);
    assert!(app.doc_key("\u{1b}", false, false, false) && !app.docs().get_reading());
}
