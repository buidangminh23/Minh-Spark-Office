use crate::breaks::BreakKind;
use crate::document::{Document, Selection};
use crate::flow::QUOTE_BAR;
use crate::inline::Picture;
use crate::look::Border;
use crate::margins::PageLines;
use crate::paginate::Place;
use crate::pictures::Pictures;
use crate::sheet::{PageBorder, Sheet};
use crate::tree::{self, Path, Position};
use crate::units::{Marker, MarkerShape, PieceBody, RowUnit, TextUnit, Unit, UnitBody, Words};
use crate::view::{View, PAGE_GAP};
use office_paint::tiny_skia::{PathBuilder, Stroke, Transform};
use office_paint::{Alignment, Color, Fonts, Rect, Surface, TextOptions, TextStyle};
use std::ops::Range;
use std::sync::Arc;

const CANVAS: Color = Color::rgb(0xe9, 0xed, 0xf3);
const SHADOW: Color = Color::rgb(15, 23, 42);
const SHADOW_RINGS: u8 = 6;
const SELECTED: Color = Color::rgb(0x2b, 0x57, 0x9a).with_alpha(64);
const FOUND: Color = Color::rgb(0xfd, 0xe6, 0x8a);
const FOUND_NOW: Color = Color::rgb(0xf9, 0x73, 0x16);
const QUOTE_FILL: Color = Color::rgb(0xf7, 0xf9, 0xfd);
const QUOTE_INK: Color = Color::rgb(0x2b, 0x57, 0x9a);
const RULE: Color = Color::rgb(0xc8, 0xce, 0xd8);
const BREAK_LINE: Color = Color::rgb(0x9a, 0xa6, 0xbc);
const BREAK_INK: Color = Color::rgb(0x7d, 0x88, 0x9b);
const SECTION_LINE: Color = Color::rgb(0xb6, 0xc0, 0xcf);
const SECTION_LABEL_SIZE: f32 = 9.0;
const SECTION_DASH: f32 = 3.0;
const COLUMN_LINE: Color = Color::rgb(0xe1, 0xe5, 0xee);
const BREAK_LABEL_SIZE: f32 = 10.0;
const DASH: f32 = 6.0;
const CHECK_SIZE: f32 = 13.0;
const CHECK_LEFT: f32 = 21.0;
const CHECK_TOP: f32 = 4.0;
const CHECK_FRAME: Color = Color::rgb(0x76, 0x76, 0x76);
const CHECK_FILL: Color = Color::rgb(0x00, 0x75, 0xff);
const LOST_PICTURE: Color = Color::rgb(0xf1, 0xf3, 0xf6);
const BORDER_INSET: f32 = 40.0;
const ASCENT: f32 = 0.905;
const CLIP_SIDE: f32 = 4096.0;
const CARET: Color = Color::BLACK;

pub struct Painter<'a, 'b> {
    pub document: &'a Document,
    pub fonts: &'a mut Fonts,
    pub surface: &'a mut Surface<'b>,
    pub caret: bool,
}

struct Ink<'a, 'b> {
    fonts: &'a mut Fonts,
    surface: &'a mut Surface<'b>,
    pictures: &'a mut Pictures,
    selection: &'a Selection,
    cells: Option<Vec<Path>>,
    marks: &'a [Selection],
    current: Option<&'a Selection>,
}

struct Shown<'a> {
    unit: &'a Unit,
    path: Vec<usize>,
    x: f32,
    y: f32,
    lines: Range<usize>,
    room: f32,
}

impl View {
    pub fn paint(&mut self, painter: &mut Painter) {
        self.refresh(painter.document, painter.fonts);
        let (width, height) = self.visible();
        painter.surface.fill(Rect::new(0.0, 0.0, width as f32, height as f32), CANVAS);
        let (first, last) = (self.page_at(self.scrolled().1), self.page_at(self.scrolled().1 + height));
        for page in first..=last {
            self.paint_page(painter, page);
        }
        let places = self.shown_places(first..last + 1, height);
        let slots = self.slots_in(&places);
        self.ensure(slots.clone(), painter.fonts);
        self.forget(slots);
        self.paint_line_numbers(painter, &places);
        self.paint_units(painter, places);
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
        if self.sheet.columns > 1 {
            return start..end;
        }
        let shown = &self.places[start..end];
        let above = shown.partition_point(|place| self.page_top(place.page) + f64::from(place.y + place.height) < top);
        let within = shown.partition_point(|place| self.page_top(place.page) + f64::from(place.y) < bottom);
        start + self.spanning_start(&shown[..above])..start + within.max(above)
    }

    fn spanning_start(&self, above: &[Place]) -> usize {
        let last = above.last().filter(|place| self.slots[place.slot].measure.units[place.unit].repeats.is_some());
        last.map_or(above.len(), |last| above.partition_point(|place| (place.slot, place.page) < (last.slot, last.page)))
    }

    fn paint_page(&mut self, painter: &mut Painter, page: usize) {
        let (x, y) = self.on_screen(self.page_left(), self.page_top(page));
        let area = Rect::new(x, y, self.sheet.width, self.sheet.height);
        for ring in 0..SHADOW_RINGS {
            let spread = f32::from(ring) + 0.5;
            let shadow = Rect::new(area.x - spread, area.y - spread + 2.0, area.width + 2.0 * spread, area.height + 2.0 * spread);
            painter.surface.frame(shadow, 1, SHADOW.with_alpha((SHADOW_RINGS - ring) * 4));
        }
        painter.surface.fill(area, self.sheet.color);
        self.sheet.backdrop.paint_pattern(painter.surface, area);
        paint_page_border(painter.surface, &self.sheet, area);
        self.sheet.backdrop.paint_watermark(painter.fonts, painter.surface, &mut self.pictures, area);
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
        let mut ink = Ink { fonts: painter.fonts, surface: painter.surface, pictures: &mut pictures, selection: painter.document.selection(), cells: painter.document.picked_cells().map(|picked| picked.paths()), marks: &self.marks, current };
        let shown: Vec<Shown> = self.places[places].iter().filter_map(|place| self.shown(place)).collect();
        for shown in &shown {
            ink.background(shown);
        }
        for shown in &shown {
            ink.foreground(shown);
        }
        self.pictures = pictures;
    }

    fn shown(&self, place: &Place) -> Option<Shown<'_>> {
        let unit = self.slots[place.slot].laid.as_ref()?.units.get(place.unit)?;
        let origin = self.origin(place);
        let (x, y) = self.on_screen(origin.0, origin.1);
        Some(Shown { unit, path: tree::joined(&[place.slot], &unit.path), x: x + unit.x, y, lines: place.lines.clone(), room: place.y - self.sheet.top })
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

fn paint_border(surface: &mut Surface, rect: Rect, border: &Border) {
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
    fn rect(&self) -> Rect {
        let (mut top, mut bottom) = (0.0, self.unit.height);
        if let Some(text) = self.unit.text() {
            top = if self.lines.start == 0 { 0.0 } else { text.lines[self.lines.start].top };
            bottom = if self.lines.end >= text.lines.len() { bottom } else { text.lines[self.lines.end - 1].bottom };
        }
        Rect::new(self.x, self.y + top, self.unit.width, bottom - top)
    }

    fn inside(&self, row: &'a RowUnit) -> impl Iterator<Item = Shown<'a>> + use<'a, '_> {
        row.cells.iter().flat_map(move |cell| {
            cell.units.iter().map(move |(top, unit)| {
                let lines = 0..unit.text().map_or(1, |text| text.lines.len());
                Shown { unit, path: tree::joined(&self.path[..1], &unit.path), x: self.x + cell.x + unit.x, y: self.y + top, lines, room: f32::MAX }
            })
        })
    }
}

impl Ink<'_, '_> {
    fn background(&mut self, shown: &Shown) {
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
            UnitBody::Row(row) => {
                for cell in &row.cells {
                    if let Some(fill) = cell.fill {
                        self.surface.fill(Rect::new(shown.x + cell.x, shown.y, cell.width, cell.height), fill);
                    }
                }
                shown.inside(row).for_each(|inner| self.background(&inner));
            }
            UnitBody::Rule | UnitBody::PageBreak(_) => {}
        }
    }

    fn foreground(&mut self, shown: &Shown) {
        match &shown.unit.body {
            UnitBody::Text(text) => self.text(shown, text),
            UnitBody::Rule => self.surface.horizontal(shown.x, shown.y, shown.unit.width, (self.surface.scale().round() as i32).max(1), RULE),
            UnitBody::PageBreak(BreakKind::Wrap) => {}
            UnitBody::PageBreak(BreakKind::Page) => self.page_break(shown),
            UnitBody::PageBreak(kind) => self.section_break(shown, *kind),
            UnitBody::Row(row) => {
                let scale = self.surface.scale();
                for cell in &row.cells {
                    let sides = cell.borders.map(|side| side.map(|(width, color)| ((width as f32 * scale).round().max(1.0) as i32, color)));
                    paint_sides(self.surface, Rect::new(shown.x + cell.x, shown.y, cell.width, cell.height), &sides);
                }
                shown.inside(row).for_each(|inner| self.foreground(&inner));
            }
        }
        if let (Some(_), None) = (self.selected(&shown.path), shown.unit.text()) {
            if shown.unit.row().is_none() {
                let area = shown.rect();
                self.surface.fill(Rect::new(area.x, area.y - DASH, area.width, area.height + 2.0 * DASH), SELECTED);
            }
        }
    }

    fn selected(&self, path: &[usize]) -> Option<Range<usize>> {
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

    fn text(&mut self, shown: &Shown, text: &TextUnit) {
        let area = shown.rect();
        let split = shown.lines.len() < text.lines.len();
        if split {
            self.surface.push_clip(Rect { x: area.x - CLIP_SIDE, width: area.width + 2.0 * CLIP_SIDE, ..area });
        }
        self.words(shown, text);
        if split {
            self.surface.pop_clip();
        }
        if let Some(border) = &text.border {
            paint_border(self.surface, area, border);
        }
        if let Some(marker) = shown.unit.marker.as_ref().filter(|_| shown.lines.start == 0) {
            self.marker(marker, shown, text);
        }
    }

    fn words(&mut self, shown: &Shown, text: &TextUnit) {
        for piece in &text.pieces {
            match &piece.body {
                PieceBody::Image { picture, x, width, height } => {
                    self.image(picture, Rect::new(shown.x + x, shown.y + piece.y + (piece.height - height) / 2.0, *width, *height));
                }
                PieceBody::Text(words) => self.washes(words, shown, text, piece.y),
            }
        }
        self.overlays(shown, text);
        for piece in &text.pieces {
            let PieceBody::Text(words) = &piece.body else { continue };
            let (x, y) = (shown.x + words.x, shown.y + piece.y);
            self.fonts.draw(self.surface, &words.block, x, y);
            for (script, shift) in &words.scripts {
                self.fonts.draw(self.surface, script, x, y + shift);
            }
        }
    }

    fn washes(&mut self, words: &Words, shown: &Shown, text: &TextUnit, y: f32) {
        for (range, color) in &words.washes {
            for spot in text.lines.iter().filter(|spot| spot.top >= y) {
                let (Some(area), Some(line)) = (words.on_line(spot, range.clone()), words.block.layout().get(spot.line)) else { continue };
                let scale = words.block.scale();
                let (top, bottom) = (line.metrics().content_block_min_coord / scale, line.metrics().content_block_max_coord / scale);
                self.surface.fill(Rect::new(shown.x + area.x, shown.y + y + top, area.width, bottom - top), *color);
            }
        }
    }

    fn overlays(&mut self, shown: &Shown, text: &TextUnit) {
        let first = self.marks.partition_point(|mark| mark.anchor.path[..] < shown.path[..]);
        let marks = self.marks[first..].iter().take_while(|mark| mark.anchor.path == shown.path);
        let mut washes: Vec<(Range<usize>, Color)> = marks.map(|mark| (mark.anchor.offset..mark.head.offset, if Some(mark) == self.current { FOUND_NOW } else { FOUND })).collect();
        washes.extend(self.selected(&shown.path).map(|range| (range, SELECTED)));
        for (range, color) in washes {
            for area in text.covered(range, &shown.lines) {
                self.surface.fill(Rect::new(shown.x + area.x, shown.y + area.y, area.width, area.height), color);
            }
        }
    }

    fn image(&mut self, picture: &Arc<Picture>, area: Rect) {
        let scale = self.surface.scale();
        let size = ((area.width * scale).round().max(1.0) as u32, (area.height * scale).round().max(1.0) as u32);
        match self.pictures.bitmap(picture, size) {
            Some(bitmap) => self.surface.image(bitmap, area, Transform::identity(), 1.0),
            None => {
                self.surface.fill(area, LOST_PICTURE);
                self.surface.frame(area, 1, RULE);
            }
        }
    }

    fn marker(&mut self, marker: &Marker, shown: &Shown, text: &TextUnit) {
        let edge = shown.x - shown.unit.x + marker.edge;
        let base = shown.y + text.baseline();
        let ascent = (marker.size * ASCENT).round();
        let offset = (ascent * 2.0 / 3.0).floor();
        let size = ((offset + 1.0) / 2.0).floor();
        let area = Rect::new(edge - offset - 8.0, base - ascent + (3.0 * (ascent - offset) / 2.0).floor(), size, size);
        match &marker.shape {
            MarkerShape::Disc => self.oval(area, marker.color, false),
            MarkerShape::Circle => self.oval(area, marker.color, true),
            MarkerShape::Square => self.surface.fill(area, marker.color),
            MarkerShape::Check(on) => self.check(Rect::new(edge - CHECK_LEFT, shown.y + CHECK_TOP, CHECK_SIZE, CHECK_SIZE), *on),
            MarkerShape::Text(block) => {
                let own = block.layout().get(0).map_or(0.0, |line| line.metrics().baseline / block.scale());
                self.fonts.draw(self.surface, block, edge - block.layout().full_width() / block.scale(), base - own);
            }
        }
    }

    fn oval(&mut self, area: Rect, color: Color, hollow: bool) {
        let mut path = PathBuilder::new();
        path.push_circle(area.x + area.width / 2.0, area.y + area.height / 2.0, area.width / 2.0);
        let Some(path) = path.finish() else { return };
        if hollow {
            self.surface.stroke_path(&path, Transform::identity(), &Stroke { width: 1.0, ..Stroke::default() }, color);
        } else {
            self.surface.fill_path(&path, Transform::identity(), color);
        }
    }

    fn check(&mut self, area: Rect, on: bool) {
        self.surface.fill(area, if on { CHECK_FILL } else { Color::WHITE });
        self.surface.frame(area, 1, if on { CHECK_FILL } else { CHECK_FRAME });
        if on {
            self.surface.line((area.x + 3.0, area.y + 6.5), (area.x + 5.5, area.y + 9.5), 2.0, Color::WHITE);
            self.surface.line((area.x + 5.0, area.y + 9.5), (area.x + 10.0, area.y + 3.5), 2.0, Color::WHITE);
        }
    }
}

impl TextUnit {
    fn baseline(&self) -> f32 {
        let Some(piece) = self.pieces.first() else { return 0.0 };
        match &piece.body {
            PieceBody::Text(words) => piece.y + words.block.layout().get(0).map_or(0.0, |line| line.metrics().baseline / words.block.scale()),
            PieceBody::Image { .. } => piece.y + piece.height,
        }
    }
}
