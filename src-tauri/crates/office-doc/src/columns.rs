use crate::node::Node;
use crate::units::{CellBox, Unit};
use office_paint::Color;
use std::ops::Range;

const GAP: f32 = 32.0;
const LINE: Color = Color::rgb(0xe1, 0xe5, 0xee);
const USUAL_COUNT: f64 = 2.0;
const MOST_COLUMNS: f64 = 12.0;
const SLACK: f32 = 0.01;

struct Strip {
    unit: usize,
    line: usize,
    top: f32,
    bottom: f32,
}

pub struct Column {
    from: (usize, usize),
    to: (usize, usize),
    top: f32,
}

pub struct RunOfColumns {
    pub height: f32,
    pub columns: Vec<Column>,
}

pub struct Sections {
    pub count: usize,
    pub width: f32,
}

fn strips(units: &[(f32, Unit)]) -> Vec<Strip> {
    let mut strips = Vec::new();
    for (unit, (y, body)) in units.iter().enumerate() {
        let lines = body.text().map_or(&[][..], |text| &text.lines);
        if lines.len() < 2 {
            strips.push(Strip { unit, line: 0, top: *y, bottom: y + body.height.max(body.reach) });
            continue;
        }
        for (line, spot) in lines.iter().enumerate() {
            let top = if line == 0 { 0.0 } else { spot.top };
            let bottom = if line + 1 == lines.len() { body.height } else { spot.bottom };
            strips.push(Strip { unit, line, top: y + top, bottom: y + bottom });
        }
    }
    strips
}

fn filled(strips: &[Strip], height: f32) -> Vec<Range<usize>> {
    let mut columns: Vec<Range<usize>> = Vec::new();
    for (index, strip) in strips.iter().enumerate() {
        match columns.last_mut().filter(|column| strip.bottom - strips[column.start].top <= height + SLACK) {
            Some(column) => column.end = index + 1,
            None => columns.push(index..index + 1),
        }
    }
    columns
}

fn balanced(strips: &[Strip], count: usize) -> Vec<Range<usize>> {
    let total = strips.last().map_or(0.0, |last| last.bottom) - strips.first().map_or(0.0, |first| first.top);
    let mut height = strips.iter().map(|strip| strip.bottom - strip.top).fold(total / count as f32, f32::max);
    loop {
        let columns = filled(strips, height);
        if columns.len() <= count {
            return columns;
        }
        let taller = columns[..columns.len() - 1].iter().map(|column| strips[column.end].bottom - strips[column.start].top);
        height = taller.fold(f32::MAX, f32::min).max(height + SLACK);
    }
}

impl Column {
    fn of(strips: &[Strip]) -> Option<Self> {
        let (first, last) = (strips.first()?, strips.last()?);
        Some(Self { from: (first.unit, first.line), to: (last.unit, last.line), top: first.top })
    }

    pub fn keep(&self, units: Vec<(f32, Unit)>) -> Vec<(f32, Unit)> {
        let inside = units.into_iter().enumerate().filter(|(index, _)| (self.from.0..=self.to.0).contains(index));
        inside.map(|(index, (y, mut unit))| {
            let whole = unit.lines();
            let from = if index == self.from.0 { self.from.1 } else { 0 };
            let to = if index == self.to.0 { self.to.1 + 1 } else { whole.end };
            unit.part = (whole != (from..to)).then_some(from..to);
            (y - self.top, unit)
        }).collect()
    }
}

impl Sections {
    pub fn of(node: &Node, room: f32) -> Self {
        let count = node.number("count").unwrap_or(USUAL_COUNT).clamp(1.0, MOST_COLUMNS) as usize;
        Self { count, width: ((room - GAP * (count - 1) as f32) / count as f32).max(1.0) }
    }

    pub fn runs(&mut self, units: &[(f32, Unit)], tall: f32) -> Vec<RunOfColumns> {
        let strips = strips(units);
        let mut left = &strips[..];
        let mut runs = Vec::new();
        while !left.is_empty() {
            let mut columns = filled(left, tall);
            if columns.len() <= self.count {
                columns = balanced(left, self.count);
            }
            columns.truncate(self.count);
            let height = columns.iter().map(|column| left[column.end - 1].bottom - left[column.start].top).fold(0.0, f32::max);
            runs.push(RunOfColumns { height, columns: columns.iter().filter_map(|column| Column::of(&left[column.clone()])).collect() });
            left = &left[columns.last().map_or(left.len(), |last| last.end)..];
        }
        runs
    }

    pub fn cell(&self, index: usize, (height, ruled): (f32, bool), units: Vec<(f32, Unit)>) -> CellBox {
        let x = index as f32 * (self.width + GAP);
        let mut cell = CellBox::plain(x, self.width + GAP / 2.0, height, units);
        cell.borders[1] = ruled.then_some((1, LINE));
        cell
    }
}
