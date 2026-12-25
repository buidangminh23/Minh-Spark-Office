use super::axes::{Range, Slots, PERCENT};
use super::board::{closed, track, words, Board, Side, TEXT, WHITE};
use super::chart::Chart;
use super::lines::draw_lines;
use super::axes::shown;

const UP: &str = "#16a34a";
const DOWN: &str = "#dc2626";
const LINK: &str = "#94a3b8";
const LAST: &str = "Cuối kỳ";
const SHADE: f64 = 0.18;

pub(super) fn shade(color: &str, amount: f64) -> String {
    let value = u32::from_str_radix(color.trim_start_matches('#'), 16).unwrap_or_default();
    let part = |shift: u32| (f64::from(value >> shift & 255) + amount * 255.0).round().clamp(0.0, 255.0) as u8;
    format!("#{:02x}{:02x}{:02x}", part(16), part(8), part(0))
}

fn is_stacked(chart: &Chart) -> bool {
    chart.kind.contains("stacked") || chart.is_percent()
}

pub(super) fn value_range(chart: &Chart) -> Range {
    let rows = 0..chart.data.categories.len();
    let depths = |row: usize| chart.data.series.iter().map(|series| series.values[row].min(0.0)).sum::<f64>();
    if chart.is_percent() {
        return PERCENT;
    }
    if !is_stacked(chart) {
        return Range::of(chart.data.all().collect::<Vec<_>>().into_iter());
    }
    Range::of(rows.flat_map(|row| [depths(row), chart.data.total(row)]).collect::<Vec<_>>().into_iter())
}

pub(super) fn part_of(value: f64, total: f64) -> f64 {
    if total > 0.0 { value.max(0.0) / total * 100.0 } else { 0.0 }
}

struct Bar {
    ends: (f64, f64),
    side: (f64, f64),
    label: String,
    is_stacked: bool,
}

fn put_bar(board: &mut Board, bar: &Bar, (across, labels, color): (bool, bool, &str)) {
    let ((from, to), (side, width)) = (bar.ends, bar.side);
    let (low, long) = (from.min(to), (to - from).abs());
    board.block(if across { [low, side, long, width] } else { [side, low, width, long] }, color);
    if !labels || long <= 14.0 {
        return;
    }
    let (middle, center) = (side + width / 2.0, (from + to) / 2.0);
    let (at, look) = match (bar.is_stacked, across) {
        (true, true) => ((center, middle), words(Side::Middle, 10.0, WHITE, 400)),
        (true, false) => ((middle, center), words(Side::Middle, 10.0, WHITE, 400)),
        (false, true) => ((to + 6.0, middle), words(Side::Start, 10.0, TEXT, 400)),
        (false, false) => ((middle, to - 9.0), words(Side::Middle, 10.0, TEXT, 400)),
    };
    board.write(&bar.label, at, look);
}

pub(super) fn bars(chart: &Chart, board: &mut Board, across: bool) {
    let is_combo = chart.kind == "combo";
    let shown_series = if is_combo { &chart.data.series[..1] } else { &chart.data.series[..] };
    let range = if is_combo { Range::of(chart.data.first(0).iter().copied()) } else { value_range(chart) };
    let scale = chart.value_axis(board, range, across);
    let slots = chart.name_axis(board, chart.data.categories.iter(), across);
    let (is_stacked, group) = (is_stacked(chart), slots.size * 0.72);
    let wide = if is_stacked { group } else { group / shown_series.len() as f64 };
    for row in 0..chart.data.categories.len() {
        let (mut above, mut below) = (0.0, 0.0);
        for (index, series) in shown_series.iter().enumerate() {
            let raw = series.values[row];
            let value = if chart.is_percent() { part_of(raw, chart.data.total(row)) } else { raw };
            let end = if value < 0.0 { &mut below } else { &mut above };
            let from = if is_stacked { std::mem::replace(end, *end + value) } else { 0.0 };
            let start = slots.center(row) - group / 2.0 + if is_stacked { 0.0 } else { wide * index as f64 };
            let label = if chart.is_percent() { format!("{}%", value.round()) } else { shown(raw) };
            let bar = Bar { ends: (scale.at(from), scale.at(from + value)), side: (start, if is_stacked { wide } else { wide - 2.0 }), label, is_stacked };
            put_bar(board, &bar, (across, chart.labels, chart.color(index)));
        }
    }
    if is_combo && chart.data.series.len() > 1 {
        let rest = &chart.data.series[1..];
        let scale = chart.right_axis(board, Range::of(rest.iter().flat_map(|series| series.values.iter().copied())));
        draw_lines(chart, board, (1, scale, slots));
    }
}

pub(super) fn solid(chart: &Chart, board: &mut Board) {
    let scale = chart.value_axis(board, value_range(chart), false);
    let slots = chart.name_axis(board, chart.data.categories.iter(), false);
    let group = slots.size * 0.7;
    let wide = group / chart.data.series.len() as f64;
    let depth = (wide * 0.4).min(14.0);
    let (width, rise) = (wide - depth * 0.6, depth * 0.7);
    for row in 0..chart.data.categories.len() {
        for (index, series) in chart.data.series.iter().enumerate() {
            let (left, zero, end) = (slots.center(row) - group / 2.0 + wide * index as f64, scale.at(0.0), scale.at(series.values[row]));
            let (top, bottom, right) = (zero.min(end), zero.max(end), left + width);
            let color = chart.color(index);
            board.fill(&closed(&[(left, top), (left + depth, top - rise), (right + depth, top - rise), (right, top)]), &shade(color, SHADE), 1.0);
            board.fill(&closed(&[(right, top), (right + depth, top - rise), (right + depth, bottom - rise), (right, bottom)]), &shade(color, -SHADE), 1.0);
            board.block([left, top, width, bottom - top], color);
            if chart.labels {
                board.write(&shown(series.values[row]), (left + width / 2.0, top - depth - 6.0), words(Side::Middle, 10.0, TEXT, 400));
            }
        }
    }
}

fn step(chart: &Chart, board: &mut Board, (slots, row): (Slots, usize), (from, to, color): (f64, f64, &str)) {
    let width = slots.size * 0.6;
    board.block([slots.center(row) - width / 2.0, from.min(to), width, (to - from).abs().max(1.0)], color);
    if row < chart.data.categories.len() {
        board.dashes(&track(&[(slots.center(row) + width / 2.0, to), (slots.center(row + 1) - width / 2.0, to)]), LINK);
    }
}

pub(super) fn waterfall(chart: &Chart, board: &mut Board) {
    let values = chart.data.first(0);
    let sums: Vec<f64> = values.iter().scan(0.0, |sum, value| { *sum += value; Some(*sum) }).collect();
    let scale = chart.value_axis(board, Range::of(sums.iter().copied()), false);
    let last = LAST.to_owned();
    let names: Vec<String> = chart.data.categories.iter().cloned().chain([last]).collect();
    let slots = chart.name_axis(board, names.iter(), false);
    let label = |board: &mut Board, value: f64, (row, top): (usize, f64)| if chart.labels { board.write(&shown(value), (slots.center(row), top - 9.0), words(Side::Middle, 10.0, TEXT, 400)) };
    let mut before = 0.0;
    for (row, (value, sum)) in values.iter().zip(&sums).enumerate() {
        let ends = (scale.at(before), scale.at(*sum));
        let color = if row == 0 { chart.color(0) } else if *value >= 0.0 { UP } else { DOWN };
        step(chart, board, (slots, row), (ends.0, ends.1, color));
        label(board, *value, (row, ends.0.min(ends.1)));
        before = *sum;
    }
    let ends = (scale.at(0.0), scale.at(before));
    step(chart, board, (slots, values.len()), (ends.0, ends.1, chart.color(1)));
    label(board, before, (values.len(), ends.0.min(ends.1)));
}

pub(super) fn plan(chart: &Chart, board: &mut Board) {
    let (starts, lengths) = (chart.data.first(0), chart.data.first(1));
    let ends = |row: usize| starts[row] + lengths.get(row).copied().unwrap_or_default();
    let range = Range::between(super::axes::lowest(starts.iter().copied()).min(0.0), super::axes::highest((0..starts.len()).map(ends)).max(1.0));
    let scale = chart.across_axis(board, range);
    let slots = chart.name_axis(board, chart.data.categories.iter(), true);
    let tall = slots.size * 0.56;
    for (row, start) in starts.iter().enumerate() {
        let (from, to) = (scale.at(*start), scale.at(ends(row)));
        board.block([from, slots.center(row) - tall / 2.0, (to - from).max(2.0), tall], chart.color(row));
        if chart.labels {
            board.write(&format!("{} ngày", shown(ends(row) - start)), (to + 6.0, slots.center(row)), words(Side::Start, 10.0, TEXT, 400));
        }
    }
}
