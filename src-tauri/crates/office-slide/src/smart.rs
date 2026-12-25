use crate::board::{Board, Ink};
use crate::charts::BLUE;
use crate::color::color;
use crate::element::Element;
use crate::fields::Fields;
use crate::layer::Shadow;
use office_paint::{Alignment, Color, Rect};

const ITEM_LIMIT: usize = 64;
const PADDING: f32 = 10.0;
const GAP: f32 = 12.0;
const INSET: f32 = 14.0;
const RADIUS: f32 = 8.0;
const TITLE: f32 = 16.0;
const DETAIL: f32 = 13.0;
const LINE: f32 = 1.4;
const FAINT: Color = Color::WHITE.with_alpha(230);
const SHADOW: Shadow = Shadow { across: 0.0, down: 4.0, blur: 12.0, color: Color::BLACK.with_alpha(31) };

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SmartKind {
    Process,
    Cycle,
    Pyramid,
    List,
    Matrix,
}

impl SmartKind {
    pub const ALL: [(Self, &'static str, &'static str); 5] = [
        (Self::Process, "process", "Quy trình"),
        (Self::Cycle, "cycle", "Vòng tuần hoàn"),
        (Self::Pyramid, "pyramid", "Kim tự tháp"),
        (Self::List, "list", "Danh sách"),
        (Self::Matrix, "matrix", "Ma trận"),
    ];

    pub fn read(id: &str) -> Option<Self> {
        Self::ALL.iter().find(|(_, known, _)| *known == id).map(|(kind, ..)| *kind)
    }

    pub fn id(self) -> &'static str {
        Self::ALL.iter().find(|(kind, ..)| *kind == self).map_or("process", |(_, id, _)| id)
    }
}

pub fn smart_items(element: &Element) -> Vec<Fields> {
    let items: Vec<Fields> = element.fields.get("smartArtItems").unwrap_or_default();
    items.into_iter().take(ITEM_LIMIT).collect()
}

pub fn paint_smart(element: &Element, board: &mut Board, (width, height): (f32, f32)) {
    let items = smart_items(element);
    let count = items.len().max(1) as f32;
    let column = ((width - PADDING * 2.0 - GAP * (count - 1.0)) / count).max(1.0);
    for (index, item) in items.iter().enumerate() {
        let card = Rect::new(PADDING + index as f32 * (column + GAP), PADDING, column, (height - PADDING * 2.0).max(1.0));
        let fill = item.text("color").and_then(|text| color(&text)).unwrap_or(BLUE);
        board.shade(card, RADIUS, SHADOW);
        board.round(card, RADIUS, fill);
        let inside = Rect::new(card.x + INSET, card.y + INSET, (column - INSET * 2.0).max(1.0), 0.0);
        let title = item.text("title").unwrap_or_default();
        let used = board.write(&title, Ink::new(TITLE, Color::WHITE).bold(), (inside, Alignment::Start, LINE));
        let below = Rect { y: inside.y + used + 6.0, ..inside };
        board.write(&item.text("desc").unwrap_or_default(), Ink::new(DETAIL, FAINT), (below, Alignment::Start, LINE));
    }
}
