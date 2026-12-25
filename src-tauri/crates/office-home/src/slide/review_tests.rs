use super::tests::{deck, field, fill, key, picked, stored, texts, SIZE};
use crate::sheet::tests::Bench;
use crate::{Act, Ask, PaneRow, Popup, SlideStep};
use slint::platform::Key;
use slint::Model;

const PANEL: (f32, f32) = (400.0, 225.0);

fn tool(bench: &Bench, value: &str) {
    bench.act(Act::SlideTool, value);
}

fn rows(bench: &Bench) -> Vec<PaneRow> {
    bench.app.slides().get_pane_rows().iter().collect()
}

fn row(bench: &Bench, words: &str) -> Option<PaneRow> {
    rows(bench).into_iter().find(|row| row.label.contains(words) || row.detail.contains(words))
}

fn write(bench: &Bench, words: &str) {
    bench.act(Act::InsertText, "");
    bench.app.slides().invoke_typed(words.into());
    key(bench, Key::Escape);
}

fn heard(bench: &Bench) -> Vec<String> {
    bench.app.slides_screen.speaker.heard.take()
}

#[test]
fn an_accessibility_finding_leads_to_its_object_and_is_fixed() {
    let (bench, id) = deck();
    tool(&bench, "chart:column");
    bench.act(Act::NewSlide, "1");
    tool(&bench, "access");
    assert!(rows(&bench)[0].title && rows(&bench)[0].label.starts_with("Lỗi ("));
    let finding = row(&bench, "Thiếu văn bản thay thế").unwrap();
    bench.app.slides().invoke_pane_pick(finding.value.clone(), 0.0, 0.0);
    assert_eq!((bench.app.slides().get_slide(), picked(&bench)), (1, 1));
    assert!(row(&bench, "Thiếu văn bản thay thế").unwrap().on);
    bench.app.slides().invoke_pane_tool("alt-text".into());
    assert_eq!(bench.app.editor().get_ask(), Ask::Form);
    fill(&bench, &[(0, "Biểu đồ doanh thu")]);
    assert_eq!(field(&bench, "altText").as_deref(), Some("\"Biểu đồ doanh thu\""));
    assert!(row(&bench, "Thiếu văn bản thay thế").is_none());
    bench.act(Act::Undo, "");
    assert!(row(&bench, "Thiếu văn bản thay thế").is_some());
    bench.act(Act::Redo, "");
    bench.act(Act::Save, "");
    assert!(stored(&bench, &id).slide(0).unwrap().elements.iter().any(|element| element.fields.text("altText").as_deref() == Some("Biểu đồ doanh thu")));
}

#[test]
fn spelling_slips_are_listed_and_leave_when_corrected() {
    let (bench, _) = deck();
    tool(&bench, "spelling");
    assert!(rows(&bench).is_empty() && bench.app.slides().get_pane_empty().contains("không thấy lỗi nào"));
    write(&bench, "Cần sử lý ngay của của công ty");
    bench.act(Act::NewSlide, "1");
    assert_eq!(rows(&bench)[0].label, "Tìm thấy 2 chỗ cần xem lại:");
    let slip = row(&bench, "xử lý").unwrap();
    assert_eq!(slip.label, "Trang 1: “sử lý” → “xử lý”");
    assert_eq!(rows(&bench)[2].detail, "Từ bị lặp liên tiếp");
    bench.app.slides().invoke_pane_pick(slip.value, 0.0, 0.0);
    assert_eq!((bench.app.slides().get_slide(), picked(&bench)), (1, 1));
    bench.act(Act::Delete, "");
    assert!(rows(&bench).is_empty(), "{:?}", texts(&bench));
}

#[test]
fn the_deck_is_compared_with_how_it_was_opened() {
    let (bench, _) = deck();
    let slides = bench.app.slides();
    tool(&bench, "compare");
    slides.invoke_compare_resized(PANEL.0, PANEL.1);
    assert!(slides.get_comparing() && !slides.get_compared_known());
    assert_eq!(slides.get_compared_old(), "Chưa có bản trước để so sánh");
    tool(&bench, "compare");
    bench.act(Act::Shape, "rectangle");
    tool(&bench, "compare");
    assert!(slides.get_compared_known());
    assert_eq!((slides.get_compared_old(), slides.get_compared_new()), ("- 1 phần tử khác".into(), "+ 1 phần tử thay đổi".into()));
    assert!(slides.get_compared_before() != slides.get_compared_after() && slides.get_compared_before().size().width > 0);
    tool(&bench, "compare:over");
    assert_eq!(slides.get_compared_before().size().width, 0);
    bench.act(Act::NewSlide, "1");
    assert!(!slides.get_compared_known());
    bench.app.editor().invoke_show_popup(Popup::SlideCompared, 10.0, 10.0);
    let names: Vec<_> = bench.app.editor().get_rows().iter().map(|row| row.label).collect();
    assert!(names[0].starts_with("Trang 1: ") && names.len() == slides.get_thumbs().row_count(), "{names:?}");
    tool(&bench, "compare:0");
    assert!(slides.get_compared_known() && slides.get_slide() == 1);
    bench.act(Act::Sorter, "");
    assert!(slides.get_sorting() && !slides.get_comparing());
    tool(&bench, "compare");
    assert!(!slides.get_sorting() && slides.get_comparing());
    tool(&bench, "access");
    assert!(slides.get_pane_shown() && !slides.get_comparing());
    tool(&bench, "compare");
    tool(&bench, "access");
    assert!(slides.get_pane_shown() && !slides.get_comparing());
    tool(&bench, "access");
    assert!(!slides.get_pane_shown());
}

#[test]
fn sounds_are_heard_when_chosen_previewed_and_shown() {
    let (bench, _) = deck();
    tool(&bench, "passing-sound:chime");
    assert_eq!(heard(&bench), ["chime"]);
    tool(&bench, "passing-play");
    assert_eq!(heard(&bench), ["chime"]);
    assert_eq!(bench.app.editor().get_ask(), Ask::None);
    bench.act(Act::NewSlide, "1");
    tool(&bench, "passing-sound:drum");
    bench.act(Act::FirstPage, "");
    heard(&bench);
    bench.act(Act::Present, "");
    bench.app.slides().invoke_show_resized(SIZE.0, SIZE.1);
    bench.app.paint_slides();
    assert_eq!(heard(&bench), ["chime"]);
    bench.app.slides().invoke_step_show(SlideStep::Next);
    bench.app.paint_slides();
    assert_eq!(heard(&bench), ["drum"]);
    bench.app.slides().invoke_step_show(SlideStep::Leave);
    assert!(!bench.app.slides().get_showing());
}

#[test]
fn a_loop_ends_with_the_next_slide_even_when_that_is_silent() {
    let (bench, _) = deck();
    let speaker = &bench.app.slides_screen.speaker;
    speaker.play("wind", true);
    speaker.play("none", false);
    assert!(!speaker.is_looping());
    speaker.play("wind", true);
    speaker.play("coin", false);
    assert!(!speaker.is_looping());
}
