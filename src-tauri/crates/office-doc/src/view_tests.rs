use crate::tests::{doc, paragraphs, place, ready, sample};
use crate::*;
use office_paint::{Fonts, Rect, Surface};
use serde_json::{json, Value};
use std::time::Instant;

const WIDTH: u32 = 900;
const HEIGHT: u32 = 700;

pub struct Screen {
    pub fonts: Fonts,
    pub view: View,
    pixels: Vec<u8>,
}

impl Screen {
    pub fn new(document: &Document) -> Self {
        let mut fonts = Fonts::new();
        let mut view = View::new(document, &mut fonts, "Mẫu.docx");
        view.resize(WIDTH as f32, HEIGHT as f32);
        Self { fonts, view, pixels: vec![0; (WIDTH * HEIGHT * 4) as usize] }
    }

    pub fn paint(&mut self, document: &Document) {
        let mut surface = Surface::new(&mut self.pixels, WIDTH, HEIGHT, self.view.scale());
        self.view.paint(&mut Painter { document, fonts: &mut self.fonts, surface: &mut surface, caret: true });
    }

    pub fn pixel(&self, x: f32, y: f32) -> [u8; 3] {
        let at = (y as usize * WIDTH as usize + x as usize) * 4;
        [self.pixels[at], self.pixels[at + 1], self.pixels[at + 2]]
    }

    pub fn count(&self, area: Rect, wanted: impl Fn([u8; 3]) -> bool) -> usize {
        (area.y as u32..area.bottom() as u32).flat_map(|y| (area.x as u32..area.right() as u32).map(move |x| (x, y))).filter(|(x, y)| wanted(self.pixel(*x as f32, *y as f32))).count()
    }

    pub fn caret(&mut self, document: &Document) -> Rect {
        self.view.caret(document, &mut self.fonts).unwrap()
    }
}

pub const PAGE_X: f32 = 53.0;
pub const PAGE_Y: f32 = 24.0;
pub const TEXT_X: f32 = PAGE_X + 96.0;
pub const TEXT_Y: f32 = PAGE_Y + 96.0;

pub fn dark(pixel: [u8; 3]) -> bool {
    pixel.iter().all(|part| *part < 110)
}

#[test]
fn a_blank_page_looks_like_paper() {
    let document = Document::new().unwrap();
    let mut screen = Screen::new(&document);
    screen.paint(&document);
    assert_eq!(screen.pixel(5.0, 300.0), [0xe9, 0xed, 0xf3]);
    assert_eq!(screen.pixel(PAGE_X + 2.0, 300.0), [255; 3]);
    assert_eq!(screen.pixel(PAGE_X + 792.0, 300.0), [255; 3]);
    let caret = screen.caret(&document);
    assert_eq!((caret.x, caret.y), (TEXT_X, TEXT_Y));
    assert!((caret.height - 24.0).abs() < 0.1, "{caret:?}");
    assert!(dark(screen.pixel(caret.x, caret.y + 10.0)));
    assert_eq!(screen.view.page_count(), 1);
    assert_eq!(screen.view.extent(), (842.0, 1123.0 + 56.0));
}

#[test]
fn spacing_follows_the_built_in_styles() {
    let document = doc(json!([{"type": "paragraph", "content": [{"type": "text", "text": "a"}]}, {"type": "heading", "attrs": {"level": 1}, "content": [{"type": "text", "text": "b"}]}, {"type": "paragraph"}]));
    let mut screen = Screen::new(&document);
    let mut tops = Vec::new();
    for index in 0..3 {
        let caret = screen.view.caret_area(&Position::new(vec![index], 0), false, &mut screen.fonts).unwrap();
        tops.push(caret.1 as f32 - TEXT_Y);
    }
    assert!((tops[1] - 48.0).abs() < 0.1 && (tops[2] - 48.0 - 38.4 - 12.0).abs() < 0.1, "{tops:?}");
}

#[test]
fn every_kind_of_block_leaves_its_mark() {
    let document = ready(&sample());
    let mut screen = Screen::new(&document);
    screen.paint(&document);
    let page = Rect::new(PAGE_X, TEXT_Y, 794.0, 560.0);
    assert!(screen.count(page, |pixel| pixel[0] > 200 && pixel[1] < 60 && pixel[2] < 60) > 20, "red text");
    assert!(screen.count(page, |pixel| pixel == [0, 0x75, 0xff]) > 60, "ticked box");
    assert!(screen.count(page, |pixel| pixel == [0xf7, 0xf9, 0xfd]) > 5000, "quote fill");
    assert!(screen.count(page, |pixel| pixel == [0x2b, 0x57, 0x9a]) > 2000, "blue header row");
    assert!(screen.count(Rect::new(TEXT_X, TEXT_Y - 70.0, 600.0, 30.0), dark) > 0 || screen.count(Rect::new(TEXT_X, PAGE_Y + 30.0, 600.0, 40.0), |pixel| pixel[0] < 180) > 30, "header");
    assert_eq!(screen.view.page_count(), 2);
}

#[test]
fn a_page_break_moves_what_follows() {
    let document = ready(&sample());
    let mut screen = Screen::new(&document);
    let (_, y, _) = screen.view.caret_area(&Position::new(vec![8], 0), false, &mut screen.fonts).unwrap();
    assert!((y as f32 - (PAGE_Y + 1123.0 + 24.0 + 96.0 + 13.0)).abs() < 1.0, "{y}");
}

fn long(count: usize) -> Document {
    let words = "Cộng hòa xã hội chủ nghĩa Việt Nam độc lập tự do hạnh phúc ".repeat(8);
    let lines: Vec<String> = (0..count).map(|index| format!("{index} {words}")).collect();
    paragraphs(&lines.iter().map(String::as_str).collect::<Vec<_>>())
}

#[test]
fn pages_fill_and_paragraphs_split_with_two_lines_kept() {
    let document = long(60);
    let mut screen = Screen::new(&document);
    assert!(screen.view.page_count() > 4);
    let bottom = screen.view.sheet.content_bottom();
    let mut splits = 0;
    for place in &screen.view.places {
        assert!(place.y + place.height <= bottom + 0.01, "{place:?}");
        let whole = screen.view.slots[place.slot].measure.units[place.unit].lines.len().max(1);
        splits += usize::from(place.lines.len() < whole);
        assert!(place.lines.len() == whole || place.lines.len() >= 2, "{place:?}");
    }
    assert!(splits > 0);
    screen.view.show_page(2);
    screen.paint(&document);
    assert_eq!(screen.view.current_page(), 2);
    assert!(screen.count(Rect::new(TEXT_X, TEXT_Y, 600.0, 400.0), dark) > 2000);
}

#[test]
fn a_heading_stays_with_the_next_block() {
    let mut content: Vec<Value> = (0..29).map(|_| json!({"type": "paragraph"})).collect();
    content.push(json!({"type": "heading", "attrs": {"level": 3}, "content": [{"type": "text", "text": "Mục"}]}));
    content.push(json!({"type": "paragraph"}));
    let screen = Screen::new(&doc(content.into()));
    assert_eq!(screen.view.places[29].page, screen.view.places[30].page);
    assert_eq!(screen.view.places[29].page, 1);
}

#[test]
fn header_rows_repeat_on_the_next_page() {
    let cell = |kind: &str| json!({"type": kind, "content": [{"type": "paragraph", "content": [{"type": "text", "text": "ô"}]}]});
    let mut rows = vec![json!({"type": "tableRow", "attrs": {"repeatHeader": true}, "content": [cell("tableHeader"), cell("tableHeader")]})];
    rows.extend((0..60).map(|_| json!({"type": "tableRow", "content": [cell("tableCell"), cell("tableCell")]})));
    let screen = Screen::new(&doc(json!([{"type": "table", "content": rows}])));
    assert_eq!(screen.view.page_count(), 3);
    assert_eq!(screen.view.places.iter().filter(|place| place.repeated).map(|place| (place.unit, place.page)).collect::<Vec<_>>(), [(0, 1), (0, 2)]);
}

#[test]
fn incremental_layout_equals_a_fresh_one() {
    let mut document = ready(&sample());
    let mut screen = Screen::new(&document);
    let edits: [fn(&mut Document); 9] = [
        |document| document.type_text("thêm chữ vào đây"),
        |document| document.enter(),
        |document| document.toggle_list(ListKind::Numbered),
        |document| document.add_row(false),
        |document| document.add_column(true),
        |document| document.tab(),
        |document| document.set_align(TextAlign::Right),
        |document| { document.undo(); },
        |document| document.backspace(Unit::Letter),
    ];
    for round in 0..90 {
        let paths: [&[usize]; 5] = [&[1], &[2, 0, 0], &[6, 1, 0, 0], &[6, 0, 1, 0], &[8]];
        place(&mut document, paths[round % 5], 1);
        edits[(round * 7 + round / 9) % 9](&mut document);
        screen.view.refresh(&document, &mut screen.fonts);
        let fresh = View::new(&document, &mut screen.fonts, "");
        assert_eq!(screen.view.places, fresh.places, "round {round}");
        let caret = screen.view.caret_area(&document.selection().head, false, &mut screen.fonts);
        let mut fresh = Screen { view: fresh, ..Screen::new(&document) };
        fresh.view.resize(WIDTH as f32, HEIGHT as f32);
        assert_eq!(caret, fresh.view.caret_area(&document.selection().head, false, &mut fresh.fonts), "round {round}");
    }
}

#[test]
fn clicking_where_the_caret_is_returns_the_same_place() {
    let document = ready(&sample());
    let mut screen = Screen::new(&document);
    for (path, offset) in [(vec![0], 5), (vec![1], 9), (vec![2, 0, 1, 0, 0], 3), (vec![3, 1, 0], 1), (vec![4, 1], 1), (vec![6, 1, 1, 0], 3)] {
        let position = Position::new(path, offset);
        let (x, y, height) = screen.view.caret_area(&position, false, &mut screen.fonts).unwrap();
        let hit = screen.view.hit(&document, &mut screen.fonts, x as f32 + 0.3, y as f32 + height / 2.0);
        assert_eq!(hit, Hit::Text(position));
    }
}

#[test]
fn clicks_select_words_paragraphs_and_tick_boxes() {
    let mut document = ready(&sample());
    let mut screen = Screen::new(&document);
    let (x, y, _) = screen.view.caret_area(&Position::new(vec![0], "Báo c".len()), false, &mut screen.fonts).unwrap();
    let at = (x as f32, y as f32 + 10.0);
    screen.view.press(&mut document, &mut screen.fonts, at, 2, false);
    assert_eq!(document.selected_text(), "cáo");
    screen.view.press(&mut document, &mut screen.fonts, at, 3, false);
    assert_eq!(document.selected_text(), "Báo cáo tháng");
    let (x, y, _) = screen.view.caret_area(&Position::new(vec![3, 1, 0], 0), false, &mut screen.fonts).unwrap();
    let hit = screen.view.press(&mut document, &mut screen.fonts, (x as f32 - 14.0, y as f32 + 10.0), 1, false);
    assert_eq!(hit, Hit::Check(vec![3, 1]));
    assert!(document.blocks()[3].children()[1].flag("checked"));
}

#[test]
fn dragging_grows_by_words() {
    let mut document = paragraphs(&["một hai ba bốn"]);
    let mut screen = Screen::new(&document);
    let mut point = |offset| {
        let (x, y, _) = screen.view.caret_area(&Position::new(vec![0], offset), false, &mut screen.fonts).unwrap();
        (x as f32 + 1.0, y as f32 + 10.0)
    };
    let (start, end) = (point("một h".len()), point("một hai b".len()));
    screen.view.press(&mut document, &mut screen.fonts, start, 2, false);
    let origin = document.selection().clone();
    screen.view.drag(&mut document, &mut screen.fonts, end, &origin, Grain::Word);
    assert_eq!(document.selected_text(), "hai ba");
}

fn walk(screen: &mut Screen, document: &mut Document, motion: Motion) -> Position {
    screen.view.move_caret(document, &mut screen.fonts, motion, false);
    document.selection().head.clone()
}

#[test]
fn the_caret_walks_through_the_whole_document() {
    let mut document = ready(&sample());
    let mut screen = Screen::new(&document);
    let mut steps = 0;
    let end = walk(&mut screen, &mut document, Motion::DocumentEnd);
    assert_eq!(end, Position::new(vec![9], 0));
    walk(&mut screen, &mut document, Motion::DocumentStart);
    let mut last = document.selection().head.clone();
    while document.selection().head != end && steps < 100 {
        let next = walk(&mut screen, &mut document, Motion::Down);
        assert!(next > last, "{last:?} -> {next:?}");
        (last, steps) = (next, steps + 1);
    }
    assert_eq!(document.selection().head, end);
    for _ in 0..100 {
        walk(&mut screen, &mut document, Motion::Up);
    }
    assert_eq!(document.selection().head, Position::new(vec![0], 0));
    while walk(&mut screen, &mut document, Motion::Right) != end {}
    while walk(&mut screen, &mut document, Motion::WordLeft) != Position::new(vec![0], 0) {}
}

#[test]
fn line_ends_stay_on_their_line() {
    let mut document = long(1);
    let mut screen = Screen::new(&document);
    let top = screen.caret(&document).y;
    walk(&mut screen, &mut document, Motion::LineEnd);
    let end = screen.caret(&document);
    assert_eq!(end.y, top);
    assert!(end.x > TEXT_X + 450.0);
    walk(&mut screen, &mut document, Motion::LineStart);
    assert_eq!(document.selection().head.offset, 0);
    walk(&mut screen, &mut document, Motion::Down);
    walk(&mut screen, &mut document, Motion::LineStart);
    assert!((screen.caret(&document).y - top - 24.0).abs() < 0.1);
    assert_eq!(screen.caret(&document).x, TEXT_X);
}

#[test]
fn paging_keeps_the_caret_in_sight() {
    let mut document = long(60);
    let mut screen = Screen::new(&document);
    for _ in 0..6 {
        walk(&mut screen, &mut document, Motion::PageDown);
        let caret = screen.caret(&document);
        assert!(caret.y >= 0.0 && caret.bottom() <= HEIGHT as f32);
    }
    assert!(document.selection().head.path[0] > 12);
}

fn picture(attrs: Value) -> Document {
    let mut bytes = std::io::Cursor::new(Vec::new());
    image::RgbaImage::from_pixel(40, 20, image::Rgba([0, 200, 0, 255])).write_to(&mut bytes, image::ImageFormat::Png).unwrap();
    let source = format!("data:image/png;base64,{}", base64::Engine::encode(&base64::engine::general_purpose::STANDARD, bytes.into_inner()));
    let mut attrs = attrs;
    attrs["src"] = source.into();
    doc(json!([{"type": "paragraph", "content": [{"type": "image", "attrs": attrs}]}]))
}

#[test]
fn pictures_are_drawn_at_their_size_and_place() {
    let document = picture(json!({"width": 200, "align": "center"}));
    let mut screen = Screen::new(&document);
    screen.paint(&document);
    let green = |pixel: [u8; 3]| pixel == [0, 200, 0];
    assert!(screen.count(Rect::new(PAGE_X, TEXT_Y, 794.0, 200.0), green) >= 199 * 100);
    assert!(green(screen.pixel(PAGE_X + 397.0, TEXT_Y + 50.0)));
    assert!(!green(screen.pixel(PAGE_X + 296.0, TEXT_Y + 50.0)));
}

#[test]
fn a_broken_picture_gets_a_placeholder() {
    let document = doc(json!([{"type": "paragraph", "content": [{"type": "image", "attrs": {"src": "data:image/png;base64,AAAA"}}]}]));
    let mut screen = Screen::new(&document);
    screen.paint(&document);
    assert!(screen.count(Rect::new(TEXT_X, TEXT_Y, 120.0, 95.0), |pixel| pixel == [0xf1, 0xf3, 0xf6]) > 5000);
}

#[test]
fn selections_and_search_hits_are_washed() {
    let mut document = paragraphs(&["một hai ba"]);
    let mut screen = Screen::new(&document);
    let found = document.find(&Query { text: "hai".into(), ..Query::default() });
    screen.view.set_marks(found.clone(), None);
    screen.paint(&document);
    let line = Rect::new(TEXT_X, TEXT_Y, 100.0, 24.0);
    assert!(screen.count(line, |pixel| pixel == [0xfd, 0xe6, 0x8a]) > 300);
    screen.view.set_marks(Vec::new(), None);
    document.select(found[0].clone());
    screen.paint(&document);
    assert!(screen.count(line, |pixel| pixel[2] > pixel[0] && pixel[0] > 180 && pixel[0] < 220) > 300);
    assert_eq!(screen.view.selected_rects(&document, &mut screen.fonts, &found[0]).len(), 1);
}

#[test]
fn zoom_scales_the_page_and_keeps_the_middle() {
    let document = long(60);
    let mut screen = Screen::new(&document);
    screen.view.show_page(2);
    screen.view.set_zoom(2.0);
    screen.paint(&document);
    assert_eq!(screen.view.current_page(), 2);
    screen.view.set_zoom(100.0);
    assert_eq!(screen.view.zoom(), MAX_ZOOM);
}

#[test]
fn page_numbers_follow_the_settings() {
    let mut document = ready(&sample());
    let texts = |document: &Document, index| {
        let sheet = crate::sheet::Sheet::read(document.page());
        let lines = crate::margins::PageLines { page: document.page(), sheet: &sheet, title: "Mẫu.docx", pages: 3 };
        (lines.texts(index, true), lines.texts(index, false))
    };
    assert_eq!(texts(&document, 1), (["Trái".into(), "Giữa".into(), "Phải".into()], [String::new(), String::new(), "Trang 2 / 3".into()]));
    document.set_page("footer", &"\t{title} {page}".into());
    document.set_page("pageNumberPosition", &"bottom-center".into());
    document.set_page("pageNumberFormat", &"roman".into());
    assert_eq!(texts(&document, 1).1[1], "Mẫu 2  II");
    document.set_page("differentFirstPage", &true.into());
    assert_eq!(texts(&document, 0), Default::default());
}

#[test]
#[ignore = "timing, run in release"]
fn timing_of_a_long_document() {
    let mut document = long(200 * 6);
    let started = Instant::now();
    let mut screen = Screen::new(&document);
    println!("open {} pages: {:?}", screen.view.page_count(), started.elapsed());
    assert!(screen.view.page_count() >= 200);
    let middle = document.blocks().len() / 2;
    place(&mut document, &[middle], 10);
    screen.view.reveal(&document, &mut screen.fonts);
    screen.paint(&document);
    let (mut worst, mut total) = (0.0_f64, 0.0);
    for _ in 0..50 {
        let started = Instant::now();
        document.type_text("ữ");
        screen.view.reveal(&document, &mut screen.fonts);
        let took = started.elapsed().as_secs_f64() * 1000.0;
        (worst, total) = (worst.max(took), total + took);
    }
    println!("keystroke: mean {:.2} ms, worst {worst:.2} ms", total / 50.0);
    let started = Instant::now();
    screen.paint(&document);
    println!("paint one screen: {:?}", started.elapsed());
    screen.view.scroll_by(0.0, 5000.0);
    let started = Instant::now();
    screen.paint(&document);
    println!("paint an unseen screen: {:?}", started.elapsed());
    assert!(worst < 16.0);
}
