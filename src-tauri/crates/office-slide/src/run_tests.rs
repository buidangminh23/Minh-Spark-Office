use crate::document::Document;
use crate::gestures::Pointer;
use crate::paint_tests::{elements, is_dark};
use crate::ranges::{lines_of, marks_of};
use crate::samples::{open, single, text_of};
use crate::view::View;
use crate::{Caps, TextCase, TextChange, TextLook};
use office_paint::{Color, Fonts};

const RICH: &str = r##"{"id":"a","type":"text","x":10,"y":10,"width":50,"height":40,"text":"Doanh thu\nquý bốn","fontSize":24,"textMarks":[{"start":0,"text":"Doanh","bold":true,"color":"#ff0000","custom":7}],"textParagraphs":[{"start":10,"text":"quý bốn","textAlign":"right","spaceBefore":30}]}"##;

fn is_red([red, green, _]: [u8; 3]) -> bool {
    red > 200 && green < 80
}

fn marked(document: &Document) -> Vec<String> {
    let element = document.element(0, "a").unwrap();
    let text = element.text();
    marks_of(&element.fields, &text).into_iter().map(|mark| text[mark.range].to_owned()).collect()
}

#[test]
fn runs_and_paragraphs_are_drawn_with_their_own_look() {
    let shot = elements(RICH);
    assert!(shot.any(100..180, 60..95, is_red) && shot.any(185..300, 60..95, is_dark) && !shot.any(185..300, 60..95, is_red));
    assert!(shot.any(480..570, 120..165, is_dark) && !shot.any(100..450, 100..200, is_dark));
}

#[test]
fn typing_in_a_run_keeps_it_through_undo_and_saving() {
    let (mut document, mut fonts) = (open(&single(RICH)), Fonts::new());
    let first = text_of(&document);
    let mut view = View::new(&document);
    view.resize(1000.0, 600.0, 1.0);
    view.begin_text(&mut document, &mut fonts, &"a".into()).unwrap();
    view.select_text(&document, &mut fonts, 5, 5).unwrap();
    view.type_text(&mut document, &mut fonts, "s").unwrap();
    assert_eq!(marked(&document), ["Doanhs"]);
    let again = open(&text_of(&document));
    assert_eq!(marked(&again), ["Doanhs"]);
    assert!(text_of(&again).contains(r#""custom":7"#));
    let element = again.element(0, "a").unwrap();
    assert!(lines_of(&element.fields, &element.text())[1].is_some());
    view.undo(&mut document);
    assert_eq!(text_of(&document), first);
}

#[test]
fn columns_and_turned_text_are_drawn_and_answer_to_the_pointer() {
    let columns = elements(r##"{"id":"a","type":"text","x":10,"y":10,"width":50,"height":40,"text":"một\nhai","textColumns":2}"##);
    assert!(columns.any(100..200, 60..90, is_dark) && columns.any(350..420, 60..90, is_dark) && !columns.any(100..200, 95..200, is_dark));
    let json = r##"{"id":"a","type":"text","x":10,"y":10,"width":20,"height":60,"text":"xoay chữ","textDirection":"rotate-90"}"##;
    let turned = elements(json);
    assert!(turned.any(250..282, 60..150, is_dark) && !turned.any(100..240, 60..300, is_dark));
    let stacked = elements(&json.replace("rotate-90", "stacked"));
    assert!(stacked.any(250..282, 60..90, is_dark) && stacked.any(250..282, 150..200, is_dark));
    let (mut document, mut fonts) = (open(&single(json)), Fonts::new());
    let mut view = View::new(&document);
    view.resize(1024.0, 604.0, 1.0);
    view.begin_text(&mut document, &mut fonts, &"a".into()).unwrap();
    let area = view.slide_rect();
    view.place_caret(&document, &mut fonts, Pointer { x: area.x + 268.0, y: area.y + 63.0, clicks: 1, ..Pointer::default() }).unwrap();
    assert_eq!(view.text_selection(), Some(0..0));
    let caret = view.caret(&document, &mut fonts).unwrap().unwrap();
    assert!(caret.width > 15.0 && caret.height < 3.0);
}

#[test]
fn a_selected_part_gets_its_own_look_and_the_whole_box_takes_it_back() {
    let mut document = open(&single(RICH));
    let (id, first) = ("a".into(), text_of(&document));
    document.format_range(0, &id, 3..8, &TextChange::Italic(true)).unwrap();
    assert_eq!(marked(&document), ["Doa", "nh", " th"]);
    document.format_range(0, &id, 0..5, &TextChange::Color(Color::rgb(0, 0, 255))).unwrap();
    let look = |document: &Document, at| TextLook::of(document.element(0, "a").unwrap(), Some(at));
    assert_eq!((look(&document, 4).style.color, look(&document, 4).style.italic, look(&document, 4).style.bold), (Color::rgb(0, 0, 255), true, true));
    assert!(!look(&document, 8).style.italic && look(&document, 12).align == crate::TextAlign::Right);
    document.format_text(0, std::slice::from_ref(&id), &TextChange::Italic(false)).unwrap();
    assert!(!text_of(&document).contains(r#""italic""#));
    let again = open(&text_of(&document));
    assert_eq!(marked(&again), ["Doanh"]);
    while document.can_undo() {
        document.undo();
    }
    assert_eq!(text_of(&document), first);
}

#[test]
fn letters_change_case_without_losing_their_marks() {
    let mut document = open(&single(RICH));
    document.format_text(0, &["a".into()], &TextChange::Case(TextCase::Upper)).unwrap();
    assert_eq!(marked(&document), ["DOANH"]);
    let element = document.element(0, "a").unwrap();
    assert!(lines_of(&element.fields, &element.text())[1].is_some());
    document.format_range(0, &"a".into(), 0..2, &TextChange::Caps(Caps::Small)).unwrap();
    assert_eq!(marked(&document), ["DO", "ANH"]);
}

#[test]
fn letters_of_a_selection_are_formatted_from_the_screen() {
    let (mut document, mut fonts) = (open(&single(RICH)), Fonts::new());
    let mut view = View::new(&document);
    view.resize(1000.0, 600.0, 1.0);
    view.begin_text(&mut document, &mut fonts, &"a".into()).unwrap();
    view.select_text(&document, &mut fonts, 6, 9).unwrap();
    view.format_text(&mut document, &TextChange::Size(40.0)).unwrap();
    assert_eq!(marked(&document), ["Doanh", "thu"]);
    assert_eq!(view.text_look(document.element(0, "a").unwrap()).style.size, 40.0);
    assert_eq!(document.element(0, "a").unwrap().fields.number("fontSize"), Some(24.0));
}
