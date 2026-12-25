use crate::page_tests::{lines, sheet};
use crate::tests::{doc, paragraphs, place};
use crate::view_tests::Screen;
use crate::*;
use office_paint::Rect;
use serde_json::json;

const SIGN: [u8; 3] = [0x8a, 0xa4, 0xd6];

fn shown(document: &Document, mode: ViewMode) -> Screen {
    let mut screen = Screen::new(document);
    screen.view.set_mode(mode);
    screen.paint(document);
    screen
}

#[test]
fn web_and_draft_run_on_without_pages_or_margins() {
    let document = sheet(lines(90).into(), json!({ "columns": 2, "headerText": "Đầu trang" }));
    for (mode, width, side) in [(ViewMode::Web, 804.0, 45.0), (ViewMode::Draft, 804.0, 36.0)] {
        let mut screen = shown(&document, mode);
        assert_eq!((screen.view.page_count(), screen.view.page_width()), (1, width));
        assert!(screen.view.extent().1 > 2300.0, "{:?}", screen.view.extent());
        assert_eq!(screen.view.margins().left, side);
        assert_eq!(screen.view.margin_at(400.0, 30.0), None);
        screen.view.resize(500.0, 700.0);
        screen.paint(&document);
        assert_eq!(screen.view.page_width(), 404.0);
    }
    let screen = shown(&document, ViewMode::Pages);
    assert_eq!(screen.view.page_width(), 794.0);
}

#[test]
fn a_page_break_does_not_split_the_web_layout() {
    let document = doc(json!([{"type": "paragraph"}, {"type": "pageBreak"}, {"type": "paragraph", "attrs": {"pageBreakBefore": true}}]));
    assert!(shown(&document, ViewMode::Pages).view.page_count() > 1);
    assert_eq!(shown(&document, ViewMode::Web).view.page_count(), 1);
}

#[test]
fn pages_lie_side_by_side_and_the_wheel_runs_across() {
    let mut document = sheet(lines(120).into(), json!({}));
    let mut screen = shown(&document, ViewMode::Side);
    let pages = screen.view.page_count();
    assert!(pages >= 3);
    assert_eq!(screen.view.extent(), (pages as f64 * 794.0 + (pages - 1) as f64 * 24.0 + 48.0, 1123.0 + 56.0));
    screen.view.wheel(0.0, 818.0);
    assert_eq!((screen.view.scrolled(), screen.view.current_page()), ((818.0, 0.0), 1));
    screen.view.show_page(2);
    assert_eq!(screen.view.current_page(), 2);
    screen.paint(&document);
    let Hit::Text(at) = screen.view.hit(&document, &mut screen.fonts, 200.0, 140.0) else { panic!("no text on page three") };
    place(&mut document, &at.path, 0);
    let caret = screen.caret(&document);
    assert!((caret.x - 120.0).abs() < 1.0, "{caret:?}");
}

#[test]
fn the_down_key_goes_on_to_the_next_page_beside() {
    let mut document = sheet(lines(120).into(), json!({}));
    let mut screen = shown(&document, ViewMode::Side);
    for _ in 0..60 {
        screen.view.move_caret(&mut document, &mut screen.fonts, Motion::Down, false);
    }
    assert_eq!(document.selection().head.path, [60]);
    for _ in 0..60 {
        screen.view.move_caret(&mut document, &mut screen.fonts, Motion::Up, false);
    }
    assert_eq!(document.selection().head.path, [0]);
}

#[test]
fn zooms_fit_one_page_or_two() {
    let document = paragraphs(&["a"]);
    let screen = Screen::new(&document);
    assert!((screen.view.whole_page_zoom() - 700.0 / 1179.0).abs() < 0.001);
    assert!((screen.view.two_pages_zoom() - 900.0 / 1660.0).abs() < 0.001);
}

#[test]
fn signs_show_only_when_switched_on() {
    let document = paragraphs(&["một hai\tba\nbốn", ""]);
    let mut screen = Screen::new(&document);
    let area = Rect::new(140.0, 110.0, 300.0, 120.0);
    screen.paint(&document);
    assert_eq!(screen.count(area, |pixel| pixel == SIGN), 0);
    screen.view.show_signs(true);
    screen.paint(&document);
    assert!(screen.count(area, |pixel| pixel == SIGN) > 20);
}

#[test]
fn a_line_broken_at_a_soft_hyphen_ends_with_a_hyphen() {
    let long = format!("{}\u{ad}{}", "m".repeat(40), "m".repeat(40));
    let document = paragraphs(&[&long]);
    let mut screen = Screen::new(&document);
    screen.paint(&document);
    let end = screen.view.caret_area(&Position::new(vec![0], 42), true, &mut screen.fonts).unwrap();
    let next = screen.view.caret_area(&Position::new(vec![0], 42), false, &mut screen.fonts).unwrap();
    assert!(next.1 > end.1, "{end:?} {next:?}");
    let area = Rect::new(end.0 as f32 + 0.5, end.1 as f32, 6.0, end.2);
    assert!(screen.count(area, |pixel| pixel != [255; 3]) > 2);
}
