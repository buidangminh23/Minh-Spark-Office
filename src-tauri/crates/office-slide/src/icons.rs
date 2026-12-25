use crate::board::{round_stroke, Board};
use crate::color::color;
use crate::element::Element;
use crate::icon_table::{Icon, ICON_GROUPS, MARKS};
use crate::svg_path::read_path;
use office_paint::Color;

const VIEW: f32 = 24.0;
const WIDTH: f64 = 1.75;
const INK: Color = Color::rgb(30, 41, 59);
const FALLBACK: &str = "star";

pub fn icon(id: &str) -> Option<&'static Icon> {
    ICON_GROUPS.iter().flat_map(|group| group.icons).chain(&MARKS).find(|icon| icon.id == id)
}

pub fn draw_icon(board: &mut Board, id: &str, (size, x, y): (f32, f32, f32), (width, ink): (f32, Color)) {
    let Some(path) = icon(id).or_else(|| icon(FALLBACK)).and_then(|icon| read_path(icon.outline)) else { return };
    let (at, zoom) = (board.at, board.zoom);
    board.at = (at.0 + x * zoom, at.1 + y * zoom);
    board.zoom = zoom * size / VIEW;
    board.stroke(&path, &round_stroke(width), ink);
    (board.at, board.zoom) = (at, zoom);
}

pub fn paint_icon(element: &Element, board: &mut Board, (width, height): (f32, f32)) {
    let fields = &element.fields;
    let ink = fields.text("fill").or_else(|| fields.text("color")).and_then(|text| color(&text)).unwrap_or(INK);
    let stroke = fields.number("strokeWidth").filter(|width| *width != 0.0).map_or(WIDTH, |width| width.max(0.5));
    let size = width.min(height);
    let id = fields.text("iconName").unwrap_or_default();
    draw_icon(board, &id, (size, (width - size) / 2.0, (height - size) / 2.0), (stroke as f32, ink));
}
