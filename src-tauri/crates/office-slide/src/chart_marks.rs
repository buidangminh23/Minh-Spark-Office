use crate::board::{Anchor, Board, Ink};
use crate::charts::{significant, Axis, Chart, ChartKind, Series};
use office_paint::tiny_skia::{PathBuilder, Stroke};
use office_paint::{Color, Rect};
use std::f64::consts::{PI, TAU};

const VIEW: (f32, f32) = (400.0, 240.0);
const PLOT: (f64, f64, f64, f64) = (40.0, 30.0, 390.0, 190.0);
const AXIS_TITLE: f64 = 14.0;
const TEXT: Color = Color::rgb(71, 85, 105);
const TITLE: Color = Color::rgb(30, 41, 59);
const GRID: Color = Color::rgb(226, 232, 240);
const PIE: [Color; 8] = [Color::rgb(2, 132, 199), Color::rgb(22, 163, 74), Color::rgb(245, 158, 11), Color::rgb(220, 38, 38), Color::rgb(124, 58, 237), Color::rgb(13, 148, 136), Color::rgb(219, 39, 119), Color::rgb(100, 116, 139)];
const DIGITS: usize = 4;
const TICK_LIMIT: f64 = 100.0;
const CENTRE: (f64, f64) = (130.0, 120.0);
const RADIUS: f64 = 80.0;
const HOLE: f32 = 42.0;
const ARC_STEP: f64 = PI / 90.0;
const BUBBLE: u8 = 153;

type Span = (f64, f64);

fn label(board: &mut Board, text: &str, anchor: Anchor, (x, y): (f64, f64)) {
    board.label(text, Ink::new(10.0, TEXT), anchor, (x as f32, y as f32));
}

fn span(values: impl IntoIterator<Item = f64>, from_zero: bool) -> Span {
    let start = if from_zero { (0.0, 0.0) } else { (f64::INFINITY, f64::NEG_INFINITY) };
    let (low, high) = values.into_iter().fold(start, |(low, high), value| (low.min(value), high.max(value)));
    if !low.is_finite() { (0.0, 1.0) } else if high > low { (low, high) } else { (low, low + 1.0) }
}

fn bounded((low, high): Span, axis: &Axis, unit: f64) -> Span {
    let (from, to) = (axis.least.map(|value| value * unit), axis.most.map(|value| value * unit));
    let (start, end) = (from.unwrap_or(low), to.unwrap_or(high));
    match (from, to) {
        _ if end > start => (start, end),
        (_, None) => (start, start + unit),
        (None, _) => (end - unit, end),
        _ => (low, high),
    }
}

fn ticks((low, high): Span, step: f64, parts: &[f64]) -> Vec<f64> {
    let count = if step > 0.0 { ((high - low) / step + 1e-9).floor() } else { 0.0 };
    if !(1.0..=TICK_LIMIT).contains(&count) {
        return parts.iter().map(|part| low + (high - low) * part).collect();
    }
    (0..=count as usize).map(|index| low + index as f64 * step).collect()
}

fn along(value: f64, (low, high): Span, (from, to): Span) -> f64 {
    from + (to - from) * (value - low) / (high - low)
}

fn paint_pie(chart: &Chart, board: &mut Board, series: &Series) {
    let total: f64 = Some(series.values.iter().map(|value| value.max(0.0)).sum()).filter(|total| *total > 0.0).unwrap_or(1.0);
    let mut start = -PI / 2.0;
    for (index, raw) in series.values.iter().enumerate() {
        let (value, color) = (raw.max(0.0), PIE[index % PIE.len()]);
        let end = start + value / total * TAU;
        if value > 0.0 {
            slice(board, (start, end), color, value >= total);
        }
        start = end;
        let y = 40.0 + index as f64 * 16.0;
        board.round(Rect::new(240.0, y as f32, 9.0, 9.0), 0.0, color);
        let name = chart.categories.get(index).map_or("", String::as_str);
        label(board, &format!("{name}: {raw}"), Anchor::Start, (254.0, y + 8.0));
    }
    if chart.is(ChartKind::Doughnut) {
        board.dot((CENTRE.0 as f32, CENTRE.1 as f32), HOLE, Color::WHITE);
    }
}

fn slice(board: &mut Board, (start, end): Span, color: Color, is_whole: bool) {
    let centre = (CENTRE.0 as f32, CENTRE.1 as f32);
    if is_whole {
        return board.dot(centre, RADIUS as f32, color);
    }
    let steps = ((end - start) / ARC_STEP).ceil().max(1.0) as usize;
    let mut path = PathBuilder::new();
    path.move_to(centre.0, centre.1);
    for step in 0..=steps {
        let angle = start + (end - start) * step as f64 / steps as f64;
        path.line_to((CENTRE.0 + RADIUS * angle.cos()) as f32, (CENTRE.1 + RADIUS * angle.sin()) as f32);
    }
    path.close();
    if let Some(path) = path.finish() {
        board.fill(&path, color);
        board.stroke(&path, &Stroke::default(), Color::WHITE);
    }
}

struct Marks<'c> {
    chart: &'c Chart,
    left: f64,
    bottom: f64,
    count: usize,
    main: Span,
    second: Span,
    across: Span,
    is_flat: bool,
    is_scattered: bool,
}

impl<'c> Marks<'c> {
    fn of(chart: &'c Chart) -> Self {
        let (is_flat, is_scattered) = (chart.is(ChartKind::Bar), chart.is(ChartKind::Scatter));
        let count = chart.series.iter().map(|series| series.values.len()).fold(chart.categories.len().max(1), usize::max);
        let room = |title: &str| if title.is_empty() { 0.0 } else { AXIS_TITLE };
        let mut marks = Self { chart, left: PLOT.0 + room(&chart.y.title), bottom: PLOT.3 - room(&chart.x.title), count, main: (0.0, 1.0), second: (0.0, 1.0), across: (0.0, 1.0), is_flat, is_scattered };
        let sums: Vec<f64> = (0..count).filter(|_| marks.is_stacked()).flat_map(|index| marks.sums(index)).collect();
        let plain = chart.series.iter().filter(|series| !series.is_secondary && !(marks.is_stacked() && marks.is_bar(series)));
        marks.main = bounded(span(sums.into_iter().chain(plain.flat_map(|series| series.values.iter().copied())), true), marks.value_axis(), marks.unit());
        marks.second = span(chart.series.iter().filter(|series| series.is_secondary).flat_map(|series| series.values.iter().copied()), true);
        let points = span(chart.series.iter().flat_map(|series| (0..series.values.len()).map(|index| series.across_at(index))), false);
        marks.across = if is_scattered { bounded(points, &chart.x, 1.0) } else { points };
        marks
    }

    fn is_stacked(&self) -> bool {
        self.chart.is_stacked && !self.is_scattered
    }

    fn is_bar(&self, series: &Series) -> bool {
        !self.is_scattered && series.kind.or(self.chart.kind) != Some(ChartKind::Line)
    }

    fn unit(&self) -> f64 {
        if self.chart.is_percent { 100.0 } else { 1.0 }
    }

    fn value_axis(&self) -> &'c Axis {
        if self.is_flat { &self.chart.x } else { &self.chart.y }
    }

    fn bars(&self) -> impl Iterator<Item = &'c Series> + '_ {
        self.chart.series.iter().filter(|series| self.is_bar(series))
    }

    fn total(&self, index: usize) -> f64 {
        if !self.chart.is_percent {
            return 1.0;
        }
        Some(self.bars().map(|series| series.value(index).abs()).sum::<f64>() / 100.0).filter(|total| *total > 0.0).unwrap_or(1.0)
    }

    fn sums(&self, index: usize) -> [f64; 2] {
        let total = self.total(index);
        [1.0, -1.0].map(|sign| self.bars().map(|series| (sign * series.value(index)).max(0.0)).sum::<f64>() * sign / total)
    }

    fn at(&self, value: f64, is_secondary: bool) -> f64 {
        let span = if is_secondary { self.second } else { self.main };
        along(value, span, if self.is_flat { (self.left, PLOT.2) } else { (self.bottom, PLOT.1) })
    }

    fn slot(&self) -> f64 {
        (if self.is_flat { self.bottom - PLOT.1 } else { PLOT.2 - self.left }) / self.count as f64
    }

    fn grid(&self, board: &mut Board) {
        let axis = self.value_axis();
        for value in ticks(self.main, axis.step.unwrap_or(0.0) * self.unit(), &[0.0, 0.25, 0.5, 0.75, 1.0]) {
            let place = self.at(value, false);
            let (from, to) = if self.is_flat { ((place, PLOT.1), (place, self.bottom)) } else { ((self.left, place), (PLOT.2, place)) };
            if axis.grid != Some(false) {
                board.line(&[(from.0 as f32, from.1 as f32), (to.0 as f32, to.1 as f32)], 1.0, GRID);
            }
            let (anchor, spot) = if self.is_flat { (Anchor::Middle, (place, self.bottom + 12.0)) } else { (Anchor::End, (self.left - 4.0, place + 3.0)) };
            label(board, &significant(value, DIGITS), anchor, spot);
        }
    }

    fn names(&self, board: &mut Board) {
        if self.is_scattered {
            for value in ticks(self.across, self.chart.x.step.unwrap_or(0.0), &[0.0, 0.5, 1.0]) {
                label(board, &significant(value, DIGITS), Anchor::Middle, (along(value, self.across, (self.left, PLOT.2)), self.bottom + 12.0));
            }
            return;
        }
        for (index, name) in self.chart.categories.iter().enumerate() {
            let middle = self.slot() * (index as f64 + 0.5);
            let (anchor, spot) = if self.is_flat { (Anchor::End, (self.left - 4.0, PLOT.1 + middle + 3.0)) } else { (Anchor::Middle, (self.left + middle, self.bottom + 12.0)) };
            label(board, name, anchor, spot);
        }
    }

    fn series(&self, board: &mut Board) {
        let mut ends = vec![[0.0_f64; 2]; self.count];
        let bars = if self.is_stacked() { 1 } else { self.bars().count().max(1) };
        let size = self.slot() * 0.7 / bars as f64;
        let mut order = 0;
        for series in &self.chart.series {
            if !self.is_bar(series) {
                self.line(board, series);
                continue;
            }
            for (index, raw) in series.values.iter().enumerate() {
                let value = if self.is_stacked() { raw / self.total(index) } else { *raw };
                let side = &mut ends[index][usize::from(value < 0.0)];
                let base = if self.is_stacked() { *side } else { 0.0 };
                *side += value;
                let (one, two) = (self.at(base, series.is_secondary), self.at(base + value, series.is_secondary));
                let start = if self.is_flat { PLOT.1 } else { self.left } + self.slot() * (index as f64 + 0.15) + if self.is_stacked() { 0.0 } else { order as f64 * size };
                let (low, long) = (one.min(two) as f32, (one - two).abs() as f32);
                let area = if self.is_flat { Rect::new(low, start as f32, long, size as f32) } else { Rect::new(start as f32, low, size as f32, long) };
                board.round(area, 0.0, series.color());
            }
            order += 1;
        }
    }

    fn line(&self, board: &mut Board, series: &Series) {
        let across = |index: usize| if self.is_scattered { along(series.across_at(index), self.across, (self.left, PLOT.2)) } else { self.left + self.slot() * (index as f64 + 0.5) };
        let points: Vec<_> = series.values.iter().enumerate().map(|(index, value)| (across(index) as f32, self.at(*value, series.is_secondary) as f32)).collect();
        if !self.is_scattered || series.has_line {
            board.line(&points, 2.0, series.color());
        }
        let largest = self.chart.series.iter().filter_map(|series| series.bubbles.as_ref()).flatten().copied().fold(1.0, f64::max);
        for (index, point) in points.iter().enumerate() {
            match &series.bubbles {
                Some(sizes) => board.dot(*point, (3.0 + 15.0 * (sizes.get(index).copied().unwrap_or(0.0).max(0.0) / largest).sqrt()) as f32, series.color().with_alpha(BUBBLE)),
                None => board.dot(*point, 3.0, series.color()),
            }
        }
    }

    fn frame(&self, board: &mut Board) {
        let middle = (PLOT.1 + self.bottom) / 2.0;
        label(board, &self.chart.x.title, Anchor::Middle, ((self.left + PLOT.2) / 2.0, self.bottom + 26.0));
        if !self.chart.y.title.is_empty() {
            board.upright(&self.chart.y.title, Ink::new(10.0, TEXT), (12.0, middle as f32));
        }
        for (index, series) in self.chart.series.iter().enumerate().filter(|_| self.chart.legend != Some(false)) {
            let (x, y) = (40.0 + (index % 4) as f64 * 88.0, 212.0 + (index / 4) as f64 * 12.0);
            board.round(Rect::new(x as f32, y as f32, 9.0, 9.0), 0.0, series.color());
            label(board, &series.name, Anchor::Start, (x + 12.0, y + 8.0));
        }
    }

    fn is_limited(&self) -> bool {
        let limited = |axis: &Axis| axis.least.is_some() || axis.most.is_some();
        limited(self.value_axis()) || (self.is_scattered && limited(&self.chart.x))
    }
}

pub fn paint_marks(chart: &Chart, board: &mut Board, size: (f32, f32)) {
    board.fit(VIEW, size);
    if !chart.title.is_empty() {
        board.label(&chart.title, Ink::new(13.0, TITLE).bold(), Anchor::Middle, (VIEW.0 / 2.0, 16.0));
    }
    let Some(first) = chart.series.first() else { return };
    if chart.kind.is_some_and(ChartKind::is_round) {
        return paint_pie(chart, board, first);
    }
    let marks = Marks::of(chart);
    marks.grid(board);
    if marks.is_limited() {
        board.clipped(Rect::new(marks.left as f32, PLOT.1 as f32, (PLOT.2 - marks.left) as f32, (marks.bottom - PLOT.1) as f32), |board| marks.series(board));
    } else {
        marks.series(board);
    }
    marks.names(board);
    marks.frame(board);
}
