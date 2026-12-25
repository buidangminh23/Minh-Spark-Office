use crate::tests::{doc, place, ready, undone};
use crate::view_tests::{dark, Screen, TEXT_X, TEXT_Y};
use crate::{Document, Hit, Position};
use office_paint::Rect;
use serde_json::{json, Value};

fn styled(text: &str, attrs: Value) -> Document {
    doc(json!([{"type": "paragraph", "content": [{"type": "text", "text": text, "marks": [{"type": "textStyle", "attrs": attrs}]}]}]))
}

fn line() -> Rect {
    Rect::new(TEXT_X - 4.0, TEXT_Y, 400.0, 28.0)
}

fn inked(document: &Document, wanted: impl Fn([u8; 3]) -> bool) -> usize {
    let mut screen = Screen::new(document);
    screen.paint(document);
    screen.count(line(), wanted)
}

fn end_of_line(document: &Document) -> f32 {
    let mut screen = Screen::new(document);
    let end = Position::new(vec![0], document.blocks()[0].inline().unwrap().len());
    screen.view.caret_area(&end, false, &mut screen.fonts).unwrap().0 as f32
}

#[test]
fn text_effects_are_drawn_and_kept() {
    let glow = |pixel: [u8; 3]| pixel[2] > 220 && pixel[0] < 235;
    let plain = styled("Xin chào", json!({"color": "#000000"}));
    let shone = styled("Xin chào", json!({"color": "#000000", "textShadow": "0 0 4px #60a5fa, 0 0 8px #93c5fd"}));
    assert!(inked(&shone, glow) > inked(&plain, glow) + 200);
    let red = |pixel: [u8; 3]| pixel[0] > 200 && pixel[1] < 90;
    for style in ["double", "dotted", "dashed", "wavy"] {
        let document = styled("Xin chào", json!({"color": "#000000", "underlineStyle": style, "underlineColor": "#ff0000"}));
        assert!(inked(&document, red) > 20, "{style}");
    }
    let mut document = shone;
    let before = document.bytes().unwrap();
    place(&mut document, &[0], 3);
    document.type_text("h");
    undone(&mut document, &before);
}

#[test]
fn spacing_and_capitals_change_the_width_and_the_caret_still_fits() {
    let width = |attrs: Value| end_of_line(&styled("nghiệm thu", attrs));
    let plain = width(json!({}));
    assert!((width(json!({"letterSpacing": "3px"})) - plain - 30.0).abs() < 1.5);
    assert!(width(json!({"textTransform": "capitalize"})) > plain);
    let small = width(json!({"fontVariant": "small-caps"}));
    assert!(small > plain * 0.8 && small < width(json!({"textTransform": "uppercase"})));
}

#[test]
fn a_heading_label_is_shown_before_the_text() {
    let document = doc(json!([{"type": "heading", "attrs": {"level": 1, "numberLabel": "1."}, "content": [{"type": "text", "text": "Mở đầu"}]}]));
    let mut screen = Screen::new(&document);
    screen.paint(&document);
    let caret = screen.caret(&document);
    assert!(caret.x > TEXT_X + 20.0, "{caret:?}");
    assert!(screen.count(Rect::new(TEXT_X, caret.y, caret.x - TEXT_X - 6.0, caret.height), |pixel| pixel != [255; 3]) > 20);
    let mut document = document;
    screen.view.press(&mut document, &mut screen.fonts, (TEXT_X + 2.0, caret.y + 10.0), 1, false);
    assert_eq!(document.selection().head.offset, 0);
    place(&mut document, &[0], "Mở".len());
    let caret = screen.caret(&document);
    let hit = screen.view.hit(&document, &mut screen.fonts, caret.x + 1.0, caret.y + 10.0);
    assert_eq!(hit, Hit::Text(Position::new(vec![0], "Mở".len())));
}

#[test]
fn a_drop_cap_pushes_the_first_lines_aside() {
    let text = "Hôm nay công trình bắt đầu thi công phần móng. ".repeat(12);
    let content = |attrs: Value| json!([{"type": "paragraph", "attrs": attrs, "content": [{"type": "text", "text": text}]}]);
    let document = doc(content(json!({"dropCap": true, "dropCapLines": 3})));
    let mut screen = Screen::new(&document);
    screen.paint(&document);
    let after_first = Position::new(vec![0], 1);
    let (x, _, _) = screen.view.caret_area(&after_first, false, &mut screen.fonts).unwrap();
    assert!(x as f32 > TEXT_X + 30.0, "{x}");
    let (low, upstream) = screen.view.position_at(f64::from(TEXT_X) + 1.0, f64::from(TEXT_Y) + 24.0 * 4.0 + 8.0, &mut screen.fonts).unwrap();
    let (x, _, _) = screen.view.caret_area(&low, upstream, &mut screen.fonts).unwrap();
    assert!((x as f32) < TEXT_X + 14.0, "{x}");
    let navy = |pixel: [u8; 3]| pixel == [0x2b, 0x57, 0x9a];
    assert!(screen.count(Rect::new(TEXT_X, TEXT_Y, 60.0, 80.0), navy) > 200);
    let mut document = document;
    let before = document.bytes().unwrap();
    place(&mut document, &[0], 0);
    document.type_text("A");
    undone(&mut document, &before);
}

fn table(attrs: Value, cells: &[(&str, Value)]) -> Document {
    let cells: Vec<Value> = cells.iter().map(|(text, attrs)| json!({"type": "tableCell", "attrs": attrs, "content": [{"type": "paragraph", "content": [{"type": "text", "text": text}]}]})).collect();
    ready(json!({"kind": "doc", "json": {"type": "doc", "content": [{"type": "table", "attrs": attrs, "content": [{"type": "tableRow", "content": cells}]}, {"type": "paragraph"}]}, "page": {"size": "A4", "margins": {"top": 96, "right": 96, "bottom": 96, "left": 96}}}).to_string().as_bytes())
}

fn cell_widths(document: &Document) -> Vec<f32> {
    let screen = Screen::new(document);
    let laid = screen.view.slots[0].laid.as_ref().unwrap();
    laid.units[0].row().unwrap().cells.iter().map(|cell| cell.width).collect()
}

#[test]
fn a_table_that_fits_its_contents_gives_columns_what_they_need() {
    let long = "Khối lượng nghiệm thu giai đoạn hoàn thiện ".repeat(6);
    let narrow = cell_widths(&table(json!({"autofit": "contents"}), &[("STT", json!({})), ("Hạng mục", json!({}))]));
    assert!(narrow[0] < 60.0 && narrow[1] < 110.0 && narrow[1] > narrow[0], "{narrow:?}");
    let wide = cell_widths(&table(json!({"autofit": "contents"}), &[("STT", json!({})), (&long, json!({}))]));
    assert!(wide[0] < 60.0 && (wide.iter().sum::<f32>() - 601.7).abs() < 2.0, "{wide:?}");
}

#[test]
fn vertical_cells_are_drawn_turned_and_the_caret_follows() {
    for (direction, down) in [("vertical-rl", true), ("vertical-lr", false)] {
        let mut document = table(json!({}), &[("Khối lượng", json!({"textDirection": direction})), ("a", json!({}))]);
        let before = document.bytes().unwrap();
        let mut screen = Screen::new(&document);
        screen.paint(&document);
        let spot = |offset: usize| Position::new(vec![0, 0, 0, 0], offset);
        let (_, start, _) = screen.view.caret_area(&spot(0), false, &mut screen.fonts).unwrap();
        let (_, end, _) = screen.view.caret_area(&spot("Khối lượng".len()), false, &mut screen.fonts).unwrap();
        assert_eq!(end > start + 50.0, down, "{start} {end}");
        assert!((end - start).abs() > 50.0);
        place(&mut document, &[0, 0, 0, 0], "Khối".len());
        let caret = screen.caret(&document);
        assert!(caret.width > caret.height * 4.0, "{caret:?}");
        assert_eq!(screen.view.hit(&document, &mut screen.fonts, caret.x + 8.0, caret.y + 0.5), Hit::Text(spot("Khối".len())));
        assert!(screen.count(Rect::new(TEXT_X, TEXT_Y, 300.0, 90.0), dark) > 60);
        document.type_text(" 1");
        undone(&mut document, &before);
    }
}
