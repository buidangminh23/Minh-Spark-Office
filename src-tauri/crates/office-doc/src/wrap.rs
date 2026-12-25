use crate::trim::{Cut, Dress};
use crate::fields::Fields;
use crate::floats::Side;
use crate::flow::Flow;
use crate::inline::Picture;
use crate::units::{Afloat, Layer, TextUnit};
use office_paint::Rect;
use std::ops::Range;
use std::sync::Arc;

pub const IMAGE_MARGIN: f32 = 4.0;
const LEFT_AROUND: [f32; 4] = [4.0, 16.0, 8.0, 0.0];
const RIGHT_AROUND: [f32; 4] = [4.0, 0.0, 8.0, 16.0];

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Wrap {
    Line,
    Side { right: bool, around: [f32; 4] },
    Band { above: f32, below: f32, left: f32 },
    Over { behind: bool, shift: (f32, f32), column: bool },
    Hidden,
}

fn usual_gap(wrap: &str) -> f32 {
    match wrap {
        "square" => 12.0,
        "tight" => 4.0,
        "topBottom" => 8.0,
        _ => 0.0,
    }
}

impl Wrap {
    pub fn of(attrs: &Fields) -> Self {
        if attrs.flag("hidden") {
            return Self::Hidden;
        }
        let align = attrs.text("align").unwrap_or_default();
        let wrap = attrs.text("wrap").filter(|wrap| !wrap.is_empty() && wrap != "inline");
        let Some(wrap) = wrap else {
            return match align.as_str() {
                "left" => Self::Side { right: false, around: LEFT_AROUND },
                "right" => Self::Side { right: true, around: RIGHT_AROUND },
                _ => Self::Line,
            };
        };
        let number = |key: &str| attrs.number(key).unwrap_or(0.0) as f32;
        let (x, y) = (number("offsetX"), number("offsetY"));
        let gap = attrs.number("wrapGap").filter(|gap| *gap != 0.0).map_or_else(|| usual_gap(&wrap), |gap| gap as f32);
        match wrap.as_str() {
            "front" | "behind" => Self::Over { behind: wrap == "behind", shift: (x, y), column: attrs.text("position").as_deref() == Some("column") },
            "topBottom" => Self::Band { above: gap + y, below: gap, left: x },
            _ if align == "right" => Self::Side { right: true, around: [y, -x, gap, gap] },
            _ => Self::Side { right: false, around: [y, gap, gap, x] },
        }
    }

    pub fn is_in_line(self) -> bool {
        matches!(self, Self::Line | Self::Band { .. })
    }
}

fn length(attrs: &Fields, key: &str, around: f32) -> Option<f32> {
    match attrs.text(key) {
        Some(text) => crate::look::pixels(&text, around),
        None => attrs.number(key).map(|size| size as f32),
    }.filter(|size| *size > 0.0)
}

impl Flow<'_> {
    pub fn picture_size(&mut self, picture: &Arc<Picture>, room: f32) -> (f32, f32) {
        let attrs = &picture.attrs;
        let dress = Dress::of(attrs, self.tools.sheet.effect);
        let [top, right, bottom, left] = dress.insets();
        let (natural_width, natural_height) = self.tools.pictures.natural(picture);
        let width = length(attrs, "width", room);
        let height = length(attrs, "height", room).filter(|_| attrs.text("height").is_none_or(|text| !text.ends_with('%')));
        if let (Some(width), Some(height)) = (width, height) {
            let shown = width.min(room);
            return (shown, height * shown / width);
        }
        let ratio = if dress.cut == Cut::Oval { 1.0 } else { natural_height / natural_width };
        let wanted = width.or_else(|| height.map(|height| (height - top - bottom).max(1.0) / ratio + left + right)).unwrap_or(natural_width + left + right);
        let width = wanted.min(room);
        (width, (width - left - right).max(1.0) * ratio + top + bottom)
    }

    pub fn hang(&mut self, unit: &mut TextUnit, (range, picture): (Range<usize>, &Arc<Picture>), at: (f32, f32)) {
        let (left, room, top) = self.seat;
        let (x, y) = at;
        let pad = unit.pad.0;
        let mut put = |layer, x, y, (width, height)| unit.floats.push(Afloat { range: range.clone(), line: 0, picture: picture.clone(), area: Rect::new(x, y, width, height), layer });
        match Wrap::of(&picture.attrs) {
            Wrap::Side { right, around } => {
                let size = self.picture_size(picture, room);
                let spare = Dress::of(&picture.attrs, self.tools.sheet.effect).spare * room;
                let side = Side { right, width: size.0, height: size.1 + spare, around };
                let (x, down) = self.settle(side, (left, room), top + y);
                put(Layer::Side, x - left + pad, down - top, size);
                self.around = crate::floats::shapes(&self.floats, (left, room), top);
            }
            Wrap::Over { behind, shift, column } => {
                let size = self.picture_size(picture, room);
                let (x, y) = if column { (0.0, 0.0) } else { (x, y) };
                put(if behind { Layer::Behind } else { Layer::Front }, x + shift.0, y + shift.1, size);
            }
            Wrap::Line | Wrap::Band { .. } | Wrap::Hidden => {}
        }
    }
}
