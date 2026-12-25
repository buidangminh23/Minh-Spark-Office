use crate::inline::Picture;
use office_paint::{Color, Rect, TextBlock};
use std::sync::Arc;

pub enum Part {
    Text { block: TextBlock, x: f32, y: f32 },
    Fill { area: Rect, color: Color, radius: f32 },
    Frame { area: Rect, color: Color, radius: f32, width: f32 },
    Line { points: Vec<(f32, f32)>, width: f32, color: Color },
    Picture { picture: Arc<Picture>, area: Rect },
}

#[derive(Default)]
pub struct Art {
    pub width: f32,
    pub above: f32,
    pub below: f32,
    pub parts: Vec<Part>,
}

pub struct Placed {
    pub art: Art,
    pub x: f32,
    pub y: f32,
}
