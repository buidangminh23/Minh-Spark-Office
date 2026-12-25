use crate::breaks::Turn;
use crate::units::{Measure, UnitSize};
use std::ops::Range;

const HEADING_ROOM: f32 = 40.0;
const LEAST_LINES: usize = 2;
const BREAK_SLACK: f32 = 2.0;

#[derive(Clone, Debug, PartialEq)]
pub struct Place {
    pub slot: usize,
    pub unit: usize,
    pub page: usize,
    pub column: usize,
    pub y: f32,
    pub height: f32,
    pub skip: f32,
    pub lines: Range<usize>,
    pub repeated: bool,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Frame {
    pub top: f32,
    pub bottom: f32,
    pub columns: usize,
    pub first_number: usize,
}

struct Next<'a> {
    slot: usize,
    index: usize,
    gap: f32,
    kept: f32,
    size: &'a UnitSize,
}

struct Paginator<'a> {
    frame: Frame,
    measures: &'a [&'a Measure],
    places: Vec<Place>,
    page: usize,
    column: usize,
    y: f32,
    fresh: bool,
}

fn sequence<'a>(measures: &'a [&'a Measure]) -> Vec<Next<'a>> {
    let mut items = Vec::new();
    let (mut loose, mut fixed) = (0.0_f32, 0.0_f32);
    for (slot, measure) in measures.iter().enumerate() {
        for (index, size) in measure.units.iter().enumerate() {
            if index > 0 {
                items.push(Next { slot, index, gap: size.gap, kept: 0.0, size });
                continue;
            }
            let lead = if items.is_empty() { 0.0 } else { measure.lead.loose };
            items.push(Next { slot, index, gap: fixed + loose.max(lead) + measure.lead.fixed, kept: measure.lead.fixed, size });
        }
        if !measure.units.is_empty() {
            (loose, fixed) = (measure.trail.loose, measure.trail.fixed);
        }
    }
    items
}

pub fn paginate(measures: &[&Measure], frame: Frame) -> (Vec<Place>, usize) {
    let items = sequence(measures);
    let mut paginator = Paginator { frame, measures, places: Vec::with_capacity(items.len() + items.len() / 8), page: 0, column: 0, y: frame.top, fresh: true };
    for (at, item) in items.iter().enumerate() {
        paginator.put(item, items.get(at + 1));
    }
    (paginator.places, paginator.page + 1)
}

fn fitting(lines: &[f32], from: usize, skip: f32, room: f32, strict: bool) -> usize {
    let count = lines[from..].iter().take_while(|bottom| **bottom - skip <= room).count();
    let left = lines.len() - from;
    if count == left {
        return left;
    }
    if !strict {
        return count.max(1);
    }
    let count = count.min(left.saturating_sub(LEAST_LINES));
    if count < LEAST_LINES { 0 } else { count }
}

impl Paginator<'_> {
    fn turn(&mut self) {
        if self.column + 1 < self.frame.columns {
            self.column += 1;
        } else {
            (self.page, self.column) = (self.page + 1, 0);
        }
        self.y = self.frame.top;
        self.fresh = true;
    }

    fn turn_page(&mut self) {
        self.column = self.frame.columns;
        self.turn();
    }

    fn turn_after(&mut self, turn: Turn) {
        if turn == Turn::Column {
            return self.turn();
        }
        self.turn_page();
        let even = (self.frame.first_number + self.page).is_multiple_of(2);
        if (turn == Turn::Even && !even) || (turn == Turn::Odd && even) {
            self.turn_page();
        }
    }

    fn push(&mut self, item: &Next, height: f32, skip: f32, lines: Range<usize>) {
        self.places.push(Place { slot: item.slot, unit: item.index, page: self.page, column: self.column, y: self.y, height, skip, lines, repeated: false });
        self.y += height;
        self.fresh = false;
    }

    fn put(&mut self, item: &Next, next: Option<&Next>) {
        let gap = if self.fresh { item.kept } else { item.gap };
        let top = self.y + gap;
        if item.size.break_before && top > self.frame.top + BREAK_SLACK && !self.fresh {
            self.turn_page();
        }
        self.y += if self.fresh { item.kept } else { item.gap };
        let after = next.filter(|_| item.size.keep_next).map_or(0.0, |next| next.gap + next.size.height.min(HEADING_ROOM));
        let whole = item.size.lines.len().max(1);
        if self.fresh && self.y + item.size.height <= self.frame.bottom || self.y + item.size.height + after <= self.frame.bottom {
            self.push(item, item.size.height, 0.0, 0..whole);
        } else if item.size.lines.is_empty() {
            self.move_whole(item);
        } else {
            self.split(item);
        }
        if let Some(turn) = item.size.turn {
            self.turn_after(turn);
        }
    }

    fn move_whole(&mut self, item: &Next) {
        if !self.fresh {
            self.turn();
            self.repeat_headers(item);
            self.y += item.kept;
        }
        self.push(item, item.size.height, 0.0, 0..1);
    }

    fn split(&mut self, item: &Next) {
        let lines = &item.size.lines;
        let (mut from, mut skip) = (0, 0.0);
        while from < lines.len() {
            let strict = !self.fresh;
            let count = if strict && item.size.keep_next { 0 } else { fitting(lines, from, skip, self.frame.bottom - self.y, strict) };
            if count == 0 {
                self.turn();
                continue;
            }
            let to = from + count;
            let bottom = if to == lines.len() { item.size.height } else { lines[to - 1] };
            self.push(item, bottom - skip, skip, from..to);
            (from, skip) = (to, bottom);
            if from < lines.len() {
                self.turn();
            }
        }
    }

    fn repeat_headers(&mut self, item: &Next) {
        if item.size.repeats.is_none() {
            return;
        }
        let units = &self.measures[item.slot].units;
        let first = item.size.table;
        let count = units[first..].iter().take_while(|unit| unit.repeats == Some(true) && unit.table == first).count();
        let height: f32 = units[first..first + count].iter().map(|unit| unit.height).sum();
        if item.index < first + count || self.y + height + item.size.height > self.frame.bottom {
            return;
        }
        for (offset, unit) in units[first..first + count].iter().enumerate() {
            self.places.push(Place { slot: item.slot, unit: first + offset, page: self.page, column: self.column, y: self.y, height: unit.height, skip: 0.0, lines: 0..1, repeated: true });
            self.y += unit.height;
        }
    }
}
