use super::tests::{count, deck, field, fill, picked, stored, texts};
use crate::sheet::tests::Bench;
use crate::{Act, Ask, FormField, Popup, PointerStep};
use office_slide::{Mark, Watermark};
use slint::Model;

fn tool(bench: &Bench, value: &str) {
    bench.act(Act::SlideTool, value);
}

fn choose(bench: &Bench, index: usize, picked: i32) {
    let fields = bench.app.editor().get_fields();
    fields.set_row_data(index, FormField { picked, ..fields.row_data(index).unwrap() });
}

fn values(bench: &Bench, popup: Popup) -> Vec<String> {
    bench.app.editor().invoke_show_popup(popup, 10.0, 10.0);
    bench.app.editor().get_rows().iter().map(|row| row.value.to_string()).collect()
}

fn png(side: u32, ink: impl Fn(u32, u32) -> [u8; 3]) -> Vec<u8> {
    let pixels: Vec<u8> = (0..side * side).flat_map(|place| ink(place % side, place / side)).collect();
    let mut file = Vec::new();
    let mut encoder = png::Encoder::new(&mut file, side, side);
    encoder.set_color(png::ColorType::Rgb);
    encoder.set_depth(png::BitDepth::Eight);
    encoder.write_header().unwrap().write_image_data(&pixels).unwrap();
    file
}

fn middle_of(bench: &Bench, id: &str, across: f64) -> (f32, f32) {
    let place = bench.app.with_deck(|deck| {
        let (area, frame) = (deck.view.slide_rect(), deck.document.element(0, id).unwrap().frame());
        let (x, y) = ((frame.x + frame.width * across) / 100.0, (frame.y + frame.height / 2.0) / 100.0);
        (area.x + area.width * x as f32, area.y + area.height * y as f32)
    });
    place.unwrap()
}

fn framed() -> Vec<u8> {
    png(12, |x, y| if (4..8).contains(&x) && (4..8).contains(&y) { [200, 16, 46] } else { [255; 3] })
}

#[test]
fn a_picture_on_the_clipboard_is_pasted_and_an_own_copy_still_wins() {
    let (bench, _) = deck();
    bench.app.desk.board.borrow_mut().put_picture(&framed());
    let before = texts(&bench).len();
    bench.act(Act::Paste, "");
    assert_eq!((texts(&bench).len(), field(&bench, "objectFit").unwrap()), (before + 1, "\"contain\"".into()));
    bench.act(Act::Undo, "");
    assert_eq!(texts(&bench).len(), before);
    bench.act(Act::Shape, "rectangle");
    bench.act(Act::Copy, "");
    bench.act(Act::Paste, "");
    assert_eq!((texts(&bench).len(), field(&bench, "type").unwrap()), (before + 2, "\"shape\"".into()));
    bench.app.desk.board.borrow_mut().put_picture(b"broken");
    bench.act(Act::Paste, "");
    assert_eq!(texts(&bench).len(), before + 2);
}

#[test]
fn the_layout_of_the_open_slide_is_changed() {
    let (bench, id) = deck();
    assert_eq!(values(&bench, Popup::SlideRelayout).len(), 10);
    tool(&bench, "layout:3");
    assert_eq!((count(&bench).1, texts(&bench).len()), (1, 3));
    bench.act(Act::Save, "");
    assert_eq!(stored(&bench, &id).slide(0).unwrap().fields.text("layout").as_deref(), Some("two-content"));
    bench.act(Act::Undo, "");
    assert_eq!(texts(&bench).len(), 2);
}

#[test]
fn objects_are_managed_from_their_pane() {
    let (bench, _) = deck();
    bench.act(Act::Shape, "rectangle");
    tool(&bench, "objects");
    let slides = bench.app.slides();
    let rows = || slides.get_pane_rows().iter().collect::<Vec<_>>();
    assert_eq!((rows().len(), rows()[0].on), (3, true));
    let last = rows()[2].value.clone();
    slides.invoke_pane_pick(last.clone(), 0.0, 0.0);
    assert_eq!((picked(&bench), rows()[2].on, bench.app.editor().get_popup()), (1, true, Popup::SlideObjects));
    tool(&bench, "object:rename");
    fill(&bench, &[(0, "Tựa bài")]);
    assert_eq!(rows()[2].label, "Tựa bài");
    tool(&bench, "object:toggle");
    assert!(rows()[2].faded);
    tool(&bench, "object:up");
    assert_eq!(rows()[1].value, last);
    tool(&bench, "objects:hide");
    assert!(rows().iter().all(|row| row.faded));
    tool(&bench, "objects:show");
    assert!(rows().iter().all(|row| !row.faded));
    tool(&bench, "merge-shape:union");
    tool(&bench, "objects");
    assert!(!slides.get_pane_shown());
}

#[test]
fn shapes_and_words_take_their_new_looks() {
    let (bench, _) = deck();
    bench.act(Act::Shape, "rectangle");
    tool(&bench, "merge-shape:intersect");
    assert_eq!(field(&bench, "shapeType").unwrap(), "\"diamond\"");
    bench.act(Act::InsertText, "");
    bench.app.slides().invoke_typed("Một\nHai".into());
    tool(&bench, "numbering:I.");
    assert_eq!((field(&bench, "fieldFormat").unwrap(), values(&bench, Popup::SlideNumbering).len()), ("\"I.\"".into(), 8));
    tool(&bench, "numbering:none");
    assert_eq!(field(&bench, "isBullet").unwrap(), "false");
    tool(&bench, "glow:#22D3EE");
    bench.act(Act::SlideTextOutline, "#dc2626");
    assert_eq!((field(&bench, "textGlow").unwrap(), field(&bench, "textOutline").unwrap()), ("\"#22D3EE\"".into(), "\"#DC2626\"".into()));
    bench.act(Act::SlideTextOutline, "");
    tool(&bench, "glow:");
    assert_eq!((field(&bench, "textGlow"), field(&bench, "textOutline")), (None, None));
    tool(&bench, "smart-kind:list");
    assert_eq!((field(&bench, "type").unwrap(), field(&bench, "text")), ("\"smartart\"".into(), None));
}

#[test]
fn a_font_is_replaced_in_the_whole_deck() {
    let (bench, _) = deck();
    tool(&bench, "swap-font");
    let fields = bench.app.editor().get_fields();
    let used = fields.row_data(0).unwrap().choices.row_count();
    let to = fields.row_data(1).unwrap().choices.iter().position(|name| name == "Georgia").unwrap();
    choose(&bench, 1, i32::try_from(to).unwrap());
    fill(&bench, &[]);
    let fonts = bench.app.with_deck(|deck| deck.document.used_fonts()).unwrap();
    assert!(used > 0 && fonts.contains(&"Georgia".to_owned()), "{fonts:?}");
}

#[test]
fn an_animation_is_carried_to_the_next_object_clicked() {
    let (bench, _) = deck();
    bench.act(Act::Shape, "rectangle");
    tool(&bench, "animation-brush");
    assert!(bench.app.slides_screen.motion.borrow().is_none());
    bench.app.with_deck(|deck| {
        let ids = deck.view.selection().to_vec();
        deck.document.add_animation(deck.view.slide(), &ids, "fly-in").unwrap();
    });
    tool(&bench, "animation-brush");
    assert!(bench.app.slides_screen.motion.borrow().is_some());
    let target = bench.app.with_deck(|deck| deck.document.slide(0).unwrap().elements[0].id.to_string()).unwrap();
    let (x, y) = middle_of(&bench, &target, 0.05);
    bench.app.slides().invoke_pointer(PointerStep::Press, x, y, false);
    bench.app.slides().invoke_pointer(PointerStep::Release, x, y, false);
    assert!(bench.app.slides_screen.motion.borrow().is_none());
    assert!(field_of_first(&bench, "animations").contains("fly-in"));
}

fn field_of_first(bench: &Bench, key: &str) -> String {
    bench.app.with_deck(|deck| deck.document.slide(0).unwrap().elements[0].fields.raw(key).map(|raw| raw.get().to_owned())).flatten().unwrap()
}

#[test]
fn cards_are_added_and_edited_in_forms() {
    let (bench, id) = deck();
    tool(&bench, "code");
    tool(&bench, "card-edit");
    choose(&bench, 0, 2);
    fill(&bench, &[(1, "print(1)")]);
    assert_eq!((field(&bench, "codeLang").unwrap(), field(&bench, "codeContent").unwrap()), ("\"python\"".into(), "\"print(1)\"".into()));
    tool(&bench, "countdown");
    tool(&bench, "card-edit");
    fill(&bench, &[(1, "5:99")]);
    assert!(!bench.app.editor().get_ask_error().is_empty());
    fill(&bench, &[(0, "Nghỉ giải lao"), (1, "10:30")]);
    assert!(field(&bench, "countdownData").unwrap().contains(r#""duration":630"#));
    tool(&bench, "poll");
    tool(&bench, "card-edit");
    fill(&bench, &[(0, "Chọn ngày"), (2, "Thứ hai"), (3, ""), (4, "Thứ ba"), (5, "Thứ tư")]);
    let poll = field(&bench, "pollData").unwrap();
    assert!(poll.contains(r#""text":"Thứ ba","votes":35"#) && !poll.contains("opt_2"), "{poll}");
    tool(&bench, "zoom-link");
    tool(&bench, "card-edit");
    fill(&bench, &[(0, "9")]);
    assert!(!bench.app.editor().get_ask_error().is_empty());
    fill(&bench, &[(0, "1")]);
    assert_eq!(bench.app.editor().get_ask(), Ask::None);
    bench.act(Act::Save, "");
    assert_eq!(stored(&bench, &id).slide(0).unwrap().elements.len(), 6);
}

#[test]
fn codes_signatures_and_files_are_added() {
    let (bench, _) = deck();
    tool(&bench, "qr");
    fill(&bench, &[(0, "https://example.com")]);
    assert!(field(&bench, "src").unwrap().starts_with("\"data:image/png;base64,"));
    tool(&bench, "signature");
    assert!(field(&bench, "text").unwrap().contains("Người ký"));
    bench.app.attach_file("Báo giá.pdf", b"%PDF");
    let file = field(&bench, "objectData").unwrap();
    assert!(file.contains("application/pdf") && file.contains(r#""size":4"#), "{file}");
    let before = texts(&bench).len();
    bench.app.attach_file("lon.bin", &vec![0; 25 * 1024 * 1024 + 1]);
    assert_eq!(texts(&bench).len(), before);
}

#[test]
fn a_watermark_is_written_pictured_and_removed() {
    let (bench, id) = deck();
    let now = || bench.app.with_deck(|deck| deck.document.watermark()).unwrap();
    tool(&bench, "watermark:text");
    fill(&bench, &[(0, " ")]);
    assert!(!bench.app.editor().get_ask_error().is_empty());
    choose(&bench, 5, 1);
    fill(&bench, &[(0, "MẪU"), (2, "80"), (3, "#dc2626"), (4, "35")]);
    let mark = now().unwrap();
    assert_eq!((mark.mark, mark.size, mark.opacity, mark.is_level), (Mark::Text("MẪU".into()), 80.0, 0.35, true));
    bench.app.mark_with(&framed(), Watermark::default());
    tool(&bench, "watermark:picture");
    fill(&bench, &[(0, "50")]);
    let mark = now().unwrap();
    assert!(matches!(mark.mark, Mark::Picture(_)) && mark.opacity == 0.5);
    bench.act(Act::Save, "");
    assert!(stored(&bench, &id).watermark().is_some());
    tool(&bench, "watermark:none");
    assert!(now().is_none());
}

#[test]
fn pictures_are_cleared_compressed_and_made_into_an_album() {
    let (bench, _) = deck();
    tool(&bench, "clear-backdrop");
    bench.app.add_picture("a.png", &framed());
    let source = field(&bench, "src").unwrap();
    tool(&bench, "clear-backdrop");
    assert_eq!(field(&bench, "originalSrc"), Some(source.clone()));
    assert_ne!(field(&bench, "src").unwrap(), source);
    let grain = |x: u32, y: u32| ((x ^ (y << 9)).wrapping_mul(2_654_435_761) >> 21) % 12;
    let photo = png(900, |x, y| [x / 4 + grain(x, y), y / 4 + grain(y, x), (x + y) / 8 + grain(x + 7, y)].map(|tone| tone.min(255) as u8));
    bench.app.add_picture("b.png", &photo);
    let large = field(&bench, "src").unwrap();
    tool(&bench, "compress");
    choose(&bench, 1, 3);
    fill(&bench, &[]);
    assert!(field(&bench, "src").unwrap().len() < large.len());
    bench.app.add_album(&[("Biển.png".into(), framed()), ("Núi.png".into(), framed())]);
    assert_eq!((count(&bench).1, texts(&bench)[0].as_str()), (3, "Biển"));
    bench.app.add_album(&[("hong.txt".into(), b"no".to_vec())]);
    assert_eq!(count(&bench).1, 3);
}

#[test]
fn a_logo_colors_the_deck() {
    let (bench, _) = deck();
    bench.app.take_logo(&framed());
    assert_eq!(bench.app.with_deck(|deck| deck.document.look().primary).unwrap().to_uppercase(), "#C8102E");
    bench.app.take_logo(&png(4, |_, _| [255; 3]));
    assert_eq!(bench.app.with_deck(|deck| deck.document.look().primary).unwrap().to_uppercase(), "#C8102E");
}

#[test]
fn a_double_click_opens_the_contents_of_a_card() {
    let (bench, _) = deck();
    tool(&bench, "poll");
    let poll = bench.app.with_deck(|deck| deck.view.selection()[0].to_string()).unwrap();
    let (x, y) = middle_of(&bench, &poll, 0.5);
    bench.app.slides().invoke_pointer(PointerStep::Double, x, y, false);
    assert_eq!((bench.app.editor().get_ask(), bench.app.editor().get_ask_title().as_str()), (Ask::Form, "Bình chọn trực tiếp"));
}
