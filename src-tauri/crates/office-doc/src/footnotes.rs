use crate::paint::{Painter, RULE};
use crate::sheet::Sheet;
use crate::view::View;
use office_paint::{Color, Fonts, Rect, Rich, TextBlock, TextOptions, TextStyle};

const SIZE: f32 = 12.0;
const LINE: f32 = 1.35;
const LABEL_SCALE: f32 = 1.0 / 1.2;
const LABEL_LIFT: f32 = 4.0;
const LABEL_GAP: f32 = 3.0;
const LIST_PAD: f32 = 5.0;
const INK: Color = Color::rgb(0x47, 0x55, 0x69);
const MOST_OF_PAGE: f32 = 0.5;
const WIDEST_LABEL: &str = "88";
pub const RULE_ROOM: f32 = 17.0;

struct FootNote {
    label: TextBlock,
    text: TextBlock,
}

fn lay(fonts: &mut Fonts, sheet: &Sheet, (label, text): (&str, &str), scale: f32) -> FootNote {
    let style = TextStyle { family: sheet.text.family.clone(), size: SIZE, color: INK, ..TextStyle::default() };
    let small = TextStyle { size: SIZE * LABEL_SCALE, ..style.clone() };
    let options = TextOptions { line_height: Some(LINE), ..TextOptions::default() };
    let label = fonts.layout(label, &small, &[], options, scale);
    let options = TextOptions { width: Some(sheet.content_width()), ..options };
    let text = fonts.layout_rich(text, &style, &[], Rich { options, indent: label.width() + LABEL_GAP, ..Rich::default() }, scale);
    FootNote { label, text }
}

fn capped(sheet: &Sheet, height: f32) -> f32 {
    height.min((sheet.content_bottom() - sheet.top) * MOST_OF_PAGE)
}

pub fn note_height(fonts: &mut Fonts, sheet: &Sheet, text: &str, scale: f32) -> f32 {
    capped(sheet, lay(fonts, sheet, (WIDEST_LABEL, text), scale).text.height())
}

impl View {
    pub(crate) fn notes_of(&self, page: usize) -> Vec<(String, String)> {
        let end = self.places.partition_point(|place| place.page <= page);
        let start = self.places.partition_point(|place| place.page < page);
        self.places[start..end].iter().filter(|place| !place.repeated).flat_map(|place| {
            let slot = &self.slots[place.slot];
            let own = slot.notables.iter().filter(|notable| notable.at.0 == place.unit && place.lines.contains(&notable.at.1));
            own.filter_map(|notable| Some((slot.labels.word(&notable.path, notable.offset).to_owned(), notable.foot_note()?.word("text"))))
        }).collect()
    }

    pub(crate) fn paint_notes(&self, painter: &mut Painter, page: usize, (x, y): (f32, f32)) {
        let sheet = &self.sheet;
        let scale = painter.surface.scale();
        let notes: Vec<FootNote> = self.notes_of(page).iter().map(|(label, text)| lay(painter.fonts, sheet, (label, text), scale)).collect();
        if notes.is_empty() {
            return;
        }
        let total: f32 = notes.iter().map(|note| capped(sheet, note.text.height())).sum();
        let left = x + sheet.left_of(page);
        let mut top = y + sheet.content_bottom() - total;
        painter.surface.horizontal(left, top - LIST_PAD, sheet.content_width(), (scale.round() as i32).max(1), RULE);
        for note in &notes {
            let height = capped(sheet, note.text.height());
            painter.surface.push_clip(Rect::new(left, top - LIST_PAD, sheet.content_width(), height + LIST_PAD));
            painter.fonts.draw(painter.surface, &note.label, left, top - LABEL_LIFT + (SIZE - SIZE * LABEL_SCALE) * LINE);
            painter.fonts.draw(painter.surface, &note.text, left, top);
            painter.surface.pop_clip();
            top += height;
        }
    }
}
