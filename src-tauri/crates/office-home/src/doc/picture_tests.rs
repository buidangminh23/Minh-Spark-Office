use super::tests::{stored, submit, write, writing};
use crate::{Act, Popup};
use office_doc::{Kind, Picture};
use serde_json::{json, Value};
use slint::Model;
use std::sync::Arc;

fn picture(bench: &crate::sheet::tests::Bench, id: &str) -> Arc<Picture> {
    bench.act(Act::Save, "");
    let document = stored(bench, id);
    document.blocks().iter().find_map(|node| node.inline()?.images().next().map(|(_, picture)| picture.clone())).unwrap()
}

#[test]
fn a_shape_is_put_in_and_dressed_from_the_ribbon() {
    let (bench, id) = writing();
    let tabs = bench.app.editor().get_ribbons().row_count();
    bench.app.fill_popup(Popup::Shapes);
    assert!(bench.app.editor().get_rows().row_count() > 160);
    bench.act(Act::DocPicture, "shape=star");
    submit(&bench, &["Sao | vàng", "#ffff00", "#ff0000"]);
    assert_eq!(bench.app.editor().get_ribbons().row_count(), tabs + 1);
    for step in ["wrap=square", "frame=polaroid", "turn=-90", "flip=flipH", "width=50%"] {
        bench.act(Act::DocPicture, step);
    }
    let shape = picture(&bench, &id);
    let word = |key: &str| shape.attrs.text(key).unwrap_or_default();
    assert_eq!((word("wrap"), word("align"), word("frame"), word("width")), ("square".into(), "left".into(), "polaroid".into(), "50%".into()));
    assert_eq!((shape.attrs.number("rotate"), shape.attrs.flag("flipH")), (Some(270.0), true));
    assert!(word("meta").contains(r#""id":"star""#) && word("src").starts_with("data:image/svg+xml"));
    bench.act(Act::DocPicture, "delete");
    assert_eq!(bench.app.editor().get_ribbons().row_count(), tabs);
}

#[test]
fn word_art_is_written_and_changed() {
    let (bench, id) = writing();
    bench.act(Act::DocPicture, "art=fire");
    submit(&bench, &["Chào mừng", "Arial", "60"]);
    let first = picture(&bench, &id);
    assert!(first.attrs.text("meta").unwrap().contains("Chào mừng"));
    assert!(bench.app.edit_doc_drawing());
    submit(&bench, &["Tạm biệt"]);
    let next = picture(&bench, &id);
    assert!(next.attrs.text("meta").unwrap().contains("Tạm biệt") && next.attrs.text("src") != first.attrs.text("src"));
}

#[test]
fn text_boxes_and_columns_come_from_the_ribbon() {
    let (bench, id) = writing();
    write(&bench, "Đầu");
    bench.act(Act::DocBox, "columns-2");
    bench.act(Act::DocBox, "columns-1");
    bench.act(Act::DocBox, "note");
    assert!(bench.app.in_text_box());
    bench.act(Act::DocBox, "format");
    submit(&bench, &["", "40", "#ffffff", "#000000"]);
    bench.act(Act::Save, "");
    let document = stored(&bench, &id);
    let holder = document.blocks().iter().find(|node| node.kind == Kind::TextBox).unwrap();
    assert_eq!(holder.attrs.as_ref().unwrap().text("boxWidth").as_deref(), Some("40"));
    bench.act(Act::DocBox, "remove");
    assert!(!bench.app.in_text_box());
}

#[test]
fn a_word_shape_is_moved_from_its_menu() {
    let (bench, id) = writing();
    let part = |name: &str, attrs: Value, children: Vec<Value>| json!({"name": name, "attrs": attrs, "children": children, "text": ""});
    let tree = part("wsp", json!({"member": "1"}), vec![part("wps:spPr", json!({}), vec![part("a:prstGeom", json!({"prst": "ellipse"}), vec![])])]);
    let shape = json!({"width": 120, "height": 60, "tree": tree, "place": {"wrap": "front", "offsetX": 3, "offsetY": 4}, "name": "Hình", "alt": ""});
    bench.app.put_content(&json!([{"type": "textBox", "attrs": {"wordShape": shape.to_string()}, "content": [{"type": "paragraph", "content": [{"type": "text", "text": "a"}]}]}]));
    assert!(bench.app.in_text_box());
    bench.act(Act::DocBox, "format");
    submit(&bench, &["50", "-20"]);
    bench.act(Act::Save, "");
    let document = stored(&bench, &id);
    let holder = document.blocks().iter().find(|node| node.kind == Kind::TextBox).unwrap();
    let kept = holder.attrs.as_ref().unwrap().text("wordShape").unwrap();
    assert!(kept.contains(r#""offsetX":50"#) && kept.contains(r#""offsetY":-20"#) && kept.contains("ellipse"), "{kept}");
    bench.act(Act::DocBox, "remove");
    assert!(!bench.app.in_text_box());
}
