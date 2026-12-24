use crate::color::color;
use crate::dates::{date_text, DEFAULT_DATE};
use crate::document::SLIDE_HEIGHT;
use crate::element::{Element, Kind};
use crate::fields::Fields;
use crate::links::{links_of, Link};
use crate::markers::Bullet;
use crate::typing::{TextAlign, VerticalAlign};
use chrono::Local;
use office_paint::{Alignment, Color, Fonts, Rect, Span, TextBlock, TextDetail, TextOptions, TextStyle};

const DEFAULT_FONT: &str = "Segoe UI, sans-serif";
const PLACEHOLDER: &str = "Bấm đúp để nhập văn bản";
const PLACEHOLDER_COLOR: Color = Color::rgb(148, 163, 184);
const TEXT_COLOR: Color = Color::rgb(30, 41, 59);
const LINK_COLOR: Color = Color::rgb(5, 99, 193);
const PADDING: f32 = 8.0;
const INDENT_STEP: f32 = 28.0;
const BULLET_ROOM: f32 = 26.0;
const MARKER_WIDTH: f32 = 16.0;
pub const INHERITED_LINE_HEIGHT: f32 = 1.5;
const NARROWEST: f32 = 1.0;

struct Defaults {
    size: f64,
    color: Color,
    weight: f32,
    line_height: f32,
    align: TextAlign,
    vertical: VerticalAlign,
}

const TEXT_DEFAULTS: Defaults = Defaults { size: 18.0, color: TEXT_COLOR, weight: 400.0, line_height: 1.4, align: TextAlign::Left, vertical: VerticalAlign::Top };
const SHAPE_DEFAULTS: Defaults = Defaults { size: 16.0, color: Color::WHITE, weight: 600.0, line_height: INHERITED_LINE_HEIGHT, align: TextAlign::Center, vertical: VerticalAlign::Middle };

pub struct Marker {
    pub block: TextBlock,
    pub x: f32,
    pub y: f32,
}

pub struct TextBody {
    pub block: TextBlock,
    pub x: f32,
    pub y: f32,
    pub text: String,
    pub markers: Vec<Marker>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Page {
    pub index: usize,
    pub width: f32,
    pub scale: f32,
}

fn defaults(element: &Element) -> &'static Defaults {
    if element.kind == Kind::Shape { &SHAPE_DEFAULTS } else { &TEXT_DEFAULTS }
}

pub fn weight(fields: &Fields, fallback: f32) -> f32 {
    match fields.text("fontWeight").as_deref() {
        Some("normal") => 400.0,
        Some("bold") => 700.0,
        Some(number) => number.parse().unwrap_or(fallback),
        None => fields.number("fontWeight").map_or(fallback, |number| number as f32),
    }
}

pub fn style_of(element: &Element) -> TextStyle {
    let (fields, defaults) = (&element.fields, defaults(element));
    let decoration = fields.text("textDecoration");
    TextStyle {
        family: fields.text("fontFamily").unwrap_or_else(|| DEFAULT_FONT.to_owned()),
        size: fields.number("fontSize").filter(|size| *size > 0.0).unwrap_or(defaults.size) as f32,
        bold: false,
        italic: fields.text("fontStyle").as_deref() == Some("italic"),
        underline: decoration.as_deref() == Some("underline"),
        strike: fields.flag("strikethrough") || decoration.as_deref() == Some("line-through"),
        color: fields.text("color").and_then(|text| color(&text)).unwrap_or(defaults.color),
    }
}

pub fn shown_text(element: &Element, slide_index: usize) -> String {
    match element.fields.text("field").as_deref() {
        Some("slide-number") => (slide_index + 1).to_string(),
        Some("date") => date_text(&Local::now(), element.fields.text("fieldFormat").as_deref().unwrap_or(DEFAULT_DATE)),
        _ => element.text(),
    }
}

pub fn text_align(element: &Element) -> TextAlign {
    TextAlign::read(element.fields.text("textAlign").as_deref()).unwrap_or(defaults(element).align)
}

pub fn vertical_align(element: &Element) -> VerticalAlign {
    VerticalAlign::read(element.fields.text("verticalAlign").as_deref()).unwrap_or(defaults(element).vertical)
}

fn text_box(element: &Element, width: f32, height: f32) -> Rect {
    let padding = element.fields.number("padding").filter(|_| element.kind == Kind::Text).map_or(PADDING, |padding| padding as f32);
    let insets = insets(element);
    let (left, top) = (width * insets[3] + padding, height * insets[0] + padding);
    let (right, bottom) = (width * insets[1] + padding, height * insets[2] + padding);
    Rect::new(left, top, (width - left - right).max(NARROWEST), height - top - bottom)
}

fn insets(element: &Element) -> [f32; 4] {
    let Some(geometry) = element.fields.get::<Fields>("geometry").filter(|_| element.kind == Kind::Shape) else { return [0.0; 4] };
    let Some(text) = geometry.get::<Fields>("text").filter(|_| geometry.text("shapeType") == element.shape_id()) else { return [0.0; 4] };
    let side = |key: &str| text.number(key).unwrap_or(0.0) as f32 / 100.0;
    let [mut top, mut right, mut bottom, mut left] = [side("top"), side("right"), side("bottom"), side("left")];
    if element.fields.flag("flipH") {
        std::mem::swap(&mut left, &mut right);
    }
    if element.fields.flag("flipV") {
        std::mem::swap(&mut top, &mut bottom);
    }
    [top, right, bottom, left]
}

pub fn line_starts(text: &str) -> impl Iterator<Item = (usize, &str)> {
    text.split('\n').scan(0, |at, line| {
        let start = *at;
        *at += line.len() + 1;
        Some((start, line))
    })
}

fn links(element: &Element, text: &str, base: &TextStyle) -> Vec<Span> {
    let span = |link: Link| {
        let color = link.fields.text("color").and_then(|text| color(&text)).unwrap_or(LINK_COLOR);
        let plain = link.fields.raw("underline").is_some_and(|raw| raw.get() == "false");
        Span { range: link.range, style: TextStyle { color, underline: !plain || base.underline, ..base.clone() } }
    };
    links_of(&element.fields, text).into_iter().map(span).collect()
}

struct Setting<'a> {
    style: &'a TextStyle,
    options: TextOptions,
    detail: TextDetail,
    scale: f32,
}

fn markers(element: &Element, fonts: &mut Fonts, body: &TextBody, setting: &Setting, left: f32) -> Vec<Marker> {
    let scale = setting.scale;
    let bullet = Bullet::read(element.fields.text("bulletStyle").as_deref());
    let format = element.fields.text("fieldFormat");
    let lines = line_starts(&body.text).filter(|(_, line)| !line.trim().is_empty());
    let place = |(index, (start, _)): (usize, (usize, &str))| {
        let options = TextOptions { width: None, align: Alignment::Start, ..setting.options };
        let block = fonts.layout_with(&bullet.marker(format.as_deref(), index as u32), setting.style, &[], options, setting.detail, scale);
        let line = body.block.layout().lines().find(|line| line.text_range().end > start)?;
        let baseline = |block: &TextBlock| block.layout().lines().next().map_or(0.0, |line| line.metrics().baseline);
        let y = body.y + (line.metrics().baseline - baseline(&block)) / scale;
        Some(Marker { x: left + MARKER_WIDTH - block.width(), y, block })
    };
    lines.enumerate().filter_map(place).collect()
}

pub fn alignment(align: TextAlign) -> Alignment {
    match align {
        TextAlign::Left => Alignment::Left,
        TextAlign::Center => Alignment::Center,
        TextAlign::Right => Alignment::Right,
        TextAlign::Justify => Alignment::Justify,
    }
}

impl TextBody {
    pub fn of(element: &Element, fonts: &mut Fonts, page: Page, editing: bool) -> Option<Self> {
        if !element.holds_text() {
            return None;
        }
        let mut text = shown_text(element, page.index);
        let mut style = style_of(element);
        if text.is_empty() && !editing {
            if element.kind != Kind::Text {
                return None;
            }
            text = element.fields.text("placeholder").unwrap_or_else(|| PLACEHOLDER.to_owned());
            (style.italic, style.color) = (true, PLACEHOLDER_COLOR);
        }
        Some(Self::laid_out(element, fonts, page, text, &style))
    }

    fn laid_out(element: &Element, fonts: &mut Fonts, page: Page, text: String, style: &TextStyle) -> Self {
        let (fields, defaults) = (&element.fields, defaults(element));
        let frame = element.frame();
        let area = text_box(element, frame.width as f32 / 100.0 * page.width, frame.height as f32 / 100.0 * SLIDE_HEIGHT);
        let indent = fields.number("indentLevel").unwrap_or(0.0) as f32 * INDENT_STEP;
        let bulleted = fields.flag("isBullet");
        let left = indent + if bulleted { BULLET_ROOM } else { 0.0 };
        let line_height = fields.number("lineHeight").filter(|height| *height > 0.0).map_or(defaults.line_height, |height| height as f32);
        let options = TextOptions { width: Some((area.width - left).max(NARROWEST)), align: alignment(text_align(element)), line_height: Some(line_height) };
        let detail = TextDetail { weight: Some(weight(fields, defaults.weight)), letter_spacing: fields.number("letterSpacing").unwrap_or(0.0) as f32 };
        let block = fonts.layout_with(&text, style, &links(element, &text, style), options, detail, page.scale);
        let slack = area.height - block.height();
        let y = area.y + match vertical_align(element) {
            VerticalAlign::Top => 0.0,
            VerticalAlign::Middle => slack / 2.0,
            VerticalAlign::Bottom => slack,
        };
        let mut body = Self { block, x: area.x + left, y, text, markers: Vec::new() };
        if bulleted {
            body.markers = markers(element, fonts, &body, &Setting { style, options, detail, scale: page.scale }, area.x + indent);
        }
        body
    }

    pub fn hard_lines(&self) -> Vec<Rect> {
        let scale = self.block.scale();
        let area = |(start, line): (usize, &str)| {
            let end = start + line.len();
            let lines = self.block.layout().lines().filter(|row| row.text_range().start < end.max(start + 1) && row.text_range().end > start);
            let rows = lines.map(|row| {
                let metrics = row.metrics();
                let (top, bottom) = (metrics.content_block_min_coord, metrics.content_block_max_coord);
                Rect::new(self.x + metrics.offset / scale, self.y + top / scale, metrics.advance / scale, (bottom - top) / scale)
            });
            rows.collect::<Vec<_>>()
        };
        line_starts(&self.text).filter(|(_, line)| !line.is_empty()).flat_map(area).collect()
    }
}
