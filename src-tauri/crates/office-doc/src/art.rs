use crate::inline::Picture;
use office_paint::{Color, MathBlock, Rect, TextBlock};
use std::sync::Arc;

pub enum Part {
    Text { block: Box<TextBlock>, x: f32, y: f32 },
    Math { block: MathBlock, x: f32, y: f32 },
    Fill { area: Rect, color: Color, radius: f32 },
    Frame { area: Rect, color: Color, radius: f32, width: f32 },
    Line { points: Vec<(f32, f32)>, width: f32, color: Color },
    Polygon { points: Vec<(f32, f32)>, color: Color },
    Picture { picture: Arc<Picture>, area: Rect },
}

#[derive(Default)]
pub struct Art {
    pub width: f32,
    pub above: f32,
    pub below: f32,
    pub parts: Vec<Part>,
}

impl Part {
    pub fn moved(self, x: f32, y: f32) -> Self {
        let shift = |area: Rect| Rect::new(area.x + x, area.y + y, area.width, area.height);
        let all = |points: Vec<(f32, f32)>| points.into_iter().map(|point| (point.0 + x, point.1 + y)).collect();
        match self {
            Self::Text { block, x: left, y: top } => Self::Text { block, x: left + x, y: top + y },
            Self::Math { block, x: left, y: top } => Self::Math { block, x: left + x, y: top + y },
            Self::Fill { area, color, radius } => Self::Fill { area: shift(area), color, radius },
            Self::Frame { area, color, radius, width } => Self::Frame { area: shift(area), color, radius, width },
            Self::Line { points, width, color } => Self::Line { points: all(points), width, color },
            Self::Polygon { points, color } => Self::Polygon { points: all(points), color },
            Self::Picture { picture, area } => Self::Picture { picture, area: shift(area) },
        }
    }
}

pub struct Placed {
    pub art: Art,
    pub x: f32,
    pub y: f32,
}
