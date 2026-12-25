use crate::node::Node;
use crate::units::{CellBox, Unit, UnitBody};
use office_paint::tiny_skia::Transform;
use office_paint::Rect;

pub const ENDLESS: f32 = 20_000.0;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Turned {
    pub clockwise: bool,
    pub offset: f32,
}

impl Turned {
    pub fn of(cell: &Node) -> Option<Self> {
        let direction = cell.word("textDirection")?;
        Some(Self { clockwise: direction != "vertical-lr", offset: 0.0 })
    }
}

#[derive(Clone, Copy, Debug)]
pub struct TurnedFrame {
    pub x: f64,
    pub y: f64,
    pub width: f32,
    pub height: f32,
    pub turn: Turned,
}

impl TurnedFrame {
    pub fn of(cell: &CellBox, (x, y): (f64, f64)) -> Option<Self> {
        cell.turn.map(|turn| Self { x: x + f64::from(cell.x), y, width: cell.width, height: cell.height, turn })
    }

    pub fn local(&self, x: f64, y: f64) -> (f64, f64) {
        let offset = f64::from(self.turn.offset);
        if self.turn.clockwise {
            (y - self.y - offset, self.x + f64::from(self.width) - x)
        } else {
            (self.y + f64::from(self.height) - offset - y, x - self.x)
        }
    }

    pub fn page(&self, (x, y, width, height): (f64, f64, f32, f32)) -> (f64, f64, f32, f32) {
        let offset = f64::from(self.turn.offset);
        if self.turn.clockwise {
            (self.x + f64::from(self.width - height) - y, self.y + offset + x, height, width)
        } else {
            (self.x + y, self.y + f64::from(self.height - width) - offset - x, height, width)
        }
    }

    pub fn transform(&self) -> Transform {
        let (x, y) = (self.x as f32, self.y as f32);
        if self.turn.clockwise {
            Transform::from_row(0.0, 1.0, -1.0, 0.0, x + self.width, y + self.turn.offset)
        } else {
            Transform::from_row(0.0, -1.0, 1.0, 0.0, x, y + self.height - self.turn.offset)
        }
    }

    pub fn area(&self) -> Rect {
        Rect::new(0.0, 0.0, self.height, self.width)
    }
}

pub fn widest(units: &[Unit]) -> f32 {
    units.iter().map(|unit| unit.x + across(unit).1).fold(0.0, f32::max)
}

pub fn across(unit: &Unit) -> (f32, f32) {
    match &unit.body {
        UnitBody::Text(text) => {
            let (least, most) = text.across();
            (least + 2.0 * text.pad.0, most + 2.0 * text.pad.0)
        }
        UnitBody::Row(row) => {
            let widest = |cell: &CellBox, pick: fn((f32, f32)) -> f32| cell.units.iter().map(|(_, unit)| pick(across(unit)) + 2.0 * unit.x).fold(0.0, f32::max);
            let sum = |pick: fn((f32, f32)) -> f32| row.cells.iter().map(|cell| widest(cell, pick)).sum();
            (sum(|size| size.0), sum(|size| size.1))
        }
        UnitBody::Card(card) => (0.0, card.art.width),
        UnitBody::Rule | UnitBody::PageBreak(_) => (0.0, 0.0),
    }
}
