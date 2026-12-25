use crate::sheet::tests::{bench, Bench};
use crate::{Act, Ask, Popup, PointerStep, SaveState, SlideStep};
use office_core::Scope;
use office_slide::{Document, Opened};
use slint::platform::Key;
use slint::{Model, SharedString};

pub(super) const SIZE: (f32, f32) = (960.0, 540.0);

pub(super) fn deck() -> (Bench, String) {
    let bench = bench();
    bench.app.request(vec!["new:slide".to_owned()]);
    let id = bench.app.desk.current.borrow().clone();
    bench.app.slides().invoke_resized(SIZE.0, SIZE.1);
    (bench, id)
}

pub(super) fn count(bench: &Bench) -> (i32, i32) {
    (bench.app.slides().get_slide(), bench.app.slides().get_count())
}

pub(super) fn key(bench: &Bench, key: Key) -> bool {
    bench.app.slides().invoke_key(SharedString::from(key), false, false, false)
}

pub(super) fn texts(bench: &Bench) -> Vec<String> {
    bench.app.with_deck(|deck| deck.document.slide(deck.view.slide()).unwrap().elements.iter().map(|element| element.text().to_string()).collect()).unwrap()
}

pub(super) fn picked(bench: &Bench) -> usize {
    bench.app.with_deck(|deck| deck.view.selection().len()).unwrap()
}

pub(super) fn stored(bench: &Bench, id: &str) -> Document {
    let bytes = bench.core.load_content(&Scope::Drafts, id).unwrap().unwrap();
    let Ok(Opened::Ready(document)) = Document::open(&bytes) else { panic!("the saved deck must open again") };
    *document
}

#[test]
fn slides_are_added_moved_hidden_and_saved() {
    let (bench, id) = deck();
    let before = count(&bench).1;
    bench.act(Act::NewSlide, "6");
    assert_eq!(count(&bench), (2, before + 1));
    bench.act(Act::DuplicateSlide, "");
    assert_eq!(count(&bench), (3, before + 2));
    bench.act(Act::HideSlide, "");
    assert!(bench.app.slides().get_thumbs().row_data(2).unwrap().hidden);
    bench.app.slides().invoke_reorder(2, 0);
    assert!(bench.app.slides().get_thumbs().row_data(0).unwrap().hidden);
    assert_eq!(bench.app.editor().get_state(), SaveState::Unsaved);
    bench.act(Act::Save, "");
    assert_eq!(bench.app.editor().get_state(), SaveState::Saved);
    let saved = stored(&bench, &id);
    assert_eq!(saved.slide_count() as i32, before + 2);
    assert!(saved.is_slide_hidden(0));
}

#[test]
fn the_last_slide_stays() {
    let (bench, _) = deck();
    while count(&bench).1 > 1 {
        bench.act(Act::DeleteSlide, "");
    }
    bench.act(Act::DeleteSlide, "");
    assert_eq!(count(&bench), (1, 1));
}

#[test]
fn text_is_typed_into_a_new_box_and_undone() {
    let (bench, _) = deck();
    let before = texts(&bench).len();
    bench.act(Act::InsertText, "");
    bench.app.slides().invoke_typed("Xin chào".into());
    assert!(key(&bench, Key::Return));
    bench.app.slides().invoke_typed("Việt Nam".into());
    assert_eq!(texts(&bench).last().unwrap(), "Xin chào\nViệt Nam");
    assert!(key(&bench, Key::Backspace));
    assert_eq!(texts(&bench).last().unwrap(), "Xin chào\nViệt Na");
    assert!(key(&bench, Key::Escape));
    assert_eq!(picked(&bench), 1);
    assert!(key(&bench, Key::Delete));
    assert_eq!(texts(&bench).len(), before);
    bench.act(Act::Undo, "");
    assert_eq!(texts(&bench).len(), before + 1);
}

#[test]
fn a_shape_is_dragged_formatted_and_brings_its_own_ribbon() {
    let (bench, _) = deck();
    let tabs = || bench.app.editor().get_ribbons().row_count();
    let plain = tabs();
    bench.act(Act::Shape, "rectangle");
    assert_eq!((tabs(), bench.app.editor().get_ribbon()), (plain + 1, plain as i32));
    let area = || bench.app.with_deck(|deck| deck.view.area_of(&deck.picked()[0])).unwrap();
    let from = area();
    let (x, y) = (from.x + from.width / 2.0, from.y + from.height / 2.0);
    let slides = bench.app.slides();
    slides.invoke_pointer(PointerStep::Press, x, y, false);
    slides.invoke_pointer(PointerStep::Drag, x + 60.0, y + 30.0, false);
    slides.invoke_pointer(PointerStep::Release, x + 60.0, y + 30.0, false);
    assert!(area().x > from.x + 40.0 && area().y > from.y + 10.0);
    bench.act(Act::Fill, "#16a34a");
    bench.act(Act::Shadow, "");
    assert!(bench.app.editor().get_tools().shadow);
    assert_eq!(bench.app.with_deck(|deck| deck.picked()[0].fields.text("fill").unwrap().to_string()).unwrap(), "#16A34A");
    slides.invoke_key(SharedString::from(Key::Escape), false, false, false);
    assert_eq!((tabs(), bench.app.editor().get_ribbon()), (plain, 1));
}

#[test]
fn objects_are_copied_between_slides() {
    let (bench, _) = deck();
    bench.act(Act::NewSlide, "6");
    bench.act(Act::Shape, "circle");
    bench.act(Act::Copy, "");
    bench.act(Act::NewSlide, "6");
    bench.act(Act::Paste, "");
    assert_eq!((texts(&bench).len(), picked(&bench)), (1, 1));
}

#[test]
fn size_and_place_are_typed_in_centimetres() {
    let (bench, _) = deck();
    bench.act(Act::Placement, "");
    assert_eq!(bench.app.editor().get_ask(), Ask::None);
    bench.act(Act::Shape, "rectangle");
    bench.act(Act::Placement, "");
    let fields = bench.app.editor().get_fields();
    let fill = |values: [&str; 5]| {
        for (index, value) in values.into_iter().enumerate() {
            fields.set_row_data(index, crate::FormField { value: value.into(), ..fields.row_data(index).unwrap() });
        }
        bench.app.editor().invoke_answer(true);
    };
    fill(["mười", "2", "0", "0", "0"]);
    assert!(!bench.app.editor().get_ask_error().is_empty());
    fill(["10", "19,05", "0", "0", "45"]);
    let (frame, turn) = bench.app.with_deck(|deck| (deck.picked()[0].frame(), deck.picked()[0].rotation())).unwrap();
    assert!((frame.height - 100.0).abs() < 0.01 && (turn - 45.0).abs() < 0.01, "{frame:?} {turn}");
}

#[test]
fn notes_belong_to_their_slide() {
    let (bench, _) = deck();
    bench.act(Act::NewSlide, "1");
    bench.app.slides().invoke_note("Nói chậm".into());
    bench.act(Act::PreviousPage, "");
    assert_eq!(bench.app.slides().get_notes(), "");
    bench.act(Act::NextPage, "");
    assert_eq!(bench.app.slides().get_notes(), "Nói chậm");
}

#[test]
fn the_show_skips_hidden_slides_and_ends() {
    let (bench, _) = deck();
    bench.act(Act::NewSlide, "1");
    bench.act(Act::HideSlide, "");
    bench.act(Act::NewSlide, "1");
    bench.act(Act::Present, "");
    let slides = bench.app.slides();
    assert!(slides.get_showing());
    assert!(slides.invoke_show_key(" ".into()));
    assert!(!slides.get_ended());
    slides.invoke_step_show(SlideStep::Next);
    assert!(slides.get_ended());
    slides.invoke_step_show(SlideStep::Next);
    assert!(!slides.get_showing());
    assert_eq!(count(&bench).0, 3);
}

#[test]
fn thumbnails_are_painted_once_and_again_after_an_edit() {
    let (bench, _) = deck();
    bench.app.slides().invoke_thumbs_seen(0, 4, 148.0, 83.0);
    bench.app.paint_next_thumb();
    let picture = || bench.app.slides().get_thumbs().row_data(0).unwrap().picture;
    let first = picture();
    assert!(first.size().width > 0);
    bench.app.paint_next_thumb();
    assert!(picture() == first);
    bench.act(Act::Background, "#fee2e2");
    bench.app.paint_next_thumb();
    assert!(picture() != first);
}

#[test]
fn every_menu_of_the_slides_has_lines() {
    let (bench, _) = deck();
    bench.act(Act::Shape, "rectangle");
    let groups = super::RIBBON.iter().chain(super::CONTEXTS.iter().map(|(_, groups)| groups)).flat_map(|groups| groups.iter());
    let items = groups.flat_map(|group| [group.large, group.upper, group.lower, group.after]).flatten();
    for popup in items.map(|item| item.popup).filter(|popup| *popup != Popup::None).chain([Popup::OnObject, Popup::OnThumb]) {
        bench.app.editor().invoke_show_popup(popup, 10.0, 10.0);
        let editor = bench.app.editor();
        assert!(editor.get_rows().row_count() + editor.get_swatches().row_count() > 0, "{popup:?}");
    }
}

#[test]
fn a_tool_chosen_from_the_keyboard_gives_typing_back_to_the_page() {
    let (bench, _) = deck();
    let editor = bench.app.editor();
    let turn = editor.get_focus_turn();
    editor.invoke_choose(Act::Bold, "".into(), false);
    assert_eq!(editor.get_focus_turn(), turn, "a click leaves the cursor where it is");
    editor.invoke_choose(Act::Bold, "".into(), true);
    assert_eq!(editor.get_focus_turn(), turn + 1);
    editor.invoke_choose(Act::Full, "".into(), true);
    assert_ne!(editor.get_ask(), Ask::None);
    assert_eq!(editor.get_focus_turn(), turn + 1, "a question keeps the keyboard");
}

pub(super) fn field(bench: &Bench, key: &str) -> Option<String> {
    bench.app.with_deck(|deck| deck.picked()[0].fields.raw(key).map(|raw| raw.get().to_owned())).unwrap()
}

#[test]
fn the_text_tools_reach_the_picked_box_and_its_selected_letters() {
    let (bench, id) = deck();
    bench.act(Act::InsertText, "");
    bench.app.slides().invoke_typed("doanh thu quý".into());
    bench.app.slides().invoke_key(SharedString::from(Key::LeftArrow), false, true, false);
    bench.app.slides().invoke_key(SharedString::from(Key::LeftArrow), false, true, false);
    bench.act(Act::Bold, "");
    assert!(bench.app.editor().get_tools().bold && field(&bench, "textMarks").unwrap().contains(r#""text":"uý""#));
    bench.act(Act::Superscript, "");
    assert!(bench.app.editor().get_tools().superscript);
    assert!(key(&bench, Key::Escape));
    for value in ["columns:2", "direction:rotate-90", "spacing:3", "caps:small", "case:2"] {
        bench.act(Act::SlideTool, value);
    }
    assert_eq!(texts(&bench).last().unwrap(), "DOANH THU QUÝ");
    let read = |key: &str| field(&bench, key).unwrap_or_default();
    assert_eq!([read("textColumns"), read("textDirection"), read("letterSpacing"), read("textCaps")], ["2", "\"rotate-90\"", "3", "\"small\""]);
    bench.act(Act::ClearFormat, "");
    assert_eq!((field(&bench, "textMarks"), field(&bench, "textCaps")), (None, None));
    bench.act(Act::Save, "");
    assert_eq!(stored(&bench, &id).slide(0).unwrap().elements.last().unwrap().text(), "DOANH THU QUÝ");
}

#[test]
fn a_look_is_copied_to_the_next_object() {
    let (bench, _) = deck();
    bench.act(Act::Shape, "rectangle");
    bench.act(Act::Fill, "#16a34a");
    bench.act(Act::Painter, "");
    assert!(bench.app.editor().get_tools().painter);
    bench.act(Act::Shape, "circle");
    let area = bench.app.with_deck(|deck| deck.view.area_of(&deck.picked()[0])).unwrap();
    let (x, y) = (area.x + area.width / 2.0, area.y + area.height / 2.0);
    bench.app.slides().invoke_pointer(PointerStep::Press, x, y, false);
    bench.app.slides().invoke_pointer(PointerStep::Release, x, y, false);
    assert_eq!(field(&bench, "fill").unwrap(), "\"#16A34A\"");
    assert!(!bench.app.editor().get_tools().painter);
    bench.act(Act::SlideTool, "word-art:0");
    assert_eq!(field(&bench, "wordArt").unwrap(), "\"fill-dark\"");
}

pub(super) fn fill(bench: &Bench, values: &[(usize, &str)]) {
    let fields = bench.app.editor().get_fields();
    for (index, value) in values {
        fields.set_row_data(*index, crate::FormField { value: (*value).into(), ..fields.row_data(*index).unwrap() });
    }
    bench.app.editor().invoke_answer(true);
}

#[test]
fn charts_diagrams_and_equations_are_added_and_edited_here() {
    let (bench, id) = deck();
    bench.act(Act::SlideTool, "chart:column");
    bench.act(Act::SlideTool, "chart-kind:pie");
    bench.act(Act::SlideTool, "chart-data");
    fill(&bench, &[(2, "Một 5")]);
    assert!(!bench.app.editor().get_ask_error().is_empty());
    fill(&bench, &[(2, "Một: 1,5; 2"), (4, "Ba: 7")]);
    assert_eq!(bench.app.editor().get_ask(), Ask::None);
    assert!(field(&bench, "chartSeries").unwrap().contains("1.5") && field(&bench, "chartType").unwrap().contains("pie"));
    bench.act(Act::SlideTool, "smart:cycle");
    bench.act(Act::SlideTool, "smart-items");
    fill(&bench, &[(0, "Mở đầu | giới thiệu"), (4, "Thêm")]);
    assert!(field(&bench, "smartArtItems").unwrap().contains(r#""title":"Mở đầu","desc":"giới thiệu""#));
    bench.act(Act::SlideTool, "formula");
    fill(&bench, &[(0, "a^2")]);
    assert_eq!(field(&bench, "mathFormula").unwrap(), "\"a^2\"");
    for value in ["icon:rocket", "symbol:Ω", "number", "date:HH:mm", "model"] {
        bench.act(Act::SlideTool, value);
    }
    bench.act(Act::Save, "");
    let kinds: Vec<_> = stored(&bench, &id).slide(0).unwrap().elements.iter().filter_map(|element| element.fields.text("type")).collect();
    assert_eq!(kinds[kinds.len() - 6..], ["chart", "smartart", "math", "icon", "text", "3d"]);
}

#[test]
fn a_double_click_opens_the_data_of_a_chart() {
    let (bench, _) = deck();
    bench.act(Act::SlideTool, "chart:line");
    let area = bench.app.with_deck(|deck| deck.view.area_of(&deck.picked()[0])).unwrap();
    bench.app.slides().invoke_pointer(PointerStep::Double, area.x + area.width / 2.0, area.y + area.height / 2.0, false);
    assert_eq!(bench.app.editor().get_ask(), Ask::Form);
}
