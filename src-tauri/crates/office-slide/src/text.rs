use crate::color::color;
use crate::dates::{date_text, DEFAULT_DATE};
use crate::document::SLIDE_HEIGHT;
use crate::element::{Element, Kind};
use crate::fields::Fields;
use crate::markers::Bullet;
use crate::ranges::{amount, lines_of};
use crate::runs::{runs_of, Runs};
use crate::turn::{Direction, Turn};
use crate::typing::{TextAlign, VerticalAlign};
use chrono::Local;
use office_paint::{Alignment, Color, Flow, Fonts, Paragraph, Rect, Run, Stack, TextBlock, TextDetail, TextOptions, TextStyle};
use std::ops::Range;
use unicode_segmentation::UnicodeSegmentation;

const DEFAULT_FONT: &str = "Segoe UI, sans-serif";
const PLACEHOLDER: &str = "Bấm đúp để nhập văn bản";
const PLACEHOLDER_COLOR: Color = Color::rgb(148, 163, 184);
const TEXT_COLOR: Color = Color::rgb(30, 41, 59);
const PADDING: f32 = 8.0;
const INDENT_STEP: f32 = 28.0;
const BULLET_ROOM: f32 = 26.0;
const MARKER_WIDTH: f32 = 16.0;
pub const INHERITED_LINE_HEIGHT: f32 = 1.5;
const NARROWEST: f32 = 1.0;
const COLUMN_GAP: f32 = 24.0;
const MOST_COLUMNS: f64 = 16.0;
const UPRIGHT_STEP: f32 = 1.2;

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
    pub are_highlighted: bool,
    pub turn: Option<Turn>,
    highlights: Vec<(Range<usize>, Color)>,
    column: f32,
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

struct Setting<'a> {
    style: &'a TextStyle,
    detail: TextDetail,
    line_height: f32,
    scale: f32,
}

fn markers(element: &Element, fonts: &mut Fonts, body: &TextBody, setting: &Setting, lines: &[Option<Fields>]) -> Vec<Marker> {
    let scale = setting.scale;
    let bullet = Bullet::read(element.fields.text("bulletStyle").as_deref());
    let format = element.fields.text("fieldFormat");
    let filled = line_starts(&body.text).enumerate().filter(|(_, (_, line))| !line.trim().is_empty());
    let place = |(index, (at, (start, _))): (usize, (usize, (usize, &str)))| {
        let options = TextOptions { width: None, align: Alignment::Start, line_height: Some(setting.line_height) };
        let block = fonts.layout_with(&bullet.marker(format.as_deref(), index as u32), setting.style, &[], options, setting.detail, scale);
        let (row, line) = body.block.layout().lines().enumerate().find(|(_, line)| line.text_range().end > start)?;
        let baseline = |block: &TextBlock| block.layout().lines().next().map_or(0.0, |line| line.metrics().baseline);
        let y = body.y + (line.metrics().baseline - baseline(&block)) / scale + body.block.line_shift(row).1;
        let (own, left) = (lines[at].as_ref(), body.x + body.block.column_left(row));
        let indent = indent_of(element, own);
        let is_reversed = own.is_some_and(|line| line.flag("rtl"));
        let x = if is_reversed { left + body.column - indent - MARKER_WIDTH } else { left + indent + MARKER_WIDTH - block.width() };
        Some(Marker { x, y, block })
    };
    filled.enumerate().filter_map(place).collect()
}

fn indent_of(element: &Element, line: Option<&Fields>) -> f32 {
    let level = line.and_then(|line| amount(line, "indentLevel")).or_else(|| element.fields.number("indentLevel")).unwrap_or(0.0);
    level as f32 * INDENT_STEP
}

fn paragraph(element: &Element, line: Option<&Fields>, line_height: f32) -> Paragraph {
    let read = |key: &str| line.and_then(|line| amount(line, key)).map(|value| value as f32);
    let align = line.and_then(|line| TextAlign::read(line.text("textAlign").as_deref())).unwrap_or_else(|| text_align(element));
    let inset = indent_of(element, line) + if element.fields.flag("isBullet") { BULLET_ROOM } else { 0.0 };
    let (left, right) = if line.is_some_and(|line| line.flag("rtl")) { (0.0, inset) } else { (inset, 0.0) };
    Paragraph { align: alignment(align), line_height: read("lineHeight").unwrap_or(line_height), left, right, before: read("spaceBefore").unwrap_or(0.0), after: read("spaceAfter").unwrap_or(0.0) }
}

fn columns(fields: &Fields) -> usize {
    fields.number("textColumns").filter(|columns| *columns > 1.0).map_or(1, |columns| columns.min(MOST_COLUMNS) as usize)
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
    pub(crate) fn plain(block: TextBlock, (x, y): (f32, f32), text: String, column: f32) -> Self {
        Self { block, x, y, text, markers: Vec::new(), highlights: Vec::new(), are_highlighted: false, column, turn: None }
    }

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
        Some(Self::laid_out(element, fonts, page, text, &style, editing))
    }

    fn laid_out(element: &Element, fonts: &mut Fonts, page: Page, text: String, style: &TextStyle, editing: bool) -> Self {
        let (fields, defaults) = (&element.fields, defaults(element));
        let frame = element.frame();
        let area = text_box(element, frame.width as f32 / 100.0 * page.width, frame.height as f32 / 100.0 * SLIDE_HEIGHT);
        let direction = Direction::of(fields).filter(|direction| !editing || *direction != Direction::Stacked);
        let turn = direction.filter(|direction| *direction != Direction::Stacked).map(|direction| Turn { area, direction });
        let room = turn.map_or(area, |_| Rect::new(0.0, 0.0, area.height.max(NARROWEST), area.width));
        let lines = lines_of(fields, &text);
        let line_height = fields.number("lineHeight").filter(|height| *height > 0.0).map_or(defaults.line_height, |height| height as f32);
        let detail = TextDetail { weight: Some(weight(fields, defaults.weight)), letter_spacing: fields.number("letterSpacing").unwrap_or(0.0) as f32 };
        let Runs { shown, runs, highlights, are_highlighted } = runs_of(element, &text, (style, detail.weight.unwrap_or(defaults.weight)), &lines);
        let setting = Setting { style, detail, line_height, scale: page.scale };
        if direction == Some(Direction::Stacked) {
            let (block, x) = stacked(element, fonts, &setting, &Upright { text: &shown, runs: &runs, area });
            return Self { block, x, y: area.y, text, markers: Vec::new(), highlights: Vec::new(), are_highlighted, column: area.width, turn: None };
        }
        let paragraphs: Vec<Paragraph> = lines.iter().map(|line| paragraph(element, line.as_ref(), line_height)).collect();
        let count = columns(fields);
        let column = ((room.width - COLUMN_GAP * (count - 1) as f32) / count as f32).max(NARROWEST);
        let flow = Flow { text: &shown, base: style, detail, runs: &runs, paragraphs: &paragraphs, width: column };
        let block = fonts.flow(&flow, page.scale).into_columns(count, COLUMN_GAP, room.height);
        let vertical = if count > 1 { VerticalAlign::Top } else { vertical_align(element) };
        let y = room.y + (room.height - block.height()) * vertical.share();
        let mut body = Self { block, x: room.x, y, text, markers: Vec::new(), highlights, are_highlighted, column, turn };
        if fields.flag("isBullet") {
            body.markers = markers(element, fonts, &body, &setting, &lines);
        }
        body
    }

    pub fn hard_lines(&self) -> Vec<Rect> {
        let scale = self.block.scale();
        let area = |(start, line): (usize, &str)| {
            let end = start + line.len();
            let lines = self.block.layout().lines().enumerate().filter(|(_, row)| row.text_range().start < end.max(start + 1) && row.text_range().end > start);
            let rows = lines.map(|(index, row)| {
                let (metrics, shift) = (row.metrics(), self.block.line_shift(index));
                let (top, bottom) = (metrics.content_block_min_coord, metrics.content_block_max_coord);
                Rect::new(self.x + shift.0 + metrics.offset / scale, self.y + shift.1 + top / scale, metrics.advance / scale, (bottom - top) / scale)
            });
            rows.collect::<Vec<_>>()
        };
        line_starts(&self.text).filter(|(_, line)| !line.is_empty()).flat_map(area).collect()
    }

    pub fn highlighted(&self) -> impl Iterator<Item = (Rect, Color)> + '_ {
        let place = move |(range, color): &(Range<usize>, Color)| {
            let color = *color;
            self.block.spots(range.clone()).into_iter().map(move |spot| (Rect::new(self.x + spot.x, self.y + spot.y, spot.width, spot.height), color))
        };
        self.highlights.iter().flat_map(place)
    }

    pub fn placed(&self, spot: Rect) -> Rect {
        self.turn.map_or(spot, |turn| turn.placed(spot))
    }

    pub fn inside(&self, x: f32, y: f32) -> (f32, f32) {
        let (x, y) = self.turn.map_or((x, y), |turn| turn.inside(x, y));
        self.block.point(x - self.x, y - self.y)
    }
}

struct Upright<'a> {
    text: &'a str,
    runs: &'a [Run],
    area: Rect,
}

fn single_letters(text: &str) -> (String, Vec<(usize, usize)>, Vec<usize>, usize) {
    let (mut stack, mut places, mut starts, mut from) = (String::new(), Vec::new(), Vec::new(), 0);
    for line in text.split_inclusive('\n') {
        starts.push(places.len());
        for (at, letter) in line.trim_end_matches('\n').grapheme_indices(true) {
            places.push((from + at, stack.len()));
            stack.push_str(letter);
            stack.push('\n');
        }
        from += line.len();
    }
    stack.pop();
    let cells = places.len();
    (stack, places, starts, cells)
}

fn stacked(element: &Element, fonts: &mut Fonts, setting: &Setting, upright: &Upright) -> (TextBlock, f32) {
    let (text, places, starts, cells) = single_letters(upright.text);
    let place = |at: usize| places.partition_point(|(from, _)| *from < at);
    let moved = |run: &Run| {
        let (first, last) = (place(run.range.start), place(run.range.end));
        let start = places.get(first)?.1;
        Some(Run { range: start..places.get(last).map_or(text.len(), |place| place.1), ..run.clone() })
    };
    let runs: Vec<Run> = upright.runs.iter().filter_map(moved).collect();
    let paragraphs = vec![Paragraph { align: Alignment::Center, line_height: UPRIGHT_STEP, left: 0.0, right: 0.0, before: 0.0, after: 0.0 }; cells.max(1)];
    let largest = runs.iter().map(|run| run.style.size).fold(setting.style.size, f32::max);
    let flow = Flow { text: &text, base: setting.style, detail: setting.detail, runs: &runs, paragraphs: &paragraphs, width: largest * setting.line_height };
    let along = match text_align(element) {
        TextAlign::Center => 0.5,
        TextAlign::Right => 1.0,
        TextAlign::Left | TextAlign::Justify => 0.0,
    };
    let block = fonts.flow(&flow, setting.scale).into_stack(&Stack { starts: &starts, height: upright.area.height, along });
    let x = upright.area.x + (upright.area.width - block.width()) * (1.0 - vertical_align(element).share());
    (block, x)
}
