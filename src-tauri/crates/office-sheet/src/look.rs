use crate::book::Style;
use crate::document::flag;
use office_paint::{Color, TextStyle};
use serde_json::Value as Json;

const DEFAULT_POINTS: f64 = 11.0;
const PIXELS_PER_POINT: f64 = 96.0 / 72.0;
const SCRIPT_SCALE: f64 = 0.6;
const SIDE_PADDING: f32 = 3.0;
const EDGE_PADDING: f32 = 2.0;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Horizontal {
    #[default]
    Automatic,
    Left,
    Center,
    Right,
    Justify,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Vertical {
    Top,
    Middle,
    #[default]
    Bottom,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Overflow {
    #[default]
    Spill,
    Clip,
    Wrap,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Border {
    pub kind: u8,
    pub color: Color,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Borders {
    pub top: Option<Border>,
    pub bottom: Option<Border>,
    pub left: Option<Border>,
    pub right: Option<Border>,
    pub falling: Option<Border>,
    pub rising: Option<Border>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Padding {
    pub top: f32,
    pub bottom: f32,
    pub left: f32,
    pub right: f32,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Look {
    pub text: TextStyle,
    pub background: Option<Color>,
    pub horizontal: Horizontal,
    pub vertical: Vertical,
    pub overflow: Overflow,
    pub borders: Borders,
    pub padding: Padding,
}

fn color(style: &Style, key: &str) -> Option<Color> {
    Color::parse(style.get(key)?.get("rgb")?.as_str()?)
}

fn border(borders: &Json, key: &str) -> Option<Border> {
    let border = borders.get(key)?;
    let kind = border.get("s")?.as_u64().and_then(|kind| u8::try_from(kind).ok()).filter(|&kind| kind > 0)?;
    let color = border.get("cl").and_then(|color| color.get("rgb")).and_then(Json::as_str).and_then(Color::parse).unwrap_or(Color::BLACK);
    Some(Border { kind, color })
}

pub fn text_style(style: &Style, base: &TextStyle) -> TextStyle {
    let points = style.get("fs").and_then(Json::as_f64).filter(|size| *size > 0.0);
    let has = |key: &str, inherited: bool| if style.contains_key(key) { flag(Some(style), key) } else { inherited };
    let mut size = points.map_or(base.size, |points| (points * PIXELS_PER_POINT) as f32);
    if matches!(style.get("va").and_then(Json::as_u64), Some(2 | 3)) {
        size *= SCRIPT_SCALE as f32;
    }
    TextStyle {
        family: style.get("ff").and_then(Json::as_str).map_or_else(|| base.family.clone(), str::to_owned),
        size,
        bold: has("bl", base.bold),
        italic: has("it", base.italic),
        underline: has("ul", base.underline),
        strike: has("st", base.strike),
        color: color(style, "cl").unwrap_or(base.color),
    }
}

impl Look {
    pub fn of(style: &Style) -> Self {
        let base = TextStyle { size: (DEFAULT_POINTS * PIXELS_PER_POINT) as f32, ..TextStyle::default() };
        let number = |key: &str| style.get(key).and_then(Json::as_u64);
        let padding = |key: &str, default: f32| style.get("pd").and_then(|padding| padding.get(key)).and_then(Json::as_f64).map_or(default, |size| size as f32);
        let borders = style.get("bd").map(|borders| Borders {
            top: border(borders, "t"),
            bottom: border(borders, "b"),
            left: border(borders, "l"),
            right: border(borders, "r"),
            falling: border(borders, "tl_br"),
            rising: border(borders, "bl_tr"),
        });
        Self {
            text: text_style(style, &base),
            background: color(style, "bg").filter(|color| color.alpha > 0),
            horizontal: match number("ht") {
                Some(1) => Horizontal::Left,
                Some(2) => Horizontal::Center,
                Some(3) => Horizontal::Right,
                Some(4..=6) => Horizontal::Justify,
                _ => Horizontal::Automatic,
            },
            vertical: match number("vt") {
                Some(1) => Vertical::Top,
                Some(2) => Vertical::Middle,
                _ => Vertical::Bottom,
            },
            overflow: match number("tb") {
                Some(2) => Overflow::Clip,
                Some(3) => Overflow::Wrap,
                _ => Overflow::Spill,
            },
            borders: borders.unwrap_or_default(),
            padding: Padding { top: padding("t", EDGE_PADDING), bottom: padding("b", EDGE_PADDING), left: padding("l", SIDE_PADDING), right: padding("r", SIDE_PADDING) },
        }
    }
}
