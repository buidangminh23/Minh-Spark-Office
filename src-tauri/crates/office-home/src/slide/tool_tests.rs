use super::tests::{count, deck, field, fill, key, stored, texts};
use crate::sheet::tests::Bench;
use crate::{Act, Ask, PointerStep, Popup};
use slint::platform::Key;
use slint::{Model, SharedString};

const PIXEL: &[u8] = &[
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 0x1f, 0x15, 0xc4, 0x89, 0, 0, 0, 0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0xf8, 0xcf, 0xc0, 0xf0, 0x1f, 0, 5, 0, 1, 0xff, 0x89, 0x99,
    0x3d, 0x1d, 0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
];

fn tool(bench: &Bench, value: &str) {
    bench.act(Act::SlideTool, value);
}

fn choose(bench: &Bench, picks: &[(usize, i32)]) {
    let fields = bench.app.editor().get_fields();
    for (index, picked) in picks {
        fields.set_row_data(*index, crate::FormField { picked: *picked, ..fields.row_data(*index).unwrap() });
    }
}

fn labels(bench: &Bench, popup: Popup) -> Vec<String> {
    bench.app.editor().invoke_show_popup(popup, 10.0, 10.0);
    bench.app.editor().get_rows().iter().map(|row| row.label.to_string()).collect()
}

#[test]
fn a_table_is_filled_reshaped_and_styled_here() {
    let (bench, id) = deck();
    tool(&bench, "table");
    fill(&bench, &[(0, "31")]);
    assert!(!bench.app.editor().get_ask_error().is_empty());
    fill(&bench, &[(0, "2"), (1, "2")]);
    assert!(key(&bench, Key::Return));
    let slides = bench.app.slides();
    slides.invoke_typed("Tên".into());
    slides.invoke_key(SharedString::from(Key::Tab), false, false, false);
    slides.invoke_typed("Số".into());
    assert!(field(&bench, "tableData").unwrap().contains("Tên") && field(&bench, "tableData").unwrap().contains("Số"));
    bench.act(Act::Bold, "");
    bench.act(Act::Fill, "#fef3c7");
    bench.act(Act::Center, "");
    let styles = field(&bench, "tableCellStyles").unwrap().to_uppercase();
    assert!(styles.contains("#FEF3C7") && styles.contains("CENTER"), "{styles}");
    assert!(bench.app.editor().get_tools().center);
    tool(&bench, "row:below");
    tool(&bench, "column:left");
    assert_eq!((field(&bench, "tableRows").unwrap(), field(&bench, "tableCols").unwrap()), ("3".into(), "3".into()));
    tool(&bench, "cells:split");
    fill(&bench, &[(0, "2"), (1, "1")]);
    assert_eq!(bench.app.editor().get_ask(), Ask::None);
    tool(&bench, "table-style:#107C41");
    tool(&bench, "table-header");
    assert!(field(&bench, "tableHeaderColor").unwrap().contains("#107C41"));
    bench.act(Act::Save, "");
    assert!(stored(&bench, &id).slide(0).unwrap().elements.last().unwrap().fields.raw("tableData").unwrap().get().contains("Tên"));
}

#[test]
fn the_look_of_the_deck_is_changed_here() {
    let (bench, id) = deck();
    let before = bench.app.slides().get_theme();
    tool(&bench, "theme:tech-neon");
    let named = office_slide::themes().iter().find(|theme| theme.name != before.as_str()).unwrap();
    tool(&bench, &format!("theme:{}", named.id));
    assert_eq!(bench.app.slides().get_theme(), named.name);
    for value in ["variant:1", "colors:", "brand:0", "effects:subtle", "backdrop:4", "backdrop-blend:1", "graphics", "size:4:3"] {
        tool(&bench, value);
    }
    assert!((bench.app.slides().get_ratio() - 4.0 / 3.0).abs() < 0.01);
    bench.act(Act::Shape, "rectangle");
    tool(&bench, "blend:0");
    assert!(field(&bench, "gradient").unwrap().contains("linear-gradient(135deg"));
    bench.act(Act::Save, "");
    let saved = stored(&bench, &id);
    assert!(saved.hides_graphics(0) && saved.slide(0).unwrap().fields.raw("background").unwrap().get().contains("#0072FF"));
}

#[test]
fn words_are_found_and_replaced_from_the_ribbon() {
    let (bench, _) = deck();
    bench.act(Act::InsertText, "");
    bench.app.slides().invoke_typed("doanh thu và Doanh thu".into());
    bench.app.slides().invoke_key("f".into(), true, false, false);
    fill(&bench, &[(0, "doanh thu")]);
    let slides = bench.app.slides();
    assert!(slides.get_pane_shown() && slides.get_pane_title().contains('2'));
    slides.invoke_pane_pick("0".into(), 0.0, 0.0);
    bench.app.slides().invoke_key("h".into(), true, false, false);
    fill(&bench, &[(0, "doanh thu"), (1, "chi phí")]);
    assert_eq!(texts(&bench).last().unwrap(), "chi phí và chi phí");
    slides.invoke_pane_tool("close".into());
    assert!(!slides.get_pane_shown());
}

#[test]
fn header_master_sections_and_shows_are_set_here() {
    let (bench, id) = deck();
    bench.act(Act::NewSlide, "1");
    tool(&bench, "header-footer");
    choose(&bench, &[(0, 2), (2, 1)]);
    fill(&bench, &[(1, "01/01/2027"), (3, "Nội bộ")]);
    tool(&bench, "master");
    choose(&bench, &[(0, 1)]);
    fill(&bench, &[(1, "Công ty mẫu")]);
    tool(&bench, "section:add");
    tool(&bench, "section:rename");
    fill(&bench, &[(0, "Kết luận")]);
    assert_eq!(bench.app.slides().get_thumbs().row_data(1).unwrap().section, "Kết luận");
    tool(&bench, "show-add");
    fill(&bench, &[(0, "Bản ngắn"), (1, "9")]);
    assert!(!bench.app.editor().get_ask_error().is_empty());
    fill(&bench, &[(1, "2, 1")]);
    assert!(labels(&bench, Popup::SlideShows).iter().any(|label| label.contains("Bản ngắn")));
    bench.act(Act::Save, "");
    let saved = stored(&bench, &id);
    let footer = saved.header_footer(1);
    assert_eq!((footer.fixed_date.as_str(), footer.footer.as_str(), footer.shows_number), ("01/01/2027", "Nội bộ", true));
    assert_eq!((saved.master().header.as_str(), saved.custom_shows()[0].slides.clone()), ("Công ty mẫu", vec![1, 0]));
    tool(&bench, &format!("show-play:{}", saved.custom_shows()[0].id));
    assert!(bench.app.slides().get_showing());
    bench.app.slides().invoke_step_show(crate::SlideStep::Leave);
    tool(&bench, "section:remove-all");
    assert_eq!(bench.app.slides().get_thumbs().row_data(1).unwrap().section, "");
}

#[test]
fn an_object_is_linked_and_unlinked() {
    let (bench, _) = deck();
    bench.act(Act::Shape, "rectangle");
    tool(&bench, "link:url");
    fill(&bench, &[(0, "javascript:alert(1)")]);
    assert!(!bench.app.editor().get_ask_error().is_empty());
    fill(&bench, &[(0, "example.com"), (1, "Trang mẫu")]);
    assert!(field(&bench, "link").unwrap().contains("https://example.com"));
    tool(&bench, "link:next");
    assert!(field(&bench, "link").unwrap().contains(r#""kind":"next""#) && field(&bench, "link").unwrap().contains("Trang mẫu"));
    assert!(labels(&bench, Popup::SlideLinks).contains(&"Gỡ liên kết".to_owned()));
    tool(&bench, "link:none");
    assert_eq!(field(&bench, "link"), None);
}

#[test]
fn comments_are_written_answered_and_closed_in_the_side_pane() {
    let (bench, _) = deck();
    tool(&bench, "comment:add");
    fill(&bench, &[(0, "Xem lại số liệu")]);
    let slides = bench.app.slides();
    assert!(slides.get_pane_shown());
    let first = slides.get_pane_rows().row_data(0).unwrap();
    assert_eq!((first.label.as_str(), slides.get_thumbs().row_data(0).unwrap().remarks), ("Xem lại số liệu", 1));
    slides.invoke_pane_pick(first.value.clone(), 50.0, 50.0);
    assert!(bench.app.editor().get_rows().iter().any(|row| row.label == "Trả lời"));
    tool(&bench, "comment:reply");
    fill(&bench, &[(0, "Đã sửa")]);
    assert_eq!(slides.get_pane_rows().row_data(1).unwrap().depth, 1);
    tool(&bench, "comment:close");
    assert!(slides.get_pane_rows().row_data(0).unwrap().faded);
    tool(&bench, "comment:remove");
    assert_eq!(slides.get_pane_rows().row_count(), 0);
}

#[test]
fn a_picture_is_corrected_cropped_and_swapped_here() {
    let (bench, _) = deck();
    bench.app.add_picture("mau.png", PIXEL);
    tool(&bench, "tones");
    fill(&bench, &[(0, "200")]);
    assert!(!bench.app.editor().get_ask_error().is_empty());
    fill(&bench, &[(0, "20"), (3, "7200")]);
    let tones = field(&bench, "imageAdjust").unwrap();
    assert!(tones.contains(r#""brightness":20"#) && tones.contains("7200") && !tones.contains("contrast"), "{tones}");
    tool(&bench, "crop");
    fill(&bench, &[(0, "10")]);
    assert!(field(&bench, "crop").unwrap().contains(r#""top":10"#));
    tool(&bench, "mask:1");
    tool(&bench, "recolor:1");
    bench.app.swap_picture("khac.png", PIXEL);
    assert_eq!(field(&bench, "crop"), None);
    tool(&bench, "picture-reset");
    assert_eq!((field(&bench, "imageAdjust"), field(&bench, "imageMask")), (None, None));
}

#[test]
fn a_double_click_types_into_the_cell_under_it() {
    let (bench, _) = deck();
    tool(&bench, "table:2x2");
    let area = bench.app.with_deck(|deck| deck.view.area_of(&deck.picked()[0])).unwrap();
    let slides = bench.app.slides();
    slides.invoke_pointer(PointerStep::Double, area.x + area.width * 0.75, area.y + area.height * 0.75, false);
    slides.invoke_typed("12".into());
    let data = field(&bench, "tableData").unwrap();
    assert!(data.ends_with(r#"["Ô 1,1","Ô 1,212"]]"#), "{data}");
    assert_eq!(count(&bench).0, 1);
}

#[test]
fn a_new_deck_starts_from_a_template() {
    let (bench, first) = deck();
    assert_eq!(labels(&bench, Popup::SlideTemplates).len(), 2);
    tool(&bench, "template:pitch");
    let id = bench.app.desk.current.borrow().clone();
    assert!(id != first && count(&bench).1 == 5);
    assert_eq!(bench.app.editor().get_title(), "Kế hoạch phát triển & Báo cáo quý.pptx");
}
