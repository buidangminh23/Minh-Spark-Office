use crate::address::{column_name, Area};
use crate::book::Sheet;
use crate::cell::{Cell, Value};
use crate::document::Document;
use crate::format::Tint;
use crate::layers::is_layered;
use crate::look::{text_style, Border, Horizontal, Look, Overflow, Vertical};
use crate::view::{TextKey, View, HEADER_HEIGHT, HEADER_WIDTH};
use office_paint::{Alignment, Color, Fonts, Rect, Span, Surface, TextBlock, TextOptions, TextStyle};
use serde_json::Value as Json;
use std::ops::RangeInclusive;
use std::sync::Arc;

const GRID: Color = Color::rgb(226, 229, 234);
const HEADER: Color = Color::rgb(246, 248, 250);
const HEADER_LINE: Color = Color::rgb(208, 213, 221);
const HEADER_INK: Color = Color::rgb(71, 84, 103);
const HEADER_PICKED: Color = Color::rgb(211, 236, 222);
const ACCENT: Color = Color::rgb(16, 124, 65);
const FREEZE_LINE: Color = Color::rgb(152, 162, 179);
const FILTER_EDGE: Color = Color::rgb(152, 162, 179);
const FILTER_ARROW: Color = Color::rgb(71, 84, 103);
const SHADE_ALPHA: u8 = 26;
const HEADER_TEXT: f32 = 12.0;
const HANDLE: f32 = 6.0;
const TOO_NARROW: &str = "#";
pub(crate) const PLAIN_TEXT_SIZE: f32 = 15.0;

struct Pane {
    clip: Rect,
    rows: RangeInclusive<u32>,
    columns: RangeInclusive<u32>,
}

struct Placed {
    row: u32,
    column: u32,
    rect: Rect,
    look: Arc<Look>,
    merged: bool,
}

pub struct Painter<'a, 'b> {
    pub document: &'a Document,
    pub fonts: &'a mut Fonts,
    pub surface: &'a mut Surface<'b>,
}

impl View {
    pub fn paint(&mut self, painter: &mut Painter) {
        let (width, height) = self.body();
        painter.surface.fill(Rect::new(0.0, 0.0, width, height), Color::WHITE);
        for pane in self.panes() {
            let clip = pane.clip;
            painter.surface.push_clip(clip);
            self.paint_pane(painter, &pane);
            self.paint_picked(painter, clip);
            painter.surface.pop_clip();
        }
        self.paint_headers(painter);
        self.paint_freeze(painter);
    }

    fn panes(&self) -> Vec<Pane> {
        let (width, height) = self.body();
        let (left, top) = self.frozen_size();
        let (split_x, split_y) = (HEADER_WIDTH + left as f32, HEADER_HEIGHT + top as f32);
        let mut bands_x = Vec::new();
        if self.frozen.1 > 0 {
            bands_x.push((HEADER_WIDTH, split_x.min(width), 0..=self.frozen.1 - 1));
        }
        bands_x.push((split_x, width, self.columns.at(left + self.scroll.0)..=self.columns.at(left + self.scroll.0 + f64::from(width - split_x))));
        let mut bands_y = Vec::new();
        if self.frozen.0 > 0 {
            bands_y.push((HEADER_HEIGHT, split_y.min(height), 0..=self.frozen.0 - 1));
        }
        bands_y.push((split_y, height, self.rows.at(top + self.scroll.1)..=self.rows.at(top + self.scroll.1 + f64::from(height - split_y))));
        bands_y
            .iter()
            .flat_map(|(top, bottom, rows)| bands_x.iter().map(move |(left, right, columns)| Pane { clip: Rect::new(*left, *top, right - left, bottom - top), rows: rows.clone(), columns: columns.clone() }))
            .filter(|pane| !pane.clip.is_empty())
            .collect()
    }

    fn paint_pane(&mut self, painter: &mut Painter, pane: &Pane) {
        let document = painter.document;
        let Ok(sheet) = document.sheet(&self.sheet) else { return };
        let bounds = Area::new(*pane.rows.start(), *pane.columns.start(), *pane.rows.end(), *pane.columns.end());
        if sheet.gridlines {
            self.paint_grid(painter, pane);
        }
        let cells = self.placed(document, sheet, bounds);
        for cell in &cells {
            if let Some(color) = cell.look.background.or(cell.merged.then_some(Color::WHITE)) {
                painter.surface.fill(cell.rect, color);
                if cell.merged && cell.look.background.is_none() && sheet.gridlines {
                    painter.surface.frame(cell.rect, 1, GRID);
                }
            }
        }
        let mut texts = Vec::new();
        for cell in &cells {
            texts.extend(self.placed_text(painter, sheet, cell));
        }
        self.outside_texts(painter, sheet, bounds, &mut texts);
        for text in &texts {
            if let Some(blank) = text.erases {
                painter.surface.fill(blank, Color::WHITE);
            }
        }
        self.paint_borders(painter, sheet, bounds);
        for text in texts {
            painter.surface.push_clip(text.clip);
            painter.fonts.draw(painter.surface, &text.block, text.x, text.y);
            painter.surface.pop_clip();
        }
        if let Some(filter) = self.filter.filter(|filter| pane.rows.contains(&filter.top)) {
            for column in pane.columns.clone() {
                self.filter_button(filter.top, column).into_iter().for_each(|button| paint_filter_button(painter.surface, button));
            }
        }
    }

    fn paint_grid(&self, painter: &mut Painter, pane: &Pane) {
        let clip = pane.clip;
        let right = (self.column_x(*pane.columns.end()) + self.columns.size(*pane.columns.end()) as f32).min(clip.right());
        let bottom = (self.row_y(*pane.rows.end()) + self.rows.size(*pane.rows.end()) as f32).min(clip.bottom());
        for column in pane.columns.clone().filter(|&column| self.columns.size(column) > 0.0) {
            painter.surface.vertical(self.column_x(column) + self.columns.size(column) as f32, clip.y, bottom - clip.y, 1, GRID);
        }
        for row in pane.rows.clone().filter(|&row| self.rows.size(row) > 0.0) {
            painter.surface.horizontal(clip.x, self.row_y(row) + self.rows.size(row) as f32, right - clip.x, 1, GRID);
        }
    }

    fn placed(&mut self, document: &Document, sheet: &Sheet, bounds: Area) -> Vec<Placed> {
        let mut placed = Vec::new();
        for merge in sheet.merges.iter().filter(|merge| merge.touches(&bounds)) {
            let look = self.look(document, merge.top, merge.left);
            placed.push(Placed { row: merge.top, column: merge.left, rect: self.area_rect(*merge), look, merged: true });
        }
        let merges: Vec<Area> = sheet.merges.iter().copied().filter(|merge| merge.touches(&bounds)).collect();
        for (row, column) in bounds.cells() {
            let styled = sheet.cell(row, column).is_some() || is_layered(sheet, row, column);
            let spilled = !styled && !document.value_at(&self.sheet, row, column).is_empty();
            if !(styled || spilled) || self.rows.size(row) == 0.0 || self.columns.size(column) == 0.0 || merges.iter().any(|merge| merge.contains(row, column)) {
                continue;
            }
            let look = self.look(document, row, column);
            placed.push(Placed { row, column, rect: self.area_rect(Area::cell(row, column)), look, merged: false });
        }
        placed
    }

    fn outside_texts(&mut self, painter: &mut Painter, sheet: &Sheet, bounds: Area, texts: &mut Vec<DrawnText>) {
        if bounds.left == 0 {
            return;
        }
        for (&row, cells) in sheet.cells.range(bounds.top..=bounds.bottom) {
            if self.rows.size(row) == 0.0 {
                continue;
            }
            let filled = |(_, cell): &(&u32, &Cell)| !cell.value.is_empty();
            let sides = [cells.range(..bounds.left).rev().find(filled), cells.range(bounds.right + 1..).find(filled)];
            for (&column, _) in sides.into_iter().flatten() {
                if sheet.merge_at(row, column).is_some() || self.columns.size(column) == 0.0 {
                    continue;
                }
                let look = self.look(painter.document, row, column);
                let cell = Placed { row, column, rect: self.area_rect(Area::cell(row, column)), look, merged: false };
                texts.extend(self.placed_text(painter, sheet, &cell).filter(|text| text.erases.is_some()));
            }
        }
    }

    fn placed_text(&mut self, painter: &mut Painter, sheet: &Sheet, cell: &Placed) -> Option<DrawnText> {
        let value = painter.document.value_at(&self.sheet, cell.row, cell.column);
        if value.is_empty() {
            return None;
        }
        let shown = painter.document.shown_at(&self.sheet, cell.row, cell.column);
        let look = &cell.look;
        let room = (cell.rect.width - look.padding.left - look.padding.right).max(1.0);
        let is_text = matches!(value, Value::Text(_));
        let wraps = is_text && (look.overflow == Overflow::Wrap || shown.text.contains('\n'));
        let align = horizontal(look.horizontal, &value);
        let source = sheet.cell(cell.row, cell.column);
        let mut request = Request { text: shown.text.into(), look: look.clone(), width: wraps.then_some(room), align, tint: shown.tint, rich: source.and_then(Cell::rich_text) };
        let mut block = self.block(painter, &request);
        if !is_text && block.width() > room + 0.5 {
            let sign = self.block(painter, &Request { text: TOO_NARROW.into(), rich: None, ..request.clone() }).width().max(1.0);
            request = Request { text: TOO_NARROW.repeat((room / sign).max(1.0) as usize).into(), rich: None, ..request };
            block = self.block(painter, &request);
        }
        let inner = cell.rect.x + look.padding.left;
        let x = match (request.width.is_some(), align) {
            (true, _) | (false, Horizontal::Left | Horizontal::Justify | Horizontal::Automatic) => inner,
            (false, Horizontal::Center) => inner + (room - block.width()) / 2.0,
            (false, Horizontal::Right) => inner + room - block.width(),
        };
        let free = (cell.rect.height - look.padding.top - look.padding.bottom - block.height()).max(0.0);
        let y = cell.rect.y + look.padding.top + match look.vertical {
            Vertical::Top => 0.0,
            Vertical::Middle => free / 2.0,
            Vertical::Bottom => free,
        };
        let spills = is_text && !wraps && !cell.merged && look.overflow == Overflow::Spill && block.width() > room;
        let clip = if spills { self.spill_room(painter.document, cell, x, x + block.width()) } else { cell.rect };
        let erases = (clip.width > cell.rect.width).then(|| Rect::new(clip.x + 1.0, clip.y + 1.0, clip.width - 2.0, clip.height - 2.0)).filter(|_| look.background.is_none());
        Some(DrawnText { block, x, y, clip, erases })
    }

    fn spill_room(&self, document: &Document, cell: &Placed, left: f32, right: f32) -> Rect {
        let mut room = cell.rect;
        let is_free = |column: u32| {
            let sheet = document.sheet(&self.sheet).ok();
            document.value_at(&self.sheet, cell.row, column).is_empty() && sheet.is_some_and(|sheet| sheet.merge_at(cell.row, column).is_none())
        };
        let mut column = cell.column;
        while room.right() < right && column + 1 < self.columns.count() && is_free(column + 1) {
            column += 1;
            room.width += self.columns.size(column) as f32;
        }
        let mut column = cell.column;
        while room.x > left && column > 0 && is_free(column - 1) {
            column -= 1;
            let width = self.columns.size(column) as f32;
            room.x -= width;
            room.width += width;
        }
        room
    }

    fn block(&mut self, painter: &mut Painter, request: &Request) -> Arc<TextBlock> {
        let scale = painter.surface.scale();
        let mut style = request.look.text.clone();
        if let Some(tint) = request.tint {
            style.color = tint_color(tint);
        }
        let align = match request.align {
            Horizontal::Center => Alignment::Center,
            Horizontal::Right => Alignment::Right,
            Horizontal::Justify => Alignment::Justify,
            _ => Alignment::Left,
        };
        let options = TextOptions { width: request.width, align, line_height: None };
        let fonts = &mut *painter.fonts;
        if let Some(rich) = request.rich {
            let spans = rich_spans(rich, &request.text, &style);
            return Arc::new(fonts.layout(&request.text, &style, &spans, options, scale));
        }
        let key = TextKey {
            text: request.text.clone(),
            style: Arc::as_ptr(&request.look) as usize,
            width: request.width.map_or(0, f32::to_bits),
            scale: scale.to_bits(),
            tint: request.tint.map_or(0, |tint| tint as u8 + 1),
        };
        self.cache.text(key, request.look.clone(), || fonts.layout(&request.text, &style, &[], options, scale))
    }

    fn paint_borders(&mut self, painter: &mut Painter, sheet: &Sheet, bounds: Area) {
        let around = Area::new(bounds.top.saturating_sub(1), bounds.left.saturating_sub(1), bounds.bottom + 1, bounds.right + 1);
        for row in around.top..=around.bottom {
            let cells = sheet.cells.get(&row);
            for column in around.left..=around.right {
                if !cells.is_some_and(|cells| cells.contains_key(&column)) && !is_layered(sheet, row, column) {
                    continue;
                }
                if row >= self.rows.count() || column >= self.columns.count() || self.rows.size(row) == 0.0 || self.columns.size(column) == 0.0 {
                    continue;
                }
                let borders = self.look(painter.document, row, column).borders;
                let rect = self.area_rect(Area::cell(row, column));
                let merge = sheet.merge_at(row, column).unwrap_or(Area::cell(row, column));
                let edges = [
                    (borders.top.filter(|_| row == merge.top), true, rect.x, rect.y),
                    (borders.bottom.filter(|_| row == merge.bottom), true, rect.x, rect.bottom()),
                    (borders.left.filter(|_| column == merge.left), false, rect.x, rect.y),
                    (borders.right.filter(|_| column == merge.right), false, rect.right(), rect.y),
                ];
                for (border, flat, x, y) in edges {
                    if let Some(border) = border {
                        draw_border(painter.surface, border, flat, x, y, if flat { rect.width } else { rect.height });
                    }
                }
                if (row, column) == (merge.top, merge.left) {
                    draw_diagonals(painter.surface, &borders, self.area_rect(merge));
                }
            }
        }
    }

    fn paint_picked(&self, painter: &mut Painter, clip: Rect) {
        let area = self.picked.area;
        let rect = self.area_rect(area);
        let (row, column) = self.picked.active;
        let merge = painter.document.sheet(&self.sheet).ok().and_then(|sheet| sheet.merge_at(row, column)).unwrap_or(Area::cell(row, column));
        let active = self.area_rect(merge);
        let shade = ACCENT.with_alpha(SHADE_ALPHA);
        if merge != area {
            painter.surface.fill(Rect::new(rect.x, rect.y, rect.width, active.y - rect.y), shade);
            painter.surface.fill(Rect::new(rect.x, active.bottom(), rect.width, rect.bottom() - active.bottom()), shade);
            painter.surface.fill(Rect::new(rect.x, active.y, active.x - rect.x, active.height), shade);
            painter.surface.fill(Rect::new(active.right(), active.y, rect.right() - active.right(), active.height), shade);
        }
        let thick = (2.0 * painter.surface.scale()).round() as i32;
        painter.surface.frame(rect, thick, ACCENT);
        let handle = Rect::new(rect.right() - HANDLE / 2.0, rect.bottom() - HANDLE / 2.0, HANDLE, HANDLE);
        painter.surface.fill(Rect::new(handle.x - 1.0, handle.y - 1.0, HANDLE + 2.0, HANDLE + 2.0), Color::WHITE);
        painter.surface.fill(handle, ACCENT);
        if let Some(filling) = self.filling {
            dashed_frame(painter.surface, self.area_rect(filling), clip);
        }
        if let Some((_, outlined)) = self.outlined.as_ref().filter(|(sheet, _)| *sheet == self.sheet) {
            dashed_frame(painter.surface, self.area_rect(*outlined), clip);
        }
    }

    fn paint_headers(&mut self, painter: &mut Painter) {
        let (width, height) = self.body();
        painter.surface.fill(Rect::new(0.0, 0.0, width, HEADER_HEIGHT), HEADER);
        painter.surface.fill(Rect::new(0.0, 0.0, HEADER_WIDTH, height), HEADER);
        let area = self.picked.area;
        for pane in self.panes() {
            if pane.clip.y <= HEADER_HEIGHT {
                painter.surface.push_clip(Rect::new(pane.clip.x, 0.0, pane.clip.width, HEADER_HEIGHT));
                for column in pane.columns.clone() {
                    if self.columns.size(column) == 0.0 {
                        continue;
                    }
                    let rect = Rect::new(self.column_x(column), 0.0, self.columns.size(column) as f32, HEADER_HEIGHT);
                    self.paint_header(painter, rect, column_name(column), (area.left..=area.right).contains(&column));
                    painter.surface.vertical(rect.right(), 0.0, HEADER_HEIGHT, 1, HEADER_LINE);
                }
                painter.surface.pop_clip();
            }
            if pane.clip.x <= HEADER_WIDTH {
                painter.surface.push_clip(Rect::new(0.0, pane.clip.y, HEADER_WIDTH, pane.clip.height));
                for row in pane.rows.clone() {
                    if self.rows.size(row) == 0.0 {
                        continue;
                    }
                    let rect = Rect::new(0.0, self.row_y(row), HEADER_WIDTH, self.rows.size(row) as f32);
                    self.paint_header(painter, rect, (row + 1).to_string(), (area.top..=area.bottom).contains(&row));
                    painter.surface.horizontal(0.0, rect.bottom(), HEADER_WIDTH, 1, HEADER_LINE);
                }
                painter.surface.pop_clip();
            }
        }
        painter.surface.horizontal(0.0, HEADER_HEIGHT, width, 1, HEADER_LINE);
        painter.surface.vertical(HEADER_WIDTH, 0.0, height, 1, HEADER_LINE);
    }

    fn paint_header(&mut self, painter: &mut Painter, rect: Rect, name: String, picked: bool) {
        if picked {
            painter.surface.fill(rect, HEADER_PICKED);
        }
        let style = TextStyle { size: HEADER_TEXT, color: if picked { ACCENT } else { HEADER_INK }, bold: picked, ..TextStyle::default() };
        let scale = painter.surface.scale();
        let key = TextKey { text: name.as_str().into(), style: usize::from(picked), width: 0, scale: scale.to_bits(), tint: 0 };
        let fonts = &mut *painter.fonts;
        let block = self.cache.plain_text(key, || fonts.layout(&name, &style, &[], TextOptions::default(), scale));
        painter.fonts.draw(painter.surface, &block, rect.x + (rect.width - block.width()) / 2.0, rect.y + (rect.height - block.height()) / 2.0);
    }

    fn paint_freeze(&self, painter: &mut Painter) {
        let (width, height) = self.body();
        let (left, top) = self.frozen_size();
        if self.frozen.0 > 0 {
            painter.surface.horizontal(0.0, HEADER_HEIGHT + top as f32, width, 1, FREEZE_LINE);
        }
        if self.frozen.1 > 0 {
            painter.surface.vertical(HEADER_WIDTH + left as f32, 0.0, height, 1, FREEZE_LINE);
        }
    }
}

struct DrawnText {
    block: Arc<TextBlock>,
    x: f32,
    y: f32,
    clip: Rect,
    erases: Option<Rect>,
}

#[derive(Clone)]
struct Request<'a> {
    text: Arc<str>,
    look: Arc<Look>,
    width: Option<f32>,
    align: Horizontal,
    tint: Option<Tint>,
    rich: Option<&'a Json>,
}

fn paint_filter_button(surface: &mut Surface, button: Rect) {
    const ARROW_ROWS: u8 = 4;
    surface.fill(button, Color::WHITE);
    surface.frame(button, 1, FILTER_EDGE);
    let middle = button.x + (button.width / 2.0).floor();
    let top = button.y + ((button.height - f32::from(ARROW_ROWS)) / 2.0).round();
    for line in 0..ARROW_ROWS {
        let half = f32::from(ARROW_ROWS - 1 - line);
        surface.fill(Rect::new(middle - half, top + f32::from(line), half * 2.0 + 1.0, 1.0), FILTER_ARROW);
    }
}

fn horizontal(chosen: Horizontal, value: &Value) -> Horizontal {
    match (chosen, value) {
        (Horizontal::Automatic, Value::Number(_)) => Horizontal::Right,
        (Horizontal::Automatic, Value::Boolean(_)) => Horizontal::Center,
        (Horizontal::Automatic, Value::Text(text)) if text.starts_with('#') && text.ends_with(['!', '?', 'A']) => Horizontal::Center,
        (Horizontal::Automatic, _) => Horizontal::Left,
        (chosen, _) => chosen,
    }
}

fn tint_color(tint: Tint) -> Color {
    match tint {
        Tint::Red => Color::rgb(255, 0, 0),
        Tint::Green => Color::rgb(0, 128, 0),
        Tint::Blue => Color::rgb(0, 0, 255),
        Tint::Yellow => Color::rgb(255, 192, 0),
        Tint::Magenta => Color::rgb(255, 0, 255),
        Tint::Cyan => Color::rgb(0, 176, 240),
        Tint::White => Color::WHITE,
        Tint::Black => Color::BLACK,
    }
}

fn rich_spans(rich: &Json, text: &str, base: &TextStyle) -> Vec<Span> {
    let bytes: Vec<usize> = text.char_indices().flat_map(|(index, letter)| std::iter::repeat_n(index, letter.len_utf16())).chain([text.len()]).collect();
    let at = |run: &Json, key: &str| run.get(key).and_then(Json::as_u64).map(|unit| bytes[(unit as usize).min(bytes.len() - 1)]);
    let runs = rich.get("body").and_then(|body| body.get("textRuns")).and_then(Json::as_array);
    runs.into_iter().flatten().filter_map(|run| Some(Span { range: at(run, "st")?..at(run, "ed")?, style: text_style(run.get("ts")?.as_object()?, base) })).collect()
}

fn dashes(kind: u8) -> &'static [f32] {
    match kind {
        2 | 3 => &[1.0, 2.0],
        4 | 9 => &[5.0, 3.0],
        5 | 10 | 12 => &[6.0, 2.0, 1.0, 2.0],
        6 | 11 => &[6.0, 2.0, 1.0, 2.0, 1.0, 2.0],
        _ => &[],
    }
}

fn draw_border(surface: &mut Surface, border: Border, flat: bool, x: f32, y: f32, length: f32) {
    let scale = surface.scale();
    let weight = match border.kind {
        8..=12 => 2.0,
        13 => 3.0,
        _ => 1.0,
    };
    let thickness = (weight * scale).round().max(1.0) as i32;
    let mut line = |x: f32, y: f32, length: f32| if flat { surface.horizontal(x, y, length, thickness, border.color) } else { surface.vertical(x, y, length, thickness, border.color) };
    if border.kind == 7 {
        let (dx, dy) = if flat { (0.0, 1.0) } else { (1.0, 0.0) };
        line(x - dx, y - dy, length);
        line(x + dx, y + dy, length);
        return;
    }
    let pattern = dashes(border.kind);
    if pattern.is_empty() {
        return line(x, y, length);
    }
    let mut position = 0.0;
    for (index, step) in pattern.iter().cycle().enumerate() {
        if position >= length {
            break;
        }
        if index % 2 == 0 {
            let part = step.min(length - position);
            if flat { line(x + position, y, part) } else { line(x, y + position, part) }
        }
        position += step;
    }
}

fn draw_diagonals(surface: &mut Surface, borders: &crate::look::Borders, rect: Rect) {
    for (border, from, to) in [(borders.falling, rect.y, rect.bottom()), (borders.rising, rect.bottom(), rect.y)] {
        let Some(border) = border else { continue };
        surface.push_clip(rect);
        surface.line((rect.x, from), (rect.right(), to), if border.kind >= 8 { 2.0 } else { 1.0 }, border.color);
        surface.pop_clip();
    }
}

fn dashed_frame(surface: &mut Surface, rect: Rect, clip: Rect) {
    let border = Border { kind: 9, color: ACCENT };
    let shown = Rect::new(rect.x.max(clip.x - HANDLE), rect.y.max(clip.y - HANDLE), 0.0, 0.0);
    let (width, height) = (rect.right().min(clip.right() + HANDLE) - shown.x, rect.bottom().min(clip.bottom() + HANDLE) - shown.y);
    for (flat, x, y, length) in [(true, shown.x, rect.y, width), (true, shown.x, rect.bottom(), width), (false, rect.x, shown.y, height), (false, rect.right(), shown.y, height)] {
        if length > 0.0 {
            draw_border(surface, border, flat, x, y, length);
        }
    }
}
