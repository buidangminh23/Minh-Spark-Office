use crate::page_tests::{lines, sheet};
use crate::tests::{place, shape, undone};
use crate::view_tests::{dark, Screen, TEXT_X, TEXT_Y};
use crate::*;
use office_paint::Rect;
use serde_json::{json, Value};

const TEXT_WIDTH: f32 = 602.0;

fn para(words: &str) -> Value {
    json!({"type": "paragraph", "content": [{"type": "text", "text": words}]})
}

fn long() -> String {
    "Đoạn văn dài để chữ phải xuống dòng nhiều lần. ".repeat(14)
}

fn boxed(attrs: Value, words: &str) -> Value {
    json!({"type": "textBox", "attrs": attrs, "content": [para(words)]})
}

#[test]
fn a_box_is_drawn_filled_edited_and_kept() {
    let document = sheet(json!([para("trước"), boxed(json!({"align": "center", "fill": "#ff0000", "stroke": "#0000ff", "boxWidth": "50", "kept": 1}), "trong"), para("sau")]), json!({}));
    let bytes = document.bytes().unwrap();
    let mut document = document;
    let mut screen = Screen::new(&document);
    screen.paint(&document);
    let row = Rect::new(TEXT_X, TEXT_Y, TEXT_WIDTH, 120.0);
    let red = screen.count(row, |pixel| pixel == [255, 0, 0]);
    assert!((9000..16000).contains(&red), "{red}");
    assert_eq!(screen.count(Rect::new(TEXT_X, TEXT_Y, 148.0, 120.0), |pixel| pixel == [255, 0, 0]), 0);
    let hit = screen.view.hit(&document, &mut screen.fonts, TEXT_X + 300.0, TEXT_Y + 60.0);
    assert!(matches!(hit, Hit::Text(position) if position.path == [1, 0]));
    place(&mut document, &[1, 0], 5);
    document.type_text("!");
    document.enter();
    document.type_text("dòng hai");
    assert_eq!(shape(&document), "paragraph:trước textBox[paragraph:trong! paragraph:dòng hai] paragraph:sau");
    assert!(String::from_utf8(document.bytes().unwrap()).unwrap().contains(r#""kept":1"#));
    undone(&mut document, &bytes);
}

#[test]
fn a_box_keeps_its_text_apart_and_goes_when_empty() {
    let mut document = sheet(json!([para("trước"), {"type": "textBox", "content": [{"type": "paragraph"}]}, para("sau")]), json!({}));
    place(&mut document, &[2], 0);
    document.backspace(Unit::Letter);
    assert_eq!(shape(&document), "paragraph:trước textBox[paragraph:] paragraph:sau");
    place(&mut document, &[1, 0], 0);
    document.backspace(Unit::Letter);
    assert_eq!(shape(&document), "paragraph:trước paragraph:sau");
    let shaped = json!({"kind": "doc", "json": {"type": "doc", "content": [boxed(json!({"wordShape": "{}"}), "a")]}});
    assert!(matches!(Document::open(shaped.to_string().as_bytes()).unwrap(), Opened::NeedsFullEditor(missing) if missing == [Missing::Shape]));
}

#[test]
fn text_flows_beside_a_side_box_and_under_it() {
    let words = long();
    for (align, clear, narrow) in [("left", 0.0, 230.0), ("right", 400.0, 0.0)] {
        let document = sheet(json!([boxed(json!({"align": align, "boxWidth": "35", "fill": "#ff0000"}), "Thanh bên có vài chữ để cao hơn một dòng"), para(&words), para(&words)]), json!({}));
        let mut screen = Screen::new(&document);
        screen.paint(&document);
        assert!(screen.count(Rect::new(TEXT_X + clear, TEXT_Y + 4.0, 200.0, 40.0), |pixel| pixel == [255, 0, 0]) > 4000, "{align}");
        assert!(screen.count(Rect::new(TEXT_X + narrow, TEXT_Y, 340.0, 20.0), dark) > 100, "{align}");
        let full = screen.view.slots[1].laid.as_ref().unwrap().units[0].text().unwrap().lines.len();
        assert_eq!(screen.view.slots[1].enters.len(), 1);
        assert!(screen.view.slots[2].enters.is_empty() && full > screen.view.slots[2].laid.as_ref().unwrap().units[0].text().unwrap().lines.len());
        let caret = screen.view.hit(&document, &mut screen.fonts, TEXT_X + clear + 60.0, TEXT_Y + 30.0);
        assert!(matches!(caret, Hit::Text(position) if position.path == [0, 0]), "{align}");
    }
}

#[test]
fn a_side_box_that_does_not_fit_moves_to_the_next_page() {
    let mut content = lines(24);
    content.push(boxed(json!({"align": "left", "boxWidth": "20"}), &long()));
    content.push(para("cạnh"));
    let document = sheet(json!(content), json!({}));
    let screen = Screen::new(&document);
    let page = |slot: usize| screen.view.places.iter().find(|place| place.slot == slot).unwrap().page;
    assert_eq!((page(23), page(24), page(25)), (0, 1, 1));
}

#[test]
fn a_column_section_balances_one_long_paragraph() {
    let words = long();
    let document = sheet(json!([para("trên"), {"type": "columnSection", "attrs": {"count": 2}, "content": [para(&words), para("cuối")]}, para("dưới")]), json!({}));
    let bytes = document.bytes().unwrap();
    let mut document = document;
    let mut screen = Screen::new(&document);
    screen.paint(&document);
    let row = screen.view.slots[1].laid.as_ref().unwrap().units[0].row().unwrap();
    assert_eq!(row.cells.len(), 2);
    let (first, second) = (row.cells[0].units[0].1.lines(), row.cells[1].units[0].1.lines());
    assert_eq!((first.start, first.end), (0, second.start));
    assert!(row.cells[1].units.iter().any(|entry| entry.1.path == [1]));
    let tall = row.cells[0].height;
    assert!(screen.count(Rect::new(TEXT_X + 300.0, TEXT_Y + 40.0, 2.0, tall - 20.0), |pixel| pixel == [0xe1, 0xe5, 0xee]) > 60);
    place(&mut document, &[1, 0], words.len() - 3);
    assert!(screen.caret(&document).x > TEXT_X + 310.0);
    let hit = screen.view.hit(&document, &mut screen.fonts, TEXT_X + 330.0, TEXT_Y + 45.0);
    assert!(matches!(hit, Hit::Text(position) if position.path == [1, 0] && position.offset > 100));
    document.split_into_columns(3);
    assert_eq!(document.holder_attr(Kind::Columns, "count"), Some(json!(3)));
    undone(&mut document, &bytes);
}

#[test]
fn chosen_paragraphs_go_into_columns_and_back() {
    let mut document = sheet(json!([para("a"), para("b"), para("c")]), json!({}));
    let bytes = document.bytes().unwrap();
    crate::tests::select(&mut document, (&[0], 0), (&[1], 1));
    document.split_into_columns(2);
    assert_eq!(shape(&document), "columnSection[paragraph:a paragraph:b] paragraph:c");
    document.split_into_columns(1);
    assert_eq!(shape(&document), "paragraph:a paragraph:b paragraph:c");
    undone(&mut document, &bytes);
}

#[test]
fn a_column_section_longer_than_a_page_goes_on() {
    let document = sheet(json!([{"type": "columnSection", "attrs": {"count": 3}, "content": lines(200)}]), json!({}));
    let mut screen = Screen::new(&document);
    screen.paint(&document);
    assert_eq!((screen.view.places.len(), screen.view.page_count()), (3, 3));
}

#[test]
fn a_hidden_box_takes_no_room_and_is_kept() {
    let mut document = sheet(json!([para("trước"), boxed(json!({"hidden": true, "fill": "#ff0000"}), "ẩn"), para("sau")]), json!({}));
    let bytes = document.bytes().unwrap();
    let mut screen = Screen::new(&document);
    screen.paint(&document);
    assert_eq!(screen.count(Rect::new(TEXT_X, TEXT_Y, TEXT_WIDTH, 300.0), |pixel| pixel == [255, 0, 0]), 0);
    for step in [Motion::Down, Motion::Right, Motion::Up, Motion::Left] {
        place(&mut document, &[0], 0);
        screen.view.move_caret(&mut document, &mut screen.fonts, step, false);
        screen.paint(&document);
    }
    place(&mut document, &[1, 0], 0);
    document.type_text("x");
    screen.paint(&document);
    assert!(String::from_utf8(document.bytes().unwrap()).unwrap().contains(r#""hidden":true"#));
    undone(&mut document, &bytes);
}
