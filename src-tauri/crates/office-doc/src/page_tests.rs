use crate::tests::{place, ready, shape, undone};
use crate::view_tests::{dark, Screen, PAGE_X, PAGE_Y, TEXT_X, TEXT_Y};
use crate::*;
use office_paint::Rect;
use serde_json::{json, Value};

pub(crate) const DOT: &str = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==";

pub(crate) fn sheet(content: Value, mut own: Value) -> Document {
    let mut page = json!({"size": "A4", "margins": {"top": 96, "right": 96, "bottom": 96, "left": 96}});
    page.as_object_mut().unwrap().append(own.as_object_mut().unwrap());
    ready(json!({"kind": "doc", "json": {"type": "doc", "content": content}, "page": page}).to_string().as_bytes())
}

pub(crate) fn lines(count: usize) -> Vec<Value> {
    (0..count).map(|index| json!({"type": "paragraph", "content": [{"type": "text", "text": format!("dòng {index}")}]})).collect()
}

fn broken(kind: &str) -> Value {
    json!([{"type": "paragraph"}, {"type": "pageBreak", "attrs": {"kind": kind}}, {"type": "paragraph"}])
}

fn page_of(screen: &Screen, slot: usize) -> (usize, usize) {
    let place = screen.view.places.iter().find(|place| place.slot == slot).unwrap();
    (place.page, place.column)
}

#[test]
fn a_watermark_lies_under_the_text_on_every_page() {
    let middle = Rect::new(PAGE_X + 200.0, PAGE_Y + 380.0, 400.0, 290.0);
    let gray = |pixel: [u8; 3]| pixel != [255; 3] && pixel[0] > 200;
    let mut screen = Screen::new(&sheet(json!([{"type": "paragraph"}]), json!({"watermark": "BẢN NHÁP"})));
    let document = sheet(json!([{"type": "paragraph"}]), json!({"watermark": "BẢN NHÁP"}));
    screen.paint(&document);
    let slanted = screen.count(middle, gray);
    assert!(slanted > 1500, "{slanted}");
    let document = sheet(json!([{"type": "paragraph"}]), json!({"watermark": "MẬT", "watermarkOptions": {"kind": "text", "color": "#ff0000", "opacity": 0.5, "layout": "horizontal", "size": 100}}));
    let mut screen = Screen::new(&document);
    screen.paint(&document);
    assert!(screen.count(middle, |pixel| pixel[0] > 250 && (120..136).contains(&pixel[1])) > 2000);
    assert_eq!(screen.count(Rect::new(PAGE_X + 200.0, PAGE_Y + 380.0, 400.0, 60.0), gray), 0);
}

#[test]
fn a_picture_watermark_is_drawn_and_a_linked_one_is_not_opened() {
    let document = sheet(json!([{"type": "paragraph"}]), json!({"watermarkOptions": {"kind": "image", "image": DOT, "opacity": 1}}));
    let mut screen = Screen::new(&document);
    screen.paint(&document);
    assert!(screen.count(Rect::new(PAGE_X + 390.0, PAGE_Y + 555.0, 14.0, 14.0), |pixel| pixel != [255; 3]) > 0);
    let linked = json!({"kind": "doc", "json": {"type": "doc", "content": [{"type": "paragraph"}]}, "page": {"watermarkOptions": {"kind": "image", "image": "https://example.com/a.png"}}});
    assert!(matches!(Document::open(linked.to_string().as_bytes()).unwrap(), Opened::NeedsFullEditor(missing) if missing == [Missing::Watermark]));
}

#[test]
fn page_patterns_are_ruled_like_paper() {
    for (name, color, least) in [("ruled-narrow", [0xbf, 0xd0, 0xe6], 8000), ("ruled-wide", [0xbf, 0xd0, 0xe6], 6000), ("grid-small", [0xd7, 0xe0, 0xec], 20000), ("grid-large", [0xd7, 0xe0, 0xec], 10000)] {
        let document = sheet(json!([{"type": "paragraph"}]), json!({"background": name}));
        let mut screen = Screen::new(&document);
        screen.paint(&document);
        assert!(screen.count(Rect::new(PAGE_X, PAGE_Y, 794.0, 400.0), |pixel| pixel == color) > least, "{name}");
    }
    let document = sheet(json!([{"type": "paragraph"}]), json!({"background": "dots"}));
    let mut screen = Screen::new(&document);
    screen.paint(&document);
    assert!(screen.count(Rect::new(PAGE_X, PAGE_Y, 794.0, 400.0), |pixel| pixel != [255; 3]) > 3000);
}

#[test]
fn text_is_lined_up_with_the_middle_and_the_bottom_of_the_page() {
    let top = |align: &str| {
        let document = sheet(json!(lines(3)), json!({"verticalAlign": align}));
        let screen = Screen::new(&document);
        (screen.view.places[0].y, screen.view.places[2].y + screen.view.places[2].height)
    };
    let (first, last) = top("top");
    let left = 1123.0 - 96.0 - last;
    assert_eq!(first, 96.0);
    assert!((top("center").0 - 96.0 - left / 2.0).abs() < 0.1);
    assert!((top("bottom").1 - (1123.0 - 96.0)).abs() < 0.1);
    assert_eq!(top("justify").0, 96.0);
    let document = sheet(json!(lines(60)), json!({"verticalAlign": "justify"}));
    let screen = Screen::new(&document);
    let end = screen.view.places.iter().rfind(|place| place.page == 0).unwrap();
    assert!((end.y + end.height - (1123.0 - 96.0)).abs() < 0.1, "{end:?}");
}

#[test]
fn section_breaks_turn_the_page_only_when_they_should() {
    let landing = |kind: &str, page: Value| {
        let document = sheet(broken(kind), page);
        let mut screen = Screen::new(&document);
        screen.paint(&document);
        (page_of(&screen, 2).0, screen.view.page_count())
    };
    assert_eq!(landing("next", json!({})), (1, 2));
    assert_eq!(landing("column", json!({})), (1, 2));
    assert_eq!(landing("continuous", json!({})), (0, 1));
    assert_eq!(landing("wrap", json!({})), (0, 1));
    assert_eq!(landing("even", json!({})), (1, 2));
    assert_eq!(landing("odd", json!({})), (2, 3));
    assert_eq!(landing("odd", json!({"pageNumberStart": 2})), (1, 2));
}

#[test]
fn a_section_break_is_put_in_and_taken_back() {
    let mut document = sheet(json!(lines(1)), json!({}));
    let before = document.bytes().unwrap();
    place(&mut document, &[0], "dòng 0".len());
    document.insert_break(BreakKind::Continuous);
    let bytes = document.bytes().unwrap();
    assert!(std::str::from_utf8(&bytes).unwrap().contains(r#"{"type":"pageBreak","attrs":{"kind":"continuous"}}"#));
    assert!(shape(&ready(&bytes)).starts_with("paragraph:dòng 0 pageBreak[]"));
    undone(&mut document, &before);
}

#[test]
fn columns_fill_from_left_to_right_before_the_page_turns() {
    let document = sheet(json!(lines(80)), json!({"columns": 2, "columnGap": 40}));
    let mut screen = Screen::new(&document);
    screen.paint(&document);
    let places = &screen.view.places;
    assert!(places.windows(2).all(|pair| (pair[0].page, pair[0].column) <= (pair[1].page, pair[1].column)));
    assert_eq!((places[79].page, places[79].column), (1, 0));
    let second = places.iter().position(|place| place.column == 1).unwrap();
    let (x, y, _) = screen.view.caret_area(&Position::new(vec![second], 0), false, &mut screen.fonts).unwrap();
    assert!((x as f32 - (TEXT_X + 321.0)).abs() < 0.6 && (y as f32 - TEXT_Y).abs() < 1.0, "{x} {y}");
    assert!(screen.count(Rect::new(TEXT_X + 321.0, TEXT_Y, 200.0, 300.0), dark) > 300);
    assert!(screen.count(Rect::new(TEXT_X + 295.0, TEXT_Y + 10.0, 12.0, 100.0), |pixel| pixel == [0xe1, 0xe5, 0xee]) >= 100);
    let hit = screen.view.hit(&document, &mut screen.fonts, TEXT_X + 330.0, TEXT_Y + 8.0);
    assert!(matches!(hit, Hit::Text(position) if position.path == [second]));
}

#[test]
fn a_column_break_starts_the_next_column_and_a_page_break_the_next_page() {
    let document = sheet(broken("column"), json!({"columns": 3}));
    assert_eq!(page_of(&Screen::new(&document), 2), (0, 1));
    let document = sheet(broken("page"), json!({"columns": 3}));
    assert_eq!(page_of(&Screen::new(&document), 2), (1, 0));
}

#[test]
fn margins_swap_sides_on_facing_pages() {
    let document = sheet(broken("page"), json!({"mirrorMargins": true, "margins": {"top": 96, "right": 60, "bottom": 96, "left": 120}}));
    let mut screen = Screen::new(&document);
    let mut left = |slot: usize| screen.view.caret_area(&Position::new(vec![slot], 0), false, &mut screen.fonts).unwrap().0 as f32;
    assert_eq!((left(0), left(2)), (PAGE_X + 120.0, PAGE_X + 60.0));
}

#[test]
fn lines_are_numbered_in_the_margin() {
    let mut content = lines(3);
    content[1]["attrs"] = json!({"noLineNumbers": true});
    let starts = |page: Value, content: Value| Screen::new(&sheet(content, page)).view.line_starts;
    assert_eq!(starts(json!({"lineNumbers": true}), json!(content)), [0, 1, 1]);
    assert_eq!(starts(json!({"lineNumbers": true, "lineNumberMode": "page"}), broken("page")), [0, 1, 0]);
    assert_eq!(starts(json!({"lineNumbers": true, "lineNumberMode": "section"}), broken("continuous")), [0, 0, 0]);
    assert_eq!(starts(json!({"lineNumbers": true, "lineNumberMode": "section"}), broken("page")), [0, 1, 1]);
    let document = sheet(json!(lines(12)), json!({"lineNumbers": true, "lineNumberStep": 5}));
    let mut screen = Screen::new(&document);
    screen.paint(&document);
    let numbered = |line: f32| screen.count(Rect::new(PAGE_X + 50.0, TEXT_Y + line * 32.0, 34.0, 26.0), |pixel| pixel[0] < 200);
    assert_eq!((numbered(0.0), numbered(3.0)), (0, 0));
    assert!(numbered(4.0) > 10 && numbered(9.0) > 10);
}

#[test]
fn the_margin_says_which_header_it_shows() {
    let gap = json!({"type": "pageBreak"});
    let document = sheet(json!([gap, gap, {"type": "paragraph"}]), json!({"differentFirstPage": true, "differentOddEven": true}));
    let mut screen = Screen::new(&document);
    screen.paint(&document);
    let view = &mut screen.view;
    let seen: Vec<_> = (0..3)
        .map(|page| {
            view.show_page(page);
            view.margin_at(600.0, 60.0)
        })
        .collect();
    assert_eq!(seen, [Some(MarginOf::First), Some(MarginOf::Even), Some(MarginOf::Every)]);
    assert_eq!(view.margin_at(600.0, 500.0), None);
}
