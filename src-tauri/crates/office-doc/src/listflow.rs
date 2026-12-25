use crate::art::{Art, Part};
use crate::atomart::baseline;
use crate::flow::{Flow, Room};
use crate::ledger::ListLine;
use crate::node::{Kind, Node};
use crate::units::{Card, UnitBody};
use office_paint::{Color, Rect, Rich, TextOptions, TextStyle};

const MARGIN: f32 = 16.0;
const PAD: f32 = 13.0;
const LINE: f32 = 1.5;
const TITLE_AFTER: f32 = 8.0;
const TITLE_SPACING: f32 = 0.5;
const ROW_PAD: f32 = 2.0;
const STEP: f32 = 16.0;
const DEEP_SCALE: f32 = 0.95;
const EMPTY_SCALE: f32 = 0.9;
const GAP: f32 = 4.0;
const DOTS_LEAST: f32 = 16.0;
const NEAR_DOTS: f32 = 8.0;
const DOTS_LIFT: f32 = 3.0;
const MOST_TEXT: f32 = 0.9;
const COLUMN_GAP: f32 = 16.0;
const MOST_COLUMNS: f64 = 4.0;
const ACCENT: Color = Color::rgb(0x2b, 0x57, 0x9a);
const INK: Color = Color::rgb(0x1f, 0x24, 0x30);
const MUTED: Color = Color::rgb(0x64, 0x74, 0x8b);
const LEADER: Color = Color::rgb(0x94, 0xa3, 0xb8);
const VIDEO_FILL: Color = Color::rgb(0x0f, 0x17, 0x2a);
const VIDEO_MARGIN: f32 = 12.0;
const VIDEO_RATIO: f32 = 9.0 / 16.0;
const VIDEO_RADIUS: f32 = 6.0;
const PLAY: f32 = 22.0;

const TITLES: [(Kind, &str, &str); 6] = [
    (Kind::Contents, "MỤC LỤC", "Chưa có tiêu đề nào. Dùng kiểu Heading để mục lục tự cập nhật."),
    (Kind::Figures, "DANH MỤC HÌNH, BẢNG", "Chưa có nhãn hình hay bảng. Dùng Tham chiếu → Chèn nhãn."),
    (Kind::Sources, "TÀI LIỆU THAM KHẢO", "Chưa có trích dẫn nào. Dùng Tham chiếu → Chèn trích dẫn."),
    (Kind::Index, "CHỈ MỤC", "Chưa có mục nào. Bôi chọn từ rồi dùng Tham chiếu → Đánh dấu mục."),
    (Kind::EndNotes, "CHÚ THÍCH CUỐI", "Chưa có chú thích cuối."),
    (Kind::Authorities, "DANH MỤC VĂN BẢN VIỆN DẪN", "Chưa có văn bản nào. Bôi chọn tên văn bản rồi dùng Tham chiếu → Đánh dấu viện dẫn."),
];

pub(crate) fn title_of(node: &Node) -> Option<String> {
    let usual = TITLES.iter().find(|entry| entry.0 == node.kind).map_or("", |entry| entry.1);
    let shown = node.attrs.as_ref().and_then(|attrs| attrs.raw("showTitle")) != Some("false");
    shown.then(|| node.word("titleText").unwrap_or_else(|| usual.to_owned()))
}

struct RowLook {
    leader: String,
    to_edge: bool,
    contents: bool,
    grouped: bool,
}

impl RowLook {
    fn of(node: &Node) -> Self {
        let to_edge = node.attrs.as_ref().and_then(|attrs| attrs.raw("rightAlign")) != Some("false");
        Self { leader: node.word("leader").unwrap_or_else(|| "dots".to_owned()), to_edge, contents: node.kind == Kind::Contents, grouped: node.kind == Kind::Authorities }
    }

    fn style(&self, line: &ListLine, base: &TextStyle) -> (f32, TextStyle) {
        let bold = line.level == 1 && (self.contents || self.grouped);
        let indent = f32::from(line.level.clamp(1, 3) - 1) * STEP;
        let size = if line.level > 2 { base.size * DEEP_SCALE } else { base.size };
        (indent, TextStyle { size, bold, color: INK, ..base.clone() })
    }
}

fn leader(kind: &str, (from, to): (f32, f32), y: f32) -> Vec<Part> {
    let (dash, step) = match kind {
        "none" => return Vec::new(),
        "underline" => (to - from, f32::MAX),
        "dashes" => (3.0, 6.0),
        _ => (1.0, 2.0),
    };
    let mut parts = Vec::new();
    let mut x = from;
    while x < to {
        parts.push(Part::Fill { area: Rect::new(x, y, dash.min(to - x), 1.0), color: LEADER, radius: 0.0 });
        x += step;
    }
    parts
}

impl Flow<'_> {
    pub fn generated(&mut self, node: &Node, room: &Room) {
        let lines = self.tools.labels.lines(&self.path).to_vec();
        let empty = TITLES.iter().find(|entry| entry.0 == node.kind).map_or("", |entry| entry.2);
        self.margin(MARGIN);
        self.barrier(PAD);
        if let Some(title) = title_of(node) {
            self.list_title(&title, room);
        }
        if lines.is_empty() {
            let style = TextStyle { size: self.tools.sheet.text.size * EMPTY_SCALE, italic: true, color: MUTED, ..self.tools.sheet.text.clone() };
            let art = self.paragraph(empty, &style, room.width);
            self.card(room, art, None);
        }
        let look = RowLook::of(node);
        let columns = node.number("columns").map_or(1, |count| count.clamp(1.0, MOST_COLUMNS) as usize);
        if columns > 1 && !lines.is_empty() {
            self.in_columns(&lines, &look, room, columns);
        } else {
            for (index, line) in lines.iter().enumerate() {
                let art = self.row(line, &look, room.width);
                self.card(room, art, Some(index));
            }
        }
        self.barrier(PAD);
        self.margin(MARGIN);
    }

    fn card(&mut self, room: &Room, art: Art, line: Option<usize>) {
        let height = art.above + art.below;
        self.emit(room.x, room.width, height, UnitBody::Card(Card { art, line }));
    }

    fn paragraph(&mut self, text: &str, style: &TextStyle, width: f32) -> Art {
        let options = TextOptions { width: Some(width), line_height: Some(LINE), ..TextOptions::default() };
        let block = self.tools.fonts.layout(text, style, &[], options, self.tools.scale);
        Art { width, above: 0.0, below: block.height(), parts: vec![Part::Text { block: Box::new(block), x: 0.0, y: 0.0 }] }
    }

    fn list_title(&mut self, title: &str, room: &Room) {
        let style = TextStyle { bold: true, color: ACCENT, ..self.tools.sheet.text.clone() };
        let options = TextOptions { width: Some(room.width), line_height: Some(LINE), ..TextOptions::default() };
        let spacing = [(0..title.len(), TITLE_SPACING)];
        let block = self.tools.fonts.layout_rich(title, &style, &[], Rich { options, spacing: &spacing, ..Rich::default() }, self.tools.scale);
        let art = Art { width: room.width, above: 0.0, below: block.height() + TITLE_AFTER, parts: vec![Part::Text { block: Box::new(block), x: 0.0, y: 0.0 }] };
        self.card(room, art, None);
    }

    fn row(&mut self, line: &ListLine, look: &RowLook, width: f32) -> Art {
        let (indent, style) = look.style(line, &self.tools.sheet.text);
        let lead = if look.grouped && line.level == 1 { NEAR_DOTS } else { 0.0 };
        let room = (width - indent).max(1.0);
        let options = TextOptions { width: Some(if line.page.is_some() { room * MOST_TEXT } else { room }), line_height: Some(LINE), ..TextOptions::default() };
        let block = self.tools.fonts.layout(&line.text, &style, &[], options, self.tools.scale);
        let top = ROW_PAD + lead;
        let (tall, end) = (block.height(), indent + block.width());
        let base = top + baseline(&block);
        let mut parts = vec![Part::Text { block: Box::new(block), x: indent, y: top }];
        if let Some(page) = &line.page {
            let number = self.line_of(page, &style, LINE);
            let near = end + GAP + NEAR_DOTS + GAP;
            let x = if look.to_edge { (width - number.width()).max(end + 2.0 * GAP + DOTS_LEAST) } else { near };
            if look.to_edge {
                parts.extend(leader(&look.leader, (end + GAP, x - GAP), base - DOTS_LIFT));
            }
            parts.push(Part::Text { y: base - baseline(&number), block: Box::new(number), x });
        }
        Art { width, above: 0.0, below: top + tall + ROW_PAD, parts }
    }

    fn in_columns(&mut self, lines: &[ListLine], look: &RowLook, room: &Room, columns: usize) {
        let width = ((room.width - COLUMN_GAP * (columns - 1) as f32) / columns as f32).max(1.0);
        let rows: Vec<Art> = lines.iter().map(|line| self.row(line, look, width)).collect();
        let share = rows.iter().map(|row| row.below).sum::<f32>() / columns as f32;
        let (mut column, mut y, mut tallest) = (0, 0.0_f32, 0.0_f32);
        let mut parts = Vec::new();
        for row in rows {
            if y >= share && column + 1 < columns {
                (column, y) = (column + 1, 0.0);
            }
            let x = column as f32 * (width + COLUMN_GAP);
            parts.extend(row.parts.into_iter().map(|part| part.moved(x, y)));
            y += row.below;
            tallest = tallest.max(y);
        }
        self.card(room, Art { width: room.width, above: 0.0, below: tallest, parts }, None);
    }

    pub fn video(&mut self, node: &Node, room: &Room) {
        let percent = node.number("width").map_or(100.0, |width| width.clamp(1.0, 100.0)) as f32;
        let width = room.width * percent / 100.0;
        let height = width * VIDEO_RATIO;
        let left = (room.width - width) / 2.0;
        let (x, y) = (left + width / 2.0, height / 2.0);
        let style = TextStyle { size: 12.0, color: Color::WHITE, ..self.tools.sheet.text.clone() };
        let options = TextOptions { width: Some((width - 2.0 * PAD).max(1.0)), ..TextOptions::default() };
        let address = self.tools.fonts.layout(&node.word("url").unwrap_or_default(), &style, &[], options, self.tools.scale);
        let play = vec![(x - PLAY / 2.0, y - PLAY), (x + PLAY, y), (x - PLAY / 2.0, y + PLAY)];
        let parts = vec![
            Part::Fill { area: Rect::new(left, 0.0, width, height), color: VIDEO_FILL, radius: VIDEO_RADIUS },
            Part::Polygon { points: play, color: Color::WHITE },
            Part::Text { x: left + PAD, y: (height - address.height() - PAD).max(0.0), block: Box::new(address) },
        ];
        self.margin(VIDEO_MARGIN);
        self.card(room, Art { width: room.width, above: 0.0, below: height, parts }, None);
        self.margin(VIDEO_MARGIN);
    }
}
