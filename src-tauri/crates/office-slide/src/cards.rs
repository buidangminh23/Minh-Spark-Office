use crate::background::read_fill;
use crate::board::{polyline, Anchor, Board, Ink, MONO};
use crate::color::color;
use crate::element::Element;
use crate::fields::Fields;
use crate::icons::draw_icon;
use crate::layer::Shadow;
use office_paint::{Alignment, Color, Rect};

const NIGHT: Color = Color::rgb(15, 23, 42);
const SLATE: Color = Color::rgb(30, 41, 59);
const EDGE: Color = Color::rgb(51, 65, 85);
const SKY: Color = Color::rgb(56, 189, 248);
const MIST: Color = Color::rgb(148, 163, 184);
const GREY: Color = Color::rgb(100, 116, 139);
const PALE: Color = Color::rgb(226, 232, 240);
const SNOW: Color = Color::rgb(248, 250, 252);
const AZURE: Color = Color::rgb(0, 120, 212);
const ORANGE: Color = Color::rgb(216, 59, 1);
const RED: Color = Color::rgb(239, 68, 68);
const SAMPLE_CODE: &str = "// Minh Spark Code Snippet\nfunction presentationSuperpower() {\n  console.log(\"Ready to present!\");\n}";
const SAMPLE_FORMULA: &str = "f(x) = \\int_{-\\infty}^\\infty \\hat{f}(\\xi) e^{2\\pi i \\xi x} d\\xi";
const FORMULA: f32 = 20.0;
const LEAST_FORMULA: f32 = 8.0;
const OPTION_LIMIT: usize = 24;
const FONT_FALLBACK: &str = "Cambria Math, serif";
const URGENT: f64 = 30.0;

type Size = (f32, f32);

fn whole((width, height): Size) -> Rect {
    Rect::new(0.0, 0.0, width, height)
}

fn drop_shadow(down: f32, blur: f32, alpha: u8) -> Shadow {
    Shadow { across: 0.0, down, blur, color: Color::BLACK.with_alpha(alpha) }
}

fn badge(board: &mut Board, text: &str, ink: Ink, (x, y, back): (f32, f32, Color)) {
    let width = board.width_of(text, ink) + 12.0;
    board.round(Rect::new(x, y, width, ink.size * 1.4 + 4.0), 4.0, back);
    board.label(text, ink, Anchor::Start, (x + 6.0, y + ink.size * 1.2 + 1.0));
}

pub fn paint_code(element: &Element, board: &mut Board, size: Size) {
    let fields = &element.fields;
    let code = fields.text("codeContent").or_else(|| fields.text("text")).unwrap_or_else(|| SAMPLE_CODE.to_owned());
    let (area, header) = (whole(size), 30.0);
    board.shade(area, 8.0, drop_shadow(4.0, 16.0, 64));
    board.round(area, 8.0, NIGHT);
    board.clipped(Rect::new(0.0, 0.0, size.0, header), |board| board.round(area, 8.0, SLATE));
    board.line(&[(0.0, header), (size.0, header)], 1.0, EDGE);
    board.border(area, 8.0, (1.0, EDGE));
    let language = fields.text("codeLang").unwrap_or_else(|| "typescript".to_owned()).to_uppercase();
    badge(board, &language, Ink::new(11.0, SKY).bold(), (12.0, 5.0, SKY.with_alpha(38)));
    let title = fields.text("placeholder").unwrap_or_else(|| "Khối Mã Nguồn".to_owned());
    board.label(&title, Ink::new(12.0, MIST), Anchor::Middle, (size.0 / 2.0, 19.0));
    let inside = Rect::new(12.0, header + 12.0, (size.0 - 24.0).max(1.0), (size.1 - header - 24.0).max(1.0));
    board.clipped(inside, |board| {
        board.write(&code, Ink::new(13.0, SNOW).family(MONO), (Rect { width: f32::from(u16::MAX), ..inside }, Alignment::Start, 1.5));
    });
}

pub fn formula_of(element: &Element) -> String {
    element.fields.text("mathFormula").or_else(|| element.fields.text("text")).unwrap_or_else(|| SAMPLE_FORMULA.to_owned())
}

pub fn paint_formula(element: &Element, board: &mut Board, size: Size) {
    let (area, formula) = (whole(size), formula_of(element));
    board.shade(area, 8.0, drop_shadow(2.0, 8.0, 13));
    board.round(area, 8.0, Color::WHITE);
    board.border(area, 8.0, (1.0, PALE));
    let room = ((size.0 - 24.0).max(1.0), (size.1 - 48.0).max(1.0));
    let scale = board.surface.scale();
    let drawn = board.fonts.math(&formula, (FORMULA, NIGHT), scale);
    let share = drawn.as_ref().map_or(1.0, |block| (room.0 / block.width()).min(room.1 / block.height()).min(1.0));
    let fitted = if share < 1.0 { board.fonts.math(&formula, ((FORMULA * share).max(LEAST_FORMULA), NIGHT), scale) } else { drawn };
    let used = match &fitted {
        Some(block) => {
            let top = ((size.1 - block.height() - 20.0) / 2.0).max(4.0);
            board.fonts.draw_math(board.surface, block, (board.at.0 + (size.0 - block.width()) / 2.0, board.at.1 + top));
            top + block.height()
        }
        None => {
            let top = (size.1 / 2.0 - FORMULA * 1.2).max(12.0);
            top + board.write(&formula, Ink::new(FORMULA, NIGHT).family(FONT_FALLBACK), (Rect::new(12.0, top, room.0, room.1), Alignment::Center, 1.4))
        }
    };
    board.label("CÔNG THỨC TOÁN (LATEX)", Ink::new(10.0, GREY).bold(), Anchor::Middle, (size.0 / 2.0, used + 16.0));
}

pub fn paint_zoom(element: &Element, board: &mut Board, size: Size) {
    let area = whole(size);
    board.round(area, 8.0, SNOW);
    board.border(area, 8.0, (2.0, AZURE));
    let title = element.fields.text("zoomSlideTitle").unwrap_or_else(|| "Trang chiếu phóng to (Slide Zoom)".to_owned());
    draw_icon(board, "zoom-in", (24.0, size.0 / 2.0 - 12.0, size.1 / 2.0 - 23.0), (2.0, SLATE));
    board.label(&title, Ink::new(13.0, SLATE).bold(), Anchor::Middle, (size.0 / 2.0, size.1 / 2.0 + 18.0));
    let ink = Ink::new(10.0, Color::WHITE).bold();
    let width = board.width_of("Slide Zoom", ink) + 12.0;
    badge(board, "Slide Zoom", ink, (size.0 - width - 6.0, 6.0, AZURE));
}

pub fn paint_countdown(element: &Element, board: &mut Board, size: Size) {
    let data: Fields = element.fields.get("countdownData").unwrap_or_default();
    let area = whole(size);
    board.shade(area, 12.0, Shadow { color: SKY.with_alpha(64), ..drop_shadow(8.0, 30.0, 0) });
    if let Some(shade) = read_fill("linear-gradient(135deg, #0F172A 0%, #1E293B 100%)") {
        board.shaded(area, 12.0, &shade);
    }
    board.border(area, 12.0, (2.0, SKY));
    let has_data = element.fields.raw("countdownData").is_some();
    let remaining = data.number("remaining").unwrap_or(300.0).clamp(0.0, 1e6);
    let title = data.text("title").unwrap_or_else(|| if has_data { "Đồng hồ đếm ngược" } else { "Thảo luận nhóm: 05:00" }.to_owned());
    let (middle, top) = (size.0 / 2.0, (size.1 - 105.0) / 2.0);
    board.label(&title, Ink::new(13.0, MIST).bold(), Anchor::Middle, (middle, top + 14.0));
    let time = format!("{:02}:{:02}", (remaining / 60.0).floor(), (remaining % 60.0).floor());
    let ink = if remaining <= URGENT { RED } else { SKY };
    board.label(&time, Ink::new(38.0, ink).bold().family(MONO), Anchor::Middle, (middle, top + 60.0));
    let (button, back) = if data.flag("running") { ("Tạm dừng", RED) } else { ("Bắt đầu", Color::rgb(5, 150, 105)) };
    badge(board, button, Ink::new(11.0, Color::WHITE), (middle - 66.0, top + 82.0, back));
    badge(board, "Đặt lại", Ink::new(11.0, MIST), (middle + 12.0, top + 82.0, Color::WHITE.with_alpha(26)));
}

fn sample_options() -> Vec<(String, f64)> {
    [("Tối ưu hiệu năng offline", 45.0), ("Mở rộng tính năng thuyết trình", 72.0), ("Bảo mật dữ liệu tối đa", 31.0)].map(|(text, votes)| (text.to_owned(), votes)).to_vec()
}

fn poll_code(board: &mut Board, code: Rect) {
    board.round(Rect::new(code.x - 5.0, code.y - 5.0, 50.0, 64.0), 6.0, SNOW);
    board.round(code, 0.0, NIGHT);
    board.label("QR VOTE", Ink::new(9.0, Color::WHITE).bold(), Anchor::Middle, (code.x + 20.0, code.y + 23.0));
    board.label("Quét mã", Ink::new(9.0, GREY), Anchor::Middle, (code.x + 20.0, code.y + 51.0));
}

pub fn paint_poll(element: &Element, board: &mut Board, size: Size) {
    let data = element.fields.get::<Fields>("pollData");
    let area = whole(size);
    board.shade(area, 12.0, drop_shadow(8.0, 24.0, 26));
    board.round(area, 12.0, Color::WHITE);
    board.border(area, 12.0, (1.0, PALE));
    let question = data.as_ref().map_or_else(|| "Bình chọn trực tiếp: Định hướng phát triển?".to_owned(), |data| data.text("question").unwrap_or_default());
    let read = |data: &Fields| data.get::<Vec<Fields>>("options").unwrap_or_default().into_iter().take(OPTION_LIMIT).map(|option| (option.text("text").unwrap_or_default(), option.number("votes").unwrap_or(0.0))).collect();
    let options: Vec<(String, f64)> = data.as_ref().map_or_else(sample_options, read);
    let sum: f64 = options.iter().map(|(_, votes)| votes).sum();
    let total = if sum > 0.0 { sum } else { 1.0 };
    board.label("LIVE AUDIENCE POLL", Ink::new(11.0, ORANGE).bold(), Anchor::Start, (16.0, 28.0));
    let has_code = data.as_ref().is_none_or(|data| data.flag("qrCode"));
    let room = size.0 - 32.0 - if has_code { 60.0 } else { 0.0 };
    let used = board.write(&question, Ink::new(15.0, NIGHT).bold(), (Rect::new(16.0, 36.0, room.max(1.0), 0.0), Alignment::Start, 1.3));
    if has_code {
        poll_code(board, Rect::new(size.0 - 61.0, 21.0, 40.0, 40.0));
    }
    let top = 36.0 + used + 8.0;
    let block = options.len() as f32 * 44.0 - 8.0;
    let start = top + ((size.1 - 40.0 - top - block) / 2.0).max(0.0);
    for (index, (text, votes)) in options.iter().enumerate() {
        let row = Rect::new(16.0, start + index as f32 * 44.0, size.0 - 32.0, 36.0);
        poll_row(board, row, (text, *votes, (votes / total * 100.0).round() as f32));
    }
    board.label(&format!("Tổng số phiếu: {total}"), Ink::new(11.0, GREY), Anchor::Start, (16.0, size.1 - 18.0));
    board.label("Đang mở nhận bình chọn", Ink::new(11.0, Color::rgb(22, 163, 74)).bold(), Anchor::End, (size.0 - 16.0, size.1 - 18.0));
}

fn poll_row(board: &mut Board, row: Rect, (text, votes, share): (&str, f64, f32)) {
    board.round(row, 6.0, Color::rgb(241, 245, 249));
    if let Some(shade) = read_fill("linear-gradient(90deg, rgba(186,230,253,0.6) 0%, rgba(56,189,248,0.6) 100%)") {
        board.shaded(Rect { width: row.width * share / 100.0, ..row }, 6.0, &shade);
    }
    board.border(row, 6.0, (1.0, PALE));
    board.label(text, Ink::new(13.0, SLATE).bold(), Anchor::Start, (row.x + 13.0, row.y + 23.0));
    board.label(&format!("{share}% ({votes})"), Ink::new(13.0, Color::rgb(2, 132, 199)).bold(), Anchor::End, (row.right() - 13.0, row.y + 23.0));
}

pub fn video_radius(shape: Option<&str>) -> f32 {
    match shape {
        Some("oval") => f32::from(u16::MAX),
        Some("rounded") => 14.0,
        _ => 4.0,
    }
}

pub fn paint_video_marks(element: &Element, board: &mut Board, size: Size) {
    let data: Fields = element.fields.get("videoData").unwrap_or_default();
    let (x, y) = (size.0 / 2.0, size.1 / 2.0);
    let radius = (size.0.min(size.1) / 5.0).clamp(8.0, 30.0);
    board.dot((x, y), radius, NIGHT.with_alpha(204));
    if let Some(play) = polyline(&[(x - radius * 0.3, y - radius * 0.45), (x + radius * 0.5, y), (x - radius * 0.3, y + radius * 0.45)]) {
        board.fill(&play, Color::WHITE);
    }
    let text = format!("Video Studio • {}s - {}s", data.number("trimStart").unwrap_or(0.0), data.number("trimEnd").unwrap_or(60.0));
    badge(board, &text, Ink::new(11.0, SKY).bold(), (8.0, 8.0, NIGHT.with_alpha(204)));
}

pub fn paint_audio(element: &Element, board: &mut Board, size: Size) {
    let Some(data) = element.fields.get::<Fields>("audioData") else { return };
    let name = data.text("name").unwrap_or_else(|| "Âm thanh".to_owned());
    let ink = Ink::new(12.0, SLATE);
    let text = board.width_of(&name, ink);
    let left = ((size.0 - 32.0 - 22.0 - 16.0 - text) / 2.0).max(8.0);
    let middle = size.1 / 2.0;
    board.dot((left + 16.0, middle), 16.0, ORANGE);
    if let Some(play) = polyline(&[(left + 12.0, middle - 7.0), (left + 23.0, middle), (left + 12.0, middle + 7.0)]) {
        board.fill(&play, Color::WHITE);
    }
    draw_icon(board, "music", (22.0, left + 40.0, middle - 11.0), (2.0, ORANGE));
    board.clipped(Rect::new(0.0, 0.0, size.0 - 8.0, size.1), |board| board.label(&name, ink, Anchor::Start, (left + 70.0, middle + 4.0)));
}

pub fn size_text(size: f64) -> String {
    const STEP: f64 = 1024.0;
    match size {
        _ if size < STEP => format!("{size} B"),
        _ if size < STEP * STEP => format!("{:.1} KB", size / STEP),
        _ if size < STEP * STEP * STEP => format!("{:.1} MB", size / STEP / STEP),
        _ => format!("{:.1} GB", size / STEP / STEP / STEP),
    }
}

pub fn paint_object(element: &Element, board: &mut Board, size: Size) {
    let Some(data) = element.fields.get::<Fields>("objectData") else { return };
    let area = whole(size);
    board.round(area, 6.0, SNOW);
    board.border(area, 6.0, (1.0, Color::rgb(203, 213, 225)));
    let (middle, top) = (size.0 / 2.0, (size.1 - 82.0) / 2.0);
    draw_icon(board, "file", (34.0, middle - 17.0, top), (2.0, Color::rgb(37, 99, 235)));
    board.clipped(area, |board| {
        board.label(&data.text("name").unwrap_or_default(), Ink::new(12.0, SLATE), Anchor::Middle, (middle, top + 54.0));
        board.label(&size_text(data.number("size").unwrap_or(0.0)), Ink::new(11.0, GREY), Anchor::Middle, (middle, top + 77.0));
    });
}

pub fn paint_cameo(element: &Element, board: &mut Board, size: Size) {
    let fields = &element.fields;
    let shape = fields.get::<Fields>("cameoData").and_then(|data| data.text("shape"));
    let radius = match shape.as_deref() {
        Some("rounded") => size.0.min(size.1) * 0.16,
        Some("rect") => 4.0,
        _ => size.0.min(size.1) / 2.0,
    };
    let area = whole(size);
    board.round(area, radius, SLATE);
    let border = fields.number("strokeWidth").unwrap_or(3.0) as f32;
    let ink = fields.text("stroke").and_then(|text| color(&text)).unwrap_or(Color::WHITE);
    if border > 0.0 {
        board.border(area, radius, (border, ink));
    }
    let (x, y) = (size.0 / 2.0, size.1 / 2.0);
    let pale = Color::rgb(203, 213, 225);
    draw_icon(board, "camera-off", (28.0, x - 14.0, y - 24.0), (2.0, pale));
    board.label("Camera (Cameo)", Ink::new(12.0, pale), Anchor::Middle, (x, y + 22.0));
}
