use crate::picturebox::depth_of;
use crate::document::{Document, Selection};
use crate::tree::{self, Path, Position};
use crate::units::{Afloat, Layer, LineSpot, PieceBody, TextPiece, TextUnit, Unit, UnitBody};
use crate::paginate::Place;
use crate::turned::TurnedFrame;
use crate::view::View;
use office_paint::{Fonts, Rect};
use parley::{Affinity, Cursor};
use std::ops::Range;

const CARET_WIDTH: f32 = 1.5;
const RULE_REACH: f32 = 12.0;
const MARKER_REACH: f32 = 28.0;

pub(crate) struct Spot<'a> {
    pub unit: &'a Unit,
    pub path: Path,
    pub x: f64,
    pub y: f64,
    pub lines: Range<usize>,
    pub turn: Option<TurnedFrame>,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Hit {
    Text(Position),
    Check(Path),
    Outside,
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct Line {
    pub top: f64,
    pub bottom: f64,
}

pub(crate) struct Around {
    pub slot: usize,
    pub at: (f64, f64),
    pub turn: Option<TurnedFrame>,
}

pub(crate) fn collect<'a>(unit: &'a Unit, around: &Around, lines: Range<usize>, spots: &mut Vec<Spot<'a>>) {
    let (x, y) = around.at;
    let x = x + f64::from(unit.x);
    if let UnitBody::Row(row) = &unit.body {
        for cell in &row.cells {
            let own = TurnedFrame::of(cell, (x, y)).filter(|_| around.turn.is_none());
            let (left, above) = if own.is_some() { (0.0, 0.0) } else { (x + f64::from(cell.x), y) };
            for (top, inner) in &cell.units {
                let around = Around { slot: around.slot, at: (left, above + f64::from(*top)), turn: own.or(around.turn) };
                collect(inner, &around, inner.lines(), spots);
            }
        }
        return;
    }
    spots.push(Spot { unit, path: tree::joined(&[around.slot], &unit.path), x, y, lines, turn: around.turn });
}

impl TextUnit {
    pub fn piece_of(&self, offset: usize) -> usize {
        self.pieces.iter().rposition(|piece| piece.range.start <= offset).unwrap_or(0)
    }

    fn holding(&self, offset: usize, upstream: bool) -> usize {
        let index = self.piece_of(offset);
        let before = index.checked_sub(1).filter(|_| self.pieces[index].range.start == offset);
        let Some(before) = before else { return index };
        let text = |index: usize| matches!(self.pieces[index].body, PieceBody::Text(_));
        if (upstream && text(before)) || (text(before) && !text(index)) { before } else { index }
    }

    pub fn caret(&self, offset: usize, upstream: bool) -> Option<Rect> {
        let piece = self.pieces.get(self.holding(offset, upstream))?;
        Some(match &piece.body {
            PieceBody::Image { x, top, width, height, .. } => {
                let side = if offset > piece.range.start { *width } else { 0.0 };
                Rect::new(x + side, piece.y + top, CARET_WIDTH, *height)
            }
            PieceBody::Text(words) => {
                let affinity = if upstream { Affinity::Upstream } else { Affinity::Downstream };
                let local = words.swaps.shown((offset - piece.range.start).min(piece.range.len()));
                let area = words.block.caret(&Cursor::from_byte_index(words.block.layout(), local, affinity));
                Rect::new(words.x + area.x0 as f32, piece.y + area.y0 as f32, CARET_WIDTH, (area.y1 - area.y0) as f32)
            }
        })
    }

    pub fn offset_at(&self, x: f32, y: f32) -> (usize, bool) {
        let Some(piece) = self.pieces.iter().find(|piece| y < piece.y + piece.height).or_else(|| self.pieces.last()) else { return (0, false) };
        match &piece.body {
            PieceBody::Image { x: left, width, .. } => (if x > left + width / 2.0 { piece.range.end } else { piece.range.start }, false),
            PieceBody::Text(words) => {
                let y = (y - piece.y).clamp(0.0, (piece.height - 0.5).max(0.0));
                let cursor = words.block.cursor_at(x - words.x, y);
                (piece.range.start + words.swaps.source(cursor.index()), cursor.affinity() == Affinity::Upstream)
            }
        }
    }

    pub fn line_at(&self, y: f32) -> usize {
        self.lines.iter().position(|line| y < line.bottom).unwrap_or(self.lines.len().saturating_sub(1))
    }

    pub fn line_range(&self, spot: &LineSpot) -> Range<usize> {
        let piece: &TextPiece = &self.pieces[spot.piece];
        match &piece.body {
            PieceBody::Image { .. } => piece.range.clone(),
            PieceBody::Text(words) => {
                let range = words.block.layout().get(spot.line).map_or(0..0, |line| line.text_range());
                piece.range.start + words.swaps.source(range.start)..piece.range.start + words.swaps.source(range.end)
            }
        }
    }
}

impl Spot<'_> {
    fn shown(&self) -> Line {
        let Some(text) = self.unit.text() else { return Line { top: self.y, bottom: self.y + f64::from(self.unit.height) } };
        let (first, last) = (self.lines.start, self.lines.end - 1);
        let top = if first == 0 { 0.0 } else { text.lines[first].top };
        let bottom = if last + 1 == text.lines.len() { self.unit.height } else { text.lines[last].bottom };
        Line { top: self.y + f64::from(top), bottom: self.y + f64::from(bottom) }
    }

    pub(crate) fn holds(&self, y: f32) -> bool {
        let Some(text) = self.unit.text() else { return true };
        self.lines.contains(&text.line_at(y))
    }

    fn local(&self, x: f64, y: f64) -> (f64, f64) {
        self.turn.map_or((x, y), |turn| turn.local(x, y))
    }

    fn page(&self, area: (f64, f64, f32, f32)) -> (f64, f64, f32, f32) {
        self.turn.map_or(area, |turn| turn.page(area))
    }

    fn distance(&self, x: f64, y: f64) -> f64 {
        let (x, y) = self.local(x, y);
        let line = self.shown();
        let down = (line.top - y).max(y - line.bottom).max(0.0);
        let across = (self.x - x).max(x - self.x - f64::from(self.unit.width)).max(0.0);
        down * 4.0 + across
    }
}

fn afloat(spots: &[Spot], x: f64, y: f64) -> Option<(Position, Position)> {
    spots.iter().rev().find_map(|spot| {
        let (x, y) = spot.local(x, y);
        let (x, y) = ((x - spot.x) as f32, (y - spot.y) as f32);
        let text = spot.unit.text()?;
        let above = |float: &&Afloat| float.layer != Layer::Behind && spot.lines.contains(&float.line) && float.area.contains(x, y);
        let range = &text.floats.iter().filter(above).max_by_key(|float| depth_of(&float.picture, float.layer))?.range;
        Some((Position::new(spot.path.clone(), range.start), Position::new(spot.path.clone(), range.end)))
    })
}

fn in_line(spots: &[Spot], x: f64, y: f64) -> Option<(Position, Position)> {
    spots.iter().find_map(|spot| {
        let (x, y) = spot.local(x, y);
        let (x, y) = ((x - spot.x) as f32, (y - spot.y) as f32);
        let holds = |piece: &&TextPiece| matches!(piece.body, PieceBody::Image { x: left, top, width, height, .. } if Rect::new(left, piece.y + top, width, height).contains(x, y));
        let range = &spot.unit.text()?.pieces.iter().find(holds)?.range;
        Some((Position::new(spot.path.clone(), range.start), Position::new(spot.path.clone(), range.end)))
    })
}

impl View {
    pub(crate) fn picture_at(&mut self, x: f64, y: f64, fonts: &mut Fonts) -> Option<Selection> {
        let places = self.near(x, y);
        self.ensure(self.slots_in(&places), fonts);
        let spots = self.spots(places);
        afloat(&spots, x, y).or_else(|| in_line(&spots, x, y)).map(|(anchor, head)| Selection { anchor, head })
    }

    pub(crate) fn origin(&self, place: &Place) -> (f64, f64) {
        (self.content_left(place.page) + f64::from(self.sheet.column_left(place.column)), self.page_top(place.page) + f64::from(place.y - place.skip))
    }

    pub(crate) fn places_of(&self, slot: usize) -> Range<usize> {
        self.places.partition_point(|place| place.slot < slot)..self.places.partition_point(|place| place.slot <= slot)
    }

    pub(crate) fn spots(&self, places: Range<usize>) -> Vec<Spot<'_>> {
        let mut spots = Vec::new();
        for place in self.places[places].iter().filter(|place| !place.repeated) {
            let Some(unit) = self.slots[place.slot].laid.as_ref().and_then(|laid| laid.units.get(place.unit)) else { continue };
            collect(unit, &Around { slot: place.slot, at: self.origin(place), turn: None }, place.lines.clone(), &mut spots);
        }
        spots
    }

    pub(crate) fn caret_area(&mut self, position: &Position, upstream: bool, fonts: &mut Fonts) -> Option<(f64, f64, f32)> {
        self.caret_box(position, upstream, fonts).map(|(x, y, _, height)| (x, y, height))
    }

    fn caret_box(&mut self, position: &Position, upstream: bool, fonts: &mut Fonts) -> Option<(f64, f64, f32, f32)> {
        let slot = *position.path.first()?;
        self.ensure(slot..slot + 1, fonts);
        let spots = self.spots(self.places_of(slot));
        let mut found = spots.iter().filter(|spot| spot.path == position.path);
        let first = found.next()?;
        let Some(text) = first.unit.text() else {
            return Some((first.x, first.y - f64::from(RULE_REACH) + f64::from(first.unit.height / 2.0), CARET_WIDTH, 2.0 * RULE_REACH));
        };
        let area = text.caret(position.offset, upstream)?;
        let middle = area.y + area.height / 2.0;
        let spot = if first.holds(middle) { first } else { found.find(|spot| spot.holds(middle)).unwrap_or(first) };
        Some(spot.page((spot.x + f64::from(area.x), spot.y + f64::from(area.y), CARET_WIDTH, area.height)))
    }

    pub fn caret(&mut self, document: &Document, fonts: &mut Fonts) -> Option<Rect> {
        self.refresh(document, fonts);
        let (x, y, width, height) = self.caret_box(&document.selection().head, self.upstream, fonts)?;
        let (x, y) = self.on_screen(x, y);
        Some(Rect::new(x, y, width, height))
    }

    fn near(&self, x: f64, y: f64) -> Range<usize> {
        let page = self.page_at(x, y);
        self.places.partition_point(|place| place.page < page)..self.places.partition_point(|place| place.page <= page)
    }

    pub(crate) fn slots_in(&self, places: &Range<usize>) -> Range<usize> {
        let shown = &self.places[places.clone()];
        shown.first().map_or(0..0, |first| first.slot..shown.last().map_or(first.slot, |last| last.slot) + 1)
    }

    pub(crate) fn position_at(&mut self, x: f64, y: f64, fonts: &mut Fonts) -> Option<(Position, bool)> {
        let mut places = self.near(x, y);
        if places.is_empty() {
            places = self.places.len().saturating_sub(1)..self.places.len();
        }
        self.ensure(self.slots_in(&places), fonts);
        let spots = self.spots(places);
        if let Some(at) = afloat(&spots, x, y) {
            return Some((at.1, false));
        }
        let spot = spots.iter().min_by(|left, right| left.distance(x, y).total_cmp(&right.distance(x, y)))?;
        let Some(text) = spot.unit.text() else { return Some((Position::new(spot.path.clone(), 0), false)) };
        let (x, y) = spot.local(x, y);
        let shown = spot.shown();
        let inside = y.clamp(shown.top, (shown.bottom - 0.5).max(shown.top));
        let (offset, upstream) = text.offset_at((x - spot.x) as f32, (inside - spot.y) as f32);
        Some((Position::new(spot.path.clone(), offset), upstream))
    }

    pub fn hit(&mut self, document: &Document, fonts: &mut Fonts, x: f32, y: f32) -> Hit {
        self.refresh(document, fonts);
        let (x, y) = self.off_screen(x, y);
        let left = self.page_left(self.page_at(x, y));
        if x < left || x > left + f64::from(self.sheet.width) {
            return Hit::Outside;
        }
        let places = self.near(x, y);
        self.ensure(self.slots_in(&places), fonts);
        if let Some(item) = self.check_at(places, x, y) {
            return Hit::Check(item);
        }
        self.position_at(x, y, fonts).map_or(Hit::Outside, |(position, _)| Hit::Text(position))
    }

    fn check_at(&self, places: Range<usize>, x: f64, y: f64) -> Option<Path> {
        self.spots(places).iter().find_map(|spot| {
            let marker = spot.unit.marker.as_ref().filter(|marker| matches!(marker.shape, crate::units::MarkerShape::Check(_)))?;
            let (x, y) = spot.local(x, y);
            let right = spot.x - f64::from(spot.unit.x - marker.edge);
            let line = spot.unit.text()?.lines.first()?;
            let inside = x < right && x > right - f64::from(MARKER_REACH) && y >= spot.y && y < spot.y + f64::from(line.bottom);
            inside.then(|| tree::joined(&spot.path[..1], &marker.item))
        })
    }

    pub(crate) fn list_line_at(&mut self, x: f32, y: f32, fonts: &mut Fonts) -> Option<(Path, usize)> {
        let (x, y) = self.off_screen(x, y);
        let places = self.near(x, y);
        self.ensure(self.slots_in(&places), fonts);
        self.spots(places).into_iter().find_map(|spot| {
            let UnitBody::Card(card) = &spot.unit.body else { return None };
            let (x, y) = spot.local(x, y);
            let inside = y >= spot.y && y < spot.y + f64::from(spot.unit.height) && x >= spot.x && x < spot.x + f64::from(spot.unit.width);
            Some((spot.path.clone(), card.line.filter(|_| inside)?))
        })
    }

    pub fn atom_at(&mut self, document: &Document, fonts: &mut Fonts, (x, y): (f32, f32)) -> Option<Position> {
        let Hit::Text(near) = self.hit(document, fonts, x, y) else { return None };
        let atoms: Vec<Range<usize>> = tree::node_at(document.blocks(), &near.path)?.inline()?.atoms().map(|(range, _)| range).filter(|range| range.start == near.offset || range.end == near.offset).collect();
        let (x, _) = self.off_screen(x, y);
        let place = |offset| Position::new(near.path.clone(), offset);
        atoms.into_iter().map(|range| (place(range.start), place(range.end))).find_map(|(start, end)| {
            let left = self.caret_area(&start, false, fonts)?.0;
            let right = self.caret_area(&end, true, fonts)?.0;
            (left <= x && x <= right && left < right).then_some(start)
        })
    }

    pub fn link_at(&mut self, document: &Document, fonts: &mut Fonts, x: f32, y: f32) -> Option<String> {
        let Hit::Text(position) = self.hit(document, fonts, x, y) else { return None };
        let inline = tree::node_at(document.blocks(), &position.path)?.inline()?;
        let run = inline.ranges().find(|(range, _)| range.contains(&position.offset))?.1;
        run.marks.attr(crate::marks::MarkKind::Link, "href")
    }

    pub fn selected_rects(&mut self, document: &Document, fonts: &mut Fonts, selection: &Selection) -> Vec<Rect> {
        self.refresh(document, fonts);
        let (start, end) = selection.ordered();
        let first = start.path[0];
        self.ensure(first..end.path[0] + 1, fonts);
        let places = self.places_of(first).start..self.places_of(end.path[0]).end;
        self.spots(places).iter().flat_map(|spot| spot.covered(start, end)).map(|(x, y, width, height)| {
            let (x, y) = self.on_screen(x, y);
            Rect::new(x, y, width, height)
        }).collect()
    }
}

impl Spot<'_> {
    pub fn covered(&self, start: &Position, end: &Position) -> Vec<(f64, f64, f32, f32)> {
        if self.path < start.path || self.path > end.path || start == end {
            return Vec::new();
        }
        let Some(text) = self.unit.text() else {
            return vec![(self.x, self.y - f64::from(RULE_REACH / 2.0), self.unit.width, self.unit.height + RULE_REACH)];
        };
        let from = if self.path == start.path { start.offset } else { 0 };
        let to = if self.path == end.path { end.offset } else { usize::MAX };
        text.covered(from..to, &self.lines).into_iter().map(|area| self.page((self.x + f64::from(area.x), self.y + f64::from(area.y), area.width, area.height))).collect()
    }
}

const EMPTY_LINE: f32 = 6.0;

impl TextUnit {
    pub fn covered(&self, range: Range<usize>, lines: &Range<usize>) -> Vec<Rect> {
        let mut areas: Vec<Rect> = self.floats.iter().filter(|float| lines.contains(&float.line) && range.start <= float.range.start && float.range.end <= range.end).map(|float| float.area).collect();
        for (index, piece) in self.pieces.iter().enumerate() {
            let (from, to) = (range.start.max(piece.range.start), range.end.min(piece.range.end));
            let words = match &piece.body {
                PieceBody::Image { x, top, width, height, .. } if from < to => {
                    areas.push(Rect::new(*x, piece.y + top, *width, *height));
                    continue;
                }
                PieceBody::Text(words) if from < to => words,
                PieceBody::Text(words) if piece.range.is_empty() && range.end == usize::MAX => {
                    areas.push(Rect::new(words.x, piece.y, EMPTY_LINE, piece.height));
                    continue;
                }
                _ => continue,
            };
            for spot in self.lines.iter().enumerate().filter(|(at, spot)| spot.piece == index && lines.contains(at)).map(|(_, spot)| spot) {
                areas.extend(words.on_line(spot, words.swaps.range(from - piece.range.start..to - piece.range.start)));
            }
        }
        areas
    }
}

impl crate::units::Words {
    pub fn on_line(&self, spot: &LineSpot, range: Range<usize>) -> Option<Rect> {
        let layout = self.block.layout();
        let inside = layout.get(spot.line)?.text_range();
        let (from, to) = (range.start.max(inside.start), range.end.min(inside.end));
        if from >= to {
            return None;
        }
        let edge = |at: usize, affinity| self.block.caret(&Cursor::from_byte_index(layout, at, affinity)).x0 as f32;
        let left = edge(from, Affinity::Downstream);
        let right = if to < inside.end { edge(to, Affinity::Downstream) } else { self.line_end(spot.line) };
        Some(Rect::new(self.x + left, spot.top, (right - left).max(EMPTY_LINE * f32::from(u8::from(to == inside.end))), spot.bottom - spot.top))
    }

    fn line_end(&self, line: usize) -> f32 {
        self.block.layout().get(line).map_or(0.0, |line| (line.metrics().offset + line.metrics().inline_min_coord + line.metrics().advance) / self.block.scale())
    }
}
