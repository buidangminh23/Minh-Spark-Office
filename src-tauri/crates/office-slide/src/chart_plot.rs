use crate::board::{Anchor, Board, Ink};
use crate::charts::{grouped, Axis, Chart, ChartKind};
use office_paint::{Color, Rect};

const TEXT: Color = Color::rgb(70, 70, 70);
const GRID: Color = Color::rgb(210, 210, 210);
const FRAME: Color = Color::rgb(136, 136, 136);
const SIZE: f32 = 11.0;
const HAIR: f32 = 0.7;
const DIGITS: usize = 8;
const TICK_LIMIT: usize = 100;
const LEGEND_ROW: f32 = 15.0;
const MARKER: f64 = 5.0;

struct Scale {
    least: f64,
    most: f64,
    ticks: Vec<f64>,
}

impl Scale {
    fn of(values: impl IntoIterator<Item = f64>, axis: &Axis, intervals: f64) -> Self {
        let (low, high) = values.into_iter().fold((0.0_f64, 0.0_f64), |(low, high), value| (low.min(value), high.max(value)));
        let low = axis.least.unwrap_or(low);
        let high = Some(axis.most.unwrap_or(high)).filter(|high| *high > low).unwrap_or(low + 1.0);
        let estimate = (high - low) / intervals;
        let unit = 10_f64.powf(estimate.log10().floor());
        let nice = [1.0, 2.0, 5.0, 10.0].into_iter().find(|step| step * unit >= estimate).unwrap_or(10.0) * unit;
        let step = axis.step.filter(|step| *step > 0.0).unwrap_or(nice);
        let least = axis.least.unwrap_or((low / step).floor() * step);
        let most = axis.most.unwrap_or((high / step).ceil() * step);
        let ticks = (0..TICK_LIMIT).map(|index| least + index as f64 * step).take_while(|tick| *tick <= most + step * 1e-8).collect();
        Self { least, most, ticks }
    }

    fn share(&self, value: f64) -> f32 {
        let span = self.most - self.least;
        ((value - self.least) / if span == 0.0 { 1.0 } else { span }) as f32
    }
}

struct Plot<'c> {
    chart: &'c Chart,
    area: Rect,
    across: Scale,
    up: Scale,
}

impl Plot<'_> {
    fn x(&self, value: f64) -> f32 {
        self.area.x + self.across.share(value) * self.area.width
    }

    fn y(&self, value: f64) -> f32 {
        self.area.bottom() - self.up.share(value) * self.area.height
    }

    fn band(&self) -> f32 {
        self.area.width / self.chart.categories.len().max(1) as f32
    }

    fn dots(&self, board: &mut Board) {
        for series in &self.chart.series {
            let points: Vec<_> = series.values.iter().enumerate().map(|(index, value)| (self.x(series.across_at(index)), self.y(*value))).collect();
            if series.has_line {
                board.line(&points, 1.5, series.color());
            }
            let radius = (series.marker.unwrap_or(MARKER) / 2.0) as f32;
            points.iter().filter(|_| radius > 0.0).for_each(|point| board.dot(*point, radius, series.color()));
        }
    }

    fn columns(&self, board: &mut Board) {
        let chart = self.chart;
        let slot = self.band() / (1.0 + chart.gap / 100.0) as f32;
        let bar = if chart.is_stacked { slot } else { slot / chart.series.len().max(1) as f32 };
        for index in 0..chart.categories.len() {
            let (positive, negative) = sums(chart, index);
            let (mut above, mut below) = (0.0, 0.0);
            let left = self.area.x + (index as f32 + 0.5) * self.band() - slot / 2.0;
            for (order, series) in chart.series.iter().enumerate() {
                let raw = series.value(index);
                let value = if chart.is_percent && raw != 0.0 { raw / if raw > 0.0 { positive } else { -negative } } else { raw };
                let side = if value > 0.0 { &mut above } else { &mut below };
                let start = if chart.is_stacked { *side } else { 0.0 };
                *side += value;
                let (from, to) = (self.y(start), self.y(start + value));
                let x = left + if chart.is_stacked { 0.0 } else { order as f32 * bar };
                board.round(Rect::new(x, from.min(to), bar, (from - to).abs()), 0.0, series.color());
            }
        }
    }

    fn axes(&self, board: &mut Board) {
        let (area, ink) = (self.area, Ink::new(SIZE, TEXT));
        for tick in &self.up.ticks {
            let y = self.y(*tick);
            if self.chart.y.grid != Some(false) {
                board.line(&[(area.x, y), (area.right(), y)], HAIR, GRID);
            }
            board.label(&tick_label(self.chart, *tick), ink, Anchor::End, (area.x - 5.0, y + SIZE * 0.35));
        }
        if self.chart.is(ChartKind::Scatter) {
            for tick in &self.across.ticks {
                let x = self.x(*tick);
                if self.chart.x.grid == Some(true) {
                    board.line(&[(x, area.y), (x, area.bottom())], HAIR, GRID);
                }
                board.label(&grouped(*tick, DIGITS), ink, Anchor::Middle, (x, area.bottom() + 14.0));
            }
        } else {
            for (index, name) in self.chart.categories.iter().enumerate() {
                board.label(name, ink, Anchor::Middle, (area.x + (index as f32 + 0.5) * self.band(), area.bottom() + 14.0));
            }
        }
        board.line(&[(area.x, area.y), (area.x, area.bottom()), (area.right(), area.bottom())], HAIR, FRAME);
    }
}

fn sums(chart: &Chart, index: usize) -> (f64, f64) {
    chart.series.iter().map(|series| series.value(index)).fold((0.0, 0.0), |(positive, negative), value| (positive + value.max(0.0), negative + value.min(0.0)))
}

fn tick_label(chart: &Chart, tick: f64) -> String {
    if chart.is_percent { format!("{}%", (tick * 100.0).round()) } else { grouped(tick, DIGITS) }
}

fn legend(chart: &Chart, width: f32) -> (Vec<(f32, usize)>, usize) {
    if !chart.legend.unwrap_or(chart.series.len() > 1) || chart.series.is_empty() {
        return (Vec::new(), 0);
    }
    let mut rows: Vec<(Vec<f32>, f32)> = vec![(Vec::new(), 0.0)];
    for series in &chart.series {
        let size = 18.0 + series.name.encode_utf16().count() as f32 * 5.8;
        if rows.last().is_some_and(|(_, used)| *used > 0.0 && used + size > width - 10.0) {
            rows.push((Vec::new(), 0.0));
        }
        if let Some((places, used)) = rows.last_mut() {
            places.push(*used);
            *used += size;
        }
    }
    let count = rows.len();
    let centred = rows.into_iter().enumerate().flat_map(|(row, (places, used))| places.into_iter().map(move |x| (x + ((width - used + 8.0) / 2.0).max(0.0), row)));
    (centred.collect(), count)
}

fn up_scale(chart: &Chart) -> Scale {
    let totals = (0..chart.categories.len()).map(|index| sums(chart, index));
    if !chart.is_stacked || chart.is(ChartKind::Scatter) {
        return Scale::of(chart.series.iter().flat_map(|series| series.values.iter().copied()), &chart.y, 6.0);
    }
    if chart.is_percent {
        let low = if totals.into_iter().any(|(_, negative)| negative < 0.0) { -1.0 } else { 0.0 };
        return Scale::of([low, 1.0], &chart.y, 6.0);
    }
    Scale::of(totals.flat_map(|(positive, negative)| [positive, negative]), &chart.y, 6.0)
}

pub fn paint_plot(chart: &Chart, board: &mut Board, (width, height): (f32, f32)) {
    let up = up_scale(chart);
    let scattered = chart.is(ChartKind::Scatter);
    let points = chart.series.iter().filter(|_| scattered).flat_map(|series| (0..series.values.len()).map(|index| series.across_at(index)));
    let across = Scale::of(points, &chart.x, 8.0);
    let (places, rows) = legend(chart, width);
    let widest = up.ticks.iter().map(|tick| tick_label(chart, *tick).len() as f32 * 6.5 + 8.0).fold(20.0, f32::max);
    let left = (width * 0.4).min(widest + if chart.y.title.is_empty() { 0.0 } else { 16.0 });
    let top = if chart.title.is_empty() { 8.0 } else { 31.0 };
    let bottom = (height - 24.0 - rows as f32 * LEGEND_ROW - if chart.x.title.is_empty() { 0.0 } else { 18.0 }).max(top + 1.0);
    let area = Rect::new(left, top, (width - 12.0 - left).max(1.0), bottom - top);
    let plot = Plot { chart, area, across, up };
    if !chart.title.is_empty() {
        board.label(&chart.title, Ink::new(15.0, TEXT), Anchor::Middle, (width / 2.0, 19.0));
    }
    plot.axes(board);
    board.clipped(area, |board| if scattered { plot.dots(board) } else { plot.columns(board) });
    board.label(&chart.x.title, Ink::new(12.0, TEXT), Anchor::Middle, (area.x + area.width / 2.0, bottom + 31.0));
    if !chart.y.title.is_empty() {
        board.upright(&chart.y.title, Ink::new(12.0, TEXT), (12.0, area.y + area.height / 2.0));
    }
    for (series, (x, row)) in chart.series.iter().zip(places) {
        let y = height - 5.0 - (rows - 1 - row) as f32 * LEGEND_ROW;
        if scattered { board.dot((x + 3.0, y - 4.0), 3.0, series.color()) } else { board.round(Rect::new(x, y - 8.0, 8.0, 8.0), 0.0, series.color()) }
        board.label(&series.name, Ink::new(SIZE, TEXT), Anchor::Start, (x + 11.0, y));
    }
}
