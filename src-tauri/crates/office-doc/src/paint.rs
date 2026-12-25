use crate::breaks::BreakKind;
use crate::document::{Document, Selection};
use crate::trim::Effect;
use crate::flow::QUOTE_BAR;
use crate::look::Border;
use crate::margins::PageLines;
use crate::paginate::Place;
use crate::picturebox::depth_of;
use crate::pictures::Pictures;
use crate::sheet::{PageBorder, Sheet};
use crate::tree::{self, Path, Position};
use crate::units::{CellBox, Layer, RowUnit, Unit, UnitBody};
use crate::viewmode::ViewMode;
use crate::view::{View, PAGE_GAP};
use office_paint::tiny_skia::{Stroke, Transform};
use office_paint::{Alignment, Color, Fonts, Rect, Surface, TextOptions, TextStyle};
use std::collections::BTreeSet;
use std::ops::Range;

const DRAFT_EDGE: Color = Color::rgb(0xd5, 0xda, 0xe4);
const CANVAS: Color = Color::rgb(0xe9, 0xed, 0xf3);
const SHADOW: Color = Color::rgb(15, 23, 42);
const SHADOW_RINGS: u8 = 6;
pub(crate) const SELECTED: Color = Color::rgb(0x2b, 0x57, 0x9a).with_alpha(64);
const QUOTE_FILL: Color = Color::rgb(0xf7, 0xf9, 0xfd);
const QUOTE_INK: Color = Color::rgb(0x2b, 0x57, 0x9a);
pub(crate) const RULE: Color = Color::rgb(0xc8, 0xce, 0xd8);
const BREAK_LINE: Color = Color::rgb(0x9a, 0xa6, 0xbc);
const BREAK_INK: Color = Color::rgb(0x7d, 0x88, 0x9b);
const SECTION_LINE: Color = Color::rgb(0xb6, 0xc0, 0xcf);
const SECTION_LABEL_SIZE: f32 = 9.0;
const SECTION_DASH: f32 = 3.0;
const COLUMN_LINE: Color = Color::rgb(0xe1, 0xe5, 0xee);
const BREAK_LABEL_SIZE: f32 = 10.0;
const DASH: f32 = 6.0;
const BEVEL_LINE: f32 = 3.0;
const BORDER_INSET: f32 = 40.0;
const CARET: Color = Color::BLACK;

pub struct Painter<'a, 'b> {
    pub document: &'a Document,
    pub fonts: &'a mut Fonts,
    pub surface: &'a mut Surface<'b>,
    pub caret: bool,
}

pub(crate) struct Ink<'a, 'b> {
    pub fonts: &'a mut Fonts,
    pub surface: &'a mut Surface<'b>,
    pub pictures: &'a mut Pictures,
    pub selection: &'a Selection,
    pub effect: Effect,
    pub cells: Option<Vec<Path>>,
    pub marks: &'a [Selection],
    pub current: Option<&'a Selection>,
    pub depth: i64,
}

pub(crate) struct Shown<'a> {
    pub unit: &'a Unit,
    pub path: Vec<usize>,
    pub x: f32,
    pub y: f32,
    pub lines: Range<usize>,
    pub room: f32,
}

impl View {
    pub fn paint(&mut self, painter: &mut Painter) {
        self.refresh(painter.document, painter.fonts);
        let (width, height) = self.visible();
        if !self.is_plain {
            painter.surface.fill(Rect::new(0.0, 0.0, width as f32, height as f32), CANVAS);
        }
        let pages = self.pages_seen();
        for page in pages.clone() {
            self.paint_page(painter, page);
        }
        let places = self.shown_places(pages.clone(), height);
        let slots = self.slots_in(&places);
        self.ensure(slots.clone(), painter.fonts);
        self.forget(slots);
        self.paint_line_numbers(painter, &places);
        for page in pages.filter(|_| !self.mode.is_endless()) {
            self.paint_notes(painter, page, self.on_screen(self.page_left(page), self.page_top(page)));
        }
        self.paint_ink(painter.surface, true);
        self.paint_units(painter, places.clone());
        self.paint_signs(painter, places);
        self.paint_ink(painter.surface, false);
        self.paint_grips(painter.document, painter.surface);
        self.pictures.trim();
        if painter.caret && painter.document.selection().is_empty() {
            if let Some(caret) = self.caret(painter.document, painter.fonts) {
                painter.surface.vertical(caret.x, caret.y, caret.height, (painter.surface.scale().round() as i32).max(1), CARET);
            }
        }
    }

    fn shown_places(&self, pages: Range<usize>, height: f64) -> Range<usize> {
        let top = self.scrolled().1 - f64::from(PAGE_GAP);
        let bottom = self.scrolled().1 + height + f64::from(PAGE_GAP);
        let start = self.places.partition_point(|place| place.page < pages.start);
        let end = self.places.partition_point(|place| place.page < pages.end);
        if self.sheet.columns > 1 || self.mode == ViewMode::Side {
            return start..end;
        }
        let shown = &self.places[start..end];
        let above = shown.partition_point(|place| self.page_top(place.page) + f64::from(place.y + place.height) < top);
        let above = shown[..above].iter().position(|place| self.reaches(place, top)).unwrap_or(above);
        let within = shown.partition_point(|place| self.page_top(place.page) + f64::from(place.y) < bottom);
        start + self.spanning_start(&shown[..above])..start + within.max(above)
    }

    fn reaches(&self, place: &Place, top: f64) -> bool {
        let size = &self.slots[place.slot].measure.units[place.unit];
        let reach = size.reach.max(size.over);
        reach > place.height + place.skip && self.page_top(place.page) + f64::from(place.y - place.skip + reach) >= top
    }

    fn spanning_start(&self, above: &[Place]) -> usize {
        let last = above.last().filter(|place| self.slots[place.slot].measure.units[place.unit].repeats.is_some());
        last.map_or(above.len(), |last| above.partition_point(|place| (place.slot, place.page) < (last.slot, last.page)))
    }

    fn paint_page(&mut self, painter: &mut Painter, page: usize) {
        let (x, y) = self.on_screen(self.page_left(page), self.page_top(page));
        let area = Rect::new(x, y, self.sheet.width, self.paper_height());
        for ring in 0..if self.is_plain || self.mode == ViewMode::Draft { 0 } else { SHADOW_RINGS } {
            let spread = f32::from(ring) + 0.5;
            let shadow = Rect::new(area.x - spread, area.y - spread + 2.0, area.width + 2.0 * spread, area.height + 2.0 * spread);
            painter.surface.frame(shadow, 1, SHADOW.with_alpha((SHADOW_RINGS - ring) * 4));
        }
        painter.surface.fill(area, self.sheet.color);
        self.sheet.backdrop.paint_pattern(painter.surface, area);
        paint_page_border(painter.surface, &self.sheet, area);
        self.sheet.backdrop.paint_watermark(painter.fonts, painter.surface, &mut self.pictures, Rect { height: area.height.min(self.sheet.height), ..area });
        if self.mode.is_endless() {
            return paint_draft_edges(painter.surface, area, self.mode);
        }
        self.paint_column_lines(painter.surface, page, (x, y));
        let lines = PageLines { page: painter.document.page(), sheet: &self.sheet, title: &self.title, pages: self.page_count() };
        lines.paint(painter.fonts, painter.surface, page, (x, y));
    }

    fn paint_column_lines(&self, surface: &mut Surface, page: usize, (x, y): (f32, f32)) {
        let sheet = &self.sheet;
        if sheet.columns < 2 || !sheet.column_line {
            return;
        }
        let end = self.places.partition_point(|place| place.page <= page);
        let used = self.places[..end].last().filter(|place| place.page == page).map_or(0, |place| place.column);
        for column in 1..=used {
            let line = x + sheet.left_of(page) + sheet.column_left(column) - sheet.column_gap / 2.0;
            surface.vertical(line, y + sheet.top, sheet.content_bottom() - sheet.top, (surface.scale().round() as i32).max(1), COLUMN_LINE);
        }
    }

    fn paint_line_numbers(&self, painter: &mut Painter, places: &Range<usize>) {
        let Some(numbers) = self.sheet.numbers else { return };
        for index in places.clone() {
            let place = &self.places[index];
            let Some(unit) = self.slots[place.slot].laid.as_ref().and_then(|laid| laid.units.get(place.unit)) else { continue };
            let Some(text) = unit.text().filter(|_| unit.numbered) else { continue };
            let origin = self.origin(place);
            let (x, y) = self.on_screen(origin.0, origin.1);
            numbers.paint(painter.fonts, painter.surface, text, (place, self.line_starts[index], x, y));
        }
    }

    fn paint_units(&mut self, painter: &mut Painter, places: Range<usize>) {
        let mut pictures = std::mem::take(&mut self.pictures);
        let current = self.current_mark.and_then(|index| self.marks.get(index));
        let mut ink = Ink { fonts: painter.fonts, surface: painter.surface, pictures: &mut pictures, selection: painter.document.selection(), effect: self.sheet.effect, cells: painter.document.picked_cells().map(|picked| picked.paths()), marks: &self.marks, current, depth: 0 };
        let shown: Vec<Shown> = self.places[places].iter().filter_map(|place| self.shown(place)).collect();
        ink.stacked(&shown, Layer::Behind);
        shown.iter().for_each(|shown| ink.background(shown));
        shown.iter().for_each(|shown| ink.foreground(shown));
        ink.stacked(&shown, Layer::Front);
        self.pictures = pictures;
    }

    fn shown(&self, place: &Place) -> Option<Shown<'_>> {
        let unit = self.slots[place.slot].laid.as_ref()?.units.get(place.unit)?;
        if self.is_plain && matches!(unit.body, UnitBody::PageBreak(_)) {
            return None;
        }
        let origin = self.origin(place);
        let (x, y) = self.on_screen(origin.0, origin.1);
        Some(Shown { unit, path: tree::joined(&[place.slot], &unit.path), x: x + unit.x, y, lines: place.lines.clone(), room: place.y - self.sheet.top })
    }
}

fn paint_draft_edges(surface: &mut Surface, area: Rect, mode: ViewMode) {
    if mode == ViewMode::Draft {
        let width = (surface.scale().round() as i32).max(1);
        [area.x, area.right()].into_iter().for_each(|x| surface.vertical(x, area.y, area.height, width, DRAFT_EDGE));
    }
}

fn paint_page_border(surface: &mut Surface, sheet: &Sheet, area: Rect) {
    let Some((kind, color, width)) = sheet.border else { return };
    let inset = |by: f32| Rect::new(area.x + by, area.y + by, area.width - 2.0 * by, area.height - 2.0 * by);
    let rect = inset(BORDER_INSET);
    let thick = |times: i32| ((width * times) as f32 * surface.scale()).round().max(1.0) as i32;
    let (thin, triple) = (thick(1), thick(3));
    match kind {
        PageBorder::Single => surface.frame(rect, thin, color),
        PageBorder::Thick => surface.frame(rect, triple, color),
        PageBorder::Double => {
            surface.frame(rect, thin, color);
            surface.frame(inset(BORDER_INSET + 2.0 * width as f32), thin, color);
        }
        PageBorder::Shadow => {
            surface.fill(Rect::new(rect.x + 4.0, rect.bottom(), rect.width, 4.0), color.with_alpha(90));
            surface.fill(Rect::new(rect.right(), rect.y + 4.0, 4.0, rect.height - 4.0), color.with_alpha(90));
            surface.frame(rect, thin, color);
        }
        PageBorder::Dashed => dashed(surface, rect, thin, color, DASH),
        PageBorder::Dotted => dashed(surface, rect, thin, color, width as f32),
    }
}

fn dashes(length: f32, dash: f32) -> impl Iterator<Item = (f32, f32)> {
    let count = (length / (2.0 * dash)).ceil() as usize;
    (0..count).map(move |index| {
        let start = index as f32 * 2.0 * dash;
        (start, dash.min(length - start))
    })
}

fn dashed(surface: &mut Surface, rect: Rect, thickness: i32, color: Color, dash: f32) {
    for (start, length) in dashes(rect.width, dash) {
        surface.horizontal(rect.x + start, rect.y, length, thickness, color);
        surface.horizontal(rect.x + start, rect.bottom(), length, thickness, color);
    }
    for (start, length) in dashes(rect.height, dash) {
        surface.vertical(rect.x, rect.y + start, length, thickness, color);
        surface.vertical(rect.right(), rect.y + start, length, thickness, color);
    }
}

pub(crate) fn paint_border(surface: &mut Surface, rect: Rect, border: &Border) {
    let width = (border.width as f32 * surface.scale()).round().max(1.0) as i32;
    if border.dashed && border.sides == [true; 4] {
        return dashed(surface, rect, width, border.color, DASH / 2.0);
    }
    let lines = border.sides.map(|side| side.then_some((width, border.color)));
    paint_sides(surface, rect, &lines);
}

fn paint_sides(surface: &mut Surface, rect: Rect, sides: &[Option<(i32, Color)>; 4]) {
    if let Some((width, color)) = sides[0] {
        surface.horizontal(rect.x, rect.y, rect.width, width, color);
    }
    if let Some((width, color)) = sides[1] {
        surface.vertical(rect.right(), rect.y, rect.height, width, color);
    }
    if let Some((width, color)) = sides[2] {
        surface.horizontal(rect.x, rect.bottom(), rect.width, width, color);
    }
    if let Some((width, color)) = sides[3] {
        surface.vertical(rect.x, rect.y, rect.height, width, color);
    }
}

fn range_in(path: &[usize], start: &Position, end: &Position) -> Option<Range<usize>> {
    if start == end || path < &start.path[..] || path > &end.path[..] {
        return None;
    }
    let from = if path == start.path { start.offset } else { 0 };
    Some(from..if path == end.path { end.offset } else { usize::MAX })
}

impl<'a> Shown<'a> {
    pub fn rect(&self) -> Rect {
        let (mut top, mut bottom) = (0.0, self.unit.height);
        if let Some(text) = self.unit.text() {
            top = if self.lines.start == 0 { 0.0 } else { text.lines[self.lines.start].top };
            bottom = if self.lines.end >= text.lines.len() { bottom } else { text.lines[self.lines.end - 1].bottom };
        }
        Rect::new(self.x, self.y + top, self.unit.width, bottom - top)
    }

    fn depths(&self, layer: Layer, depths: &mut BTreeSet<i64>) {
        match &self.unit.body {
            UnitBody::Text(text) => depths.extend(text.floats.iter().filter(|float| float.layer == layer).map(|float| depth_of(&float.picture, layer))),
            UnitBody::Row(row) => self.inside(row).for_each(|inner| inner.depths(layer, depths)),
            _ => {}
        }
    }

    fn inside(&self, row: &'a RowUnit) -> impl Iterator<Item = Shown<'a>> + use<'a, '_> {
        row.cells.iter().filter(|cell| cell.turn.is_none()).flat_map(move |cell| {
            cell.units.iter().map(move |(top, unit)| {
                Shown { unit, path: tree::joined(&self.path[..1], &unit.path), x: self.x + cell.x + unit.x, y: self.y + top, lines: unit.lines(), room: f32::MAX }
            })
        })
    }
}

impl Ink<'_, '_> {
    pub fn background(&mut self, shown: &Shown) {
        let area = shown.rect();
        let left = shown.x - shown.unit.x;
        for band in &shown.unit.bands {
            let above = if shown.lines.start == 0 { band.above.min(shown.room.max(0.0)) } else { 0.0 };
            let rect = Rect::new(left + band.x, area.y - above, band.width, area.height + above + band.below);
            self.surface.fill(rect, QUOTE_FILL);
            self.surface.fill(Rect { width: QUOTE_BAR, ..rect }, QUOTE_INK);
        }
        match &shown.unit.body {
            UnitBody::Text(text) => {
                if let Some(fill) = text.fill {
                    self.surface.fill(area, fill);
                }
            }
            UnitBody::Row(row) if row.layer.is_none() => self.row_below(shown, row),
            UnitBody::Row(_) => {}
            UnitBody::Rule | UnitBody::PageBreak(_) | UnitBody::Card(_) => {}
        }
    }

    pub fn foreground(&mut self, shown: &Shown) {
        match &shown.unit.body {
            UnitBody::Text(text) => self.text(shown, text),
            UnitBody::Rule => self.surface.horizontal(shown.x, shown.y, shown.unit.width, (self.surface.scale().round() as i32).max(1), RULE),
            UnitBody::Card(card) => self.art(&card.art, shown.x, shown.y + card.art.above),
            UnitBody::PageBreak(BreakKind::Wrap) => {}
            UnitBody::PageBreak(BreakKind::Page) => self.page_break(shown),
            UnitBody::PageBreak(kind) => self.section_break(shown, *kind),
            UnitBody::Row(row) if row.layer.is_none() => self.row_above(shown, row),
            UnitBody::Row(_) => {}
        }
        if let (Some(_), None) = (self.selected(&shown.path), shown.unit.text()) {
            if shown.unit.row().is_none() {
                let area = shown.rect();
                let spread = if matches!(shown.unit.body, UnitBody::Card(_)) { 0.0 } else { DASH };
                self.surface.fill(Rect::new(area.x, area.y - spread, area.width, area.height + 2.0 * spread), SELECTED);
            }
        }
    }

    fn row_below(&mut self, shown: &Shown, row: &RowUnit) {
        let effect = std::mem::replace(&mut self.effect, Effect::None);
        for drawn in &row.art {
            self.picture(&drawn.picture, Rect::new(shown.x + drawn.area.x, shown.y + drawn.area.y, drawn.area.width, drawn.area.height));
        }
        self.effect = effect;
        for cell in &row.cells {
            self.cell_fill(cell, Rect::new(shown.x + cell.x, shown.y, cell.width, cell.height));
        }
        shown.inside(row).for_each(|inner| self.background(&inner));
    }

    fn row_above(&mut self, shown: &Shown, row: &RowUnit) {
        for cell in &row.cells {
            self.cell_edges(cell, Rect::new(shown.x + cell.x, shown.y, cell.width, cell.height));
        }
        shown.inside(row).for_each(|inner| self.foreground(&inner));
        row.cells.iter().filter(|cell| cell.turn.is_some()).for_each(|cell| self.turned(shown, cell));
    }

    fn stacked(&mut self, shown: &[Shown], layer: Layer) {
        let mut depths = BTreeSet::from([0]);
        shown.iter().for_each(|shown| shown.depths(layer, &mut depths));
        for depth in depths {
            self.depth = depth;
            shown.iter().for_each(|shown| self.layer(shown, layer));
        }
        self.depth = 0;
    }

    pub fn layer(&mut self, shown: &Shown, layer: Layer) {
        match &shown.unit.body {
            UnitBody::Text(_) => self.afloat(shown, layer),
            UnitBody::Row(row) if row.layer == Some(layer) => {
                if self.depth != 0 {
                    return;
                }
                self.row_below(shown, row);
                self.row_above(shown, row);
            }
            UnitBody::Row(row) => shown.inside(row).for_each(|inner| self.layer(&inner, layer)),
            _ => {}
        }
    }

    fn cell_fill(&mut self, cell: &CellBox, area: Rect) {
        if cell.radius > 0.0 {
            self.shades(&self.effect.of_box(), area, (cell.radius, Transform::identity()));
        }
        let Some(fill) = cell.fill else { return };
        if cell.radius > 0.0 {
            return self.rounded(area, cell.radius, |ink, path| ink.surface.fill_path(path, Transform::identity(), fill));
        }
        self.surface.fill(area, fill);
    }

    fn cell_edges(&mut self, cell: &CellBox, area: Rect) {
        if cell.radius > 0.0 && self.effect == Effect::Bevel {
            return self.mitred(area, BEVEL_LINE, (Effect::bevel(), Transform::identity()));
        }
        if cell.radius > 0.0 && self.effect == Effect::Soft {
            return;
        }
        if let Some((width, color)) = cell.borders[0].filter(|_| cell.radius > 0.0) {
            let (width, half) = (width as f32, width as f32 / 2.0);
            let inside = Rect::new(area.x + half, area.y + half, area.width - width, area.height - width);
            return self.rounded(inside, cell.radius, |ink, path| ink.surface.stroke_path(path, Transform::identity(), &Stroke { width, ..Stroke::default() }, color));
        }
        let scale = self.surface.scale();
        let sides = cell.borders.map(|side| side.map(|(width, color)| ((width as f32 * scale).round().max(1.0) as i32, color)));
        paint_sides(self.surface, area, &sides);
    }

    pub fn selected(&self, path: &[usize]) -> Option<Range<usize>> {
        if let Some(cells) = &self.cells {
            return cells.iter().any(|cell| path.starts_with(cell)).then_some(0..usize::MAX);
        }
        let (start, end) = self.selection.ordered();
        range_in(path, start, end)
    }

    fn page_break(&mut self, shown: &Shown) {
        let thickness = (2.0 * self.surface.scale()).round() as i32;
        for (start, length) in dashes(shown.unit.width, DASH) {
            self.surface.horizontal(shown.x + start, shown.y + 1.0, length, thickness, BREAK_LINE);
        }
        let style = TextStyle { size: BREAK_LABEL_SIZE, bold: true, color: BREAK_INK, ..TextStyle::default() };
        let block = self.fonts.layout(BreakKind::Page.label(), &style, &[], TextOptions { align: Alignment::Left, ..TextOptions::default() }, self.surface.scale());
        let x = shown.x + (shown.unit.width - block.width()) / 2.0;
        let y = shown.y + 1.0 - block.height() / 2.0;
        self.surface.fill(Rect::new(x - 8.0, y, block.width() + 16.0, block.height()), Color::WHITE);
        self.fonts.draw(self.surface, &block, x, y);
    }

    fn section_break(&mut self, shown: &Shown, kind: BreakKind) {
        for (start, length) in dashes(shown.unit.width, SECTION_DASH) {
            self.surface.horizontal(shown.x + start, shown.y, length, (self.surface.scale().round() as i32).max(1), SECTION_LINE);
        }
        let style = TextStyle { size: SECTION_LABEL_SIZE, color: BREAK_INK, ..TextStyle::default() };
        let block = self.fonts.layout(kind.label(), &style, &[], TextOptions::default(), self.surface.scale());
        self.fonts.draw(self.surface, &block, shown.x + (shown.unit.width - block.width()) / 2.0, shown.y + 2.0);
    }
}
