use crate::samples::{deck, ids, open, single, text_of, DECK};
use crate::{Document, Erase, Handle, Hit, Motion, Pointer, View};
use office_paint::Fonts;

const TYPED: &str = r#"{"id":"t","type":"text","x":10,"y":10,"width":50,"height":40,"text":"","fontSize":20}"#;

fn view(document: &Document) -> View {
    let mut view = View::new(document);
    view.resize(960.0 + 64.0, 540.0 + 64.0, 1.0);
    view
}

fn at(x: f32, y: f32) -> Pointer {
    Pointer { x: 32.0 + x, y: 32.0 + y, clicks: 1, extend: false }
}

fn writing() -> (Document, View, Fonts) {
    let mut document = open(&single(TYPED));
    let (mut view, mut fonts) = (view(&document), Fonts::new());
    view.begin_text(&mut document, &mut fonts, &"t".into()).unwrap();
    (document, view, fonts)
}

fn text(document: &Document) -> String {
    document.element(0, "t").unwrap().text()
}

#[test]
fn the_slide_fits_and_zooms_around_the_pointer() {
    let document = deck();
    let mut view = view(&document);
    assert!(view.is_fitted() && view.zoom() == 1.0);
    assert_eq!((view.slide_rect().x, view.slide_rect().y), (32.0, 32.0));
    let before = view.to_slide(500.0, 300.0);
    view.zoom_by(8.0, 500.0, 300.0);
    let after = view.to_slide(500.0, 300.0);
    assert!((before.0 - after.0).abs() < 0.01 && (before.1 - after.1).abs() < 0.01 && view.zoom() > 2.0);
}

#[test]
fn a_press_finds_the_topmost_element_and_its_group() {
    let mut document = deck();
    let (mut view, mut fonts) = (view(&document), Fonts::new());
    assert_eq!(view.press(&mut document, &mut fonts, at(600.0, 150.0)).unwrap(), Hit::Element("b".into()));
    view.release(&mut document);
    assert_eq!(view.selection(), ids(&["b", "c"]));
    assert_eq!(view.hit(&document, 32.0 + 20.0, 32.0 + 500.0), Hit::Slide);
    assert_eq!(view.hit(&document, 2.0, 2.0), Hit::Outside);
}

#[test]
fn a_drag_moves_a_group_in_one_step() {
    let mut document = deck();
    let (mut view, mut fonts) = (view(&document), Fonts::new());
    view.press(&mut document, &mut fonts, at(600.0, 150.0)).unwrap();
    for x in [605.0, 580.0, 504.0] {
        view.drag(&mut document, &mut fonts, at(x, 150.0)).unwrap();
    }
    view.release(&mut document);
    let x = |id: &str| document.element(0, id).unwrap().frame().x;
    assert_eq!((x("b"), x("c")), (50.0, 72.0));
    view.undo(&mut document);
    assert_eq!(text_of(&document), DECK);
    assert_eq!(view.selection(), ids(&["b", "c"]));
}

#[test]
fn a_drag_snaps_to_the_middle_and_stays_on_the_slide() {
    let mut document = deck();
    let (mut view, mut fonts) = (view(&document), Fonts::new());
    view.press(&mut document, &mut fonts, at(100.0, 80.0)).unwrap();
    view.drag(&mut document, &mut fonts, at(100.0 + 196.0, 80.0)).unwrap();
    assert!(view.guides().vertical && !view.guides().horizontal);
    assert_eq!(document.element(0, "a").unwrap().frame().x, 30.0);
    view.drag(&mut document, &mut fonts, at(-900.0, 80.0)).unwrap();
    view.release(&mut document);
    assert_eq!(document.element(0, "a").unwrap().frame().x, 0.0);
}

#[test]
fn handles_resize_and_rotate() {
    let mut document = deck();
    let (mut view, mut fonts) = (view(&document), Fonts::new());
    view.select(ids(&["a"]));
    let corner = at(480.0, 162.0);
    assert_eq!(view.press(&mut document, &mut fonts, corner).unwrap(), Hit::Resize(Handle::BottomRight));
    view.drag(&mut document, &mut fonts, at(576.0, 216.0)).unwrap();
    view.release(&mut document);
    let frame = document.element(0, "a").unwrap().frame();
    assert_eq!((frame.x, frame.y, frame.width, frame.height), (10.0, 10.0, 50.0, 30.0));
    assert_eq!(view.press(&mut document, &mut fonts, at(336.0, 54.0 - 21.0)).unwrap(), Hit::Rotate);
    view.drag(&mut document, &mut fonts, at(700.0, 135.0)).unwrap();
    view.release(&mut document);
    assert_eq!(document.element(0, "a").unwrap().rotation(), 90.0);
    assert_eq!(view.hit(&document, 32.0 + 336.0 + 81.0 + 21.0 - 21.0, 32.0 + 135.0), Hit::Resize(Handle::Top));
}

#[test]
fn a_box_narrower_than_the_limit_keeps_its_far_edge() {
    let mut document = deck();
    let (mut view, mut fonts) = (view(&document), Fonts::new());
    view.select(ids(&["a"]));
    assert_eq!(view.press(&mut document, &mut fonts, at(96.0, 108.0)).unwrap(), Hit::Resize(Handle::Left));
    view.drag(&mut document, &mut fonts, at(900.0, 108.0)).unwrap();
    let frame = document.element(0, "a").unwrap().frame();
    assert_eq!((frame.x, frame.width), (45.0, 5.0));
}

#[test]
fn a_rubber_band_selects_what_it_touches() {
    let mut document = deck();
    let (mut view, mut fonts) = (view(&document), Fonts::new());
    view.press(&mut document, &mut fonts, at(900.0, 500.0)).unwrap();
    view.drag(&mut document, &mut fonts, at(400.0, 100.0)).unwrap();
    assert_eq!(view.selection(), ids(&["a", "b", "c", "d"]));
    view.release(&mut document);
    assert!(!document.can_undo());
}

#[test]
fn arrow_keys_move_the_selection_in_one_step() {
    let mut document = deck();
    let mut view = view(&document);
    view.select(ids(&["a"]));
    for _ in 0..4 {
        view.nudge(&mut document, 0.5, 0.0).unwrap();
    }
    assert_eq!(document.element(0, "a").unwrap().frame().x, 12.0);
    view.undo(&mut document);
    assert_eq!(text_of(&document), DECK);
}

#[test]
fn vietnamese_is_typed_with_combining_marks() {
    let (mut document, mut view, mut fonts) = writing();
    for key in ["T", "i", "e", "\u{302}", "\u{301}", "n", "g"] {
        view.type_text(&mut document, &mut fonts, key).unwrap();
    }
    assert_eq!(text(&document), "Tie\u{302}\u{301}ng");
    view.erase(&mut document, &mut fonts, Erase::Before).unwrap();
    view.erase(&mut document, &mut fonts, Erase::Before).unwrap();
    view.erase(&mut document, &mut fonts, Erase::Before).unwrap();
    view.type_text(&mut document, &mut fonts, "\u{300}n").unwrap();
    assert_eq!(text(&document), "Tie\u{302}\u{300}n");
    document.undo();
    assert_eq!(text(&document), "");
}

#[test]
fn an_input_method_replaces_letters_it_typed() {
    let (mut document, mut view, mut fonts) = writing();
    view.type_text(&mut document, &mut fonts, "Viet").unwrap();
    view.erase(&mut document, &mut fonts, Erase::Before).unwrap();
    view.erase(&mut document, &mut fonts, Erase::Before).unwrap();
    view.type_text(&mut document, &mut fonts, "ệt").unwrap();
    assert_eq!(text(&document), "Việt");
}

#[test]
fn the_caret_moves_by_letter_word_and_line() {
    let (mut document, mut view, mut fonts) = writing();
    view.type_text(&mut document, &mut fonts, "một hai\nba bốn").unwrap();
    let mut go = |motion, extend| {
        view.move_caret(&mut document, &mut fonts, motion, extend).unwrap();
        view.text_selection().unwrap()
    };
    let end = "một hai\nba bốn".len();
    assert_eq!(go(Motion::LineStart, false), "một hai\n".len().."một hai\n".len());
    assert!(go(Motion::Up, false).end <= "một ".len());
    assert_eq!(go(Motion::TextEnd, false), end..end);
    assert_eq!(go(Motion::WordLeft, true), end - "bốn".len()..end);
    assert_eq!(go(Motion::TextStart, true), 0..end);
    assert_eq!(go(Motion::Right, false), end..end);
}

#[test]
fn text_is_cut_and_pasted_as_plain_text() {
    let (mut document, mut view, mut fonts) = writing();
    view.type_text(&mut document, &mut fonts, "một hai").unwrap();
    view.select_text(&document, &mut fonts, 0, "một ".len()).unwrap();
    assert_eq!(view.cut_text(&mut document, &mut fonts).unwrap(), "một ");
    view.move_caret(&mut document, &mut fonts, Motion::TextEnd, false).unwrap();
    view.paste_text(&mut document, &mut fonts, "\r\nba\u{7}").unwrap();
    assert_eq!(text(&document), "hai\nba");
    view.undo(&mut document);
    assert_eq!(text(&document), "hai");
}

#[test]
fn the_mouse_places_the_caret_and_selects_words() {
    let (mut document, mut view, mut fonts) = writing();
    view.type_text(&mut document, &mut fonts, "xin chào bạn").unwrap();
    view.end_text(&mut document);
    let first = at(96.0 + 14.0, 54.0 + 20.0);
    view.press(&mut document, &mut fonts, Pointer { clicks: 2, ..first }).unwrap();
    view.release(&mut document);
    assert!(view.is_editing());
    assert_eq!(view.press(&mut document, &mut fonts, first).unwrap(), Hit::Text("t".into()));
    view.release(&mut document);
    assert!(view.text_selection().unwrap().end <= 1);
    view.press(&mut document, &mut fonts, Pointer { clicks: 2, ..first }).unwrap();
    assert!(view.selected_text(&document, &mut fonts).unwrap().starts_with("xin"));
    view.press(&mut document, &mut fonts, first).unwrap();
    view.drag(&mut document, &mut fonts, at(400.0, 74.0)).unwrap();
    assert!(view.selected_text(&document, &mut fonts).unwrap().ends_with("bạn"));
}

#[test]
fn the_caret_of_a_turned_box_answers_to_the_turned_place() {
    let turned = TYPED.replace(r#""text":"""#, r#""text":"một dòng chữ","rotation":180"#);
    let mut document = open(&single(&turned));
    let (mut view, mut fonts) = (view(&document), Fonts::new());
    view.begin_text(&mut document, &mut fonts, &"t".into()).unwrap();
    view.press(&mut document, &mut fonts, at(576.0 - 10.0, 270.0 - 20.0)).unwrap();
    assert_eq!(view.text_selection(), Some(0..0));
}
