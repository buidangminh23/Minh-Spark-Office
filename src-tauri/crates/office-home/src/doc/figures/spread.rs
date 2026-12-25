use super::axes::{highest, lowest, shown, Range, Scale};
use super::bars::shade;
use super::board::{track, words, Board, Point, Side, MUTED, TEXT, WHITE};
use super::chart::Chart;

const UP: &str = "#16a34a";
const DOWN: &str = "#dc2626";
const FEWEST_BINS: usize = 3;
const WHISKER: f64 = 1.5;

pub(super) fn stock(chart: &Chart, board: &mut Board) {
    let series = [0, 1, 2, 3].map(|index| chart.data.first(index));
    let scale = chart.value_axis(board, Range::between(lowest(chart.data.all()), highest(chart.data.all())), false);
    let slots = chart.name_axis(board, chart.data.categories.iter(), false);
    let body = slots.size * 0.5;
    for row in 0..chart.data.categories.len() {
        let [open, high, low, close] = series.map(|values| values.get(row).copied().unwrap_or_default());
        let (color, x) = (if close >= open { UP } else { DOWN }, slots.center(row));
        board.line(&track(&[(x, scale.at(high)), (x, scale.at(low))]), color, 1.5);
        let (top, bottom) = (scale.at(open.max(close)), scale.at(open.min(close)));
        board.block([x - body / 2.0, top, body, (bottom - top).max(1.5)], color);
    }
}

pub(super) fn histogram(chart: &Chart, board: &mut Board) {
    let values = chart.data.first(0);
    let (min, max) = (lowest(values.iter().copied()), highest(values.iter().copied()));
    let bins = (((values.len() as f64).log2() + 1.0).ceil() as usize).max(FEWEST_BINS);
    let wide = if max > min { (max - min) / bins as f64 } else { 1.0 / bins as f64 };
    let mut counts = vec![0_u32; bins];
    values.iter().for_each(|value| counts[(((value - min) / wide) as usize).min(bins - 1)] += 1);
    let most = f64::from(counts.iter().copied().max().unwrap_or(1));
    let scale = chart.value_axis(board, Range::around(0.0, most, 4.0), false);
    let step = chart.area.size().0 / bins as f64;
    for (index, count) in counts.iter().enumerate() {
        let (x, top) = (chart.area.left + index as f64 * step, scale.at(f64::from(*count)));
        board.block([x + 1.0, top, step - 2.0, scale.at(0.0) - top], chart.color(0));
        let edge = |at: usize| shown(min + at as f64 * wide);
        board.write(&format!("{} – {}", edge(index), edge(index + 1)), (x + step / 2.0, chart.area.bottom + 14.0), words(Side::Middle, 10.0, MUTED, 400));
        if chart.labels && *count > 0 {
            board.write(&count.to_string(), (x + step / 2.0, top - 9.0), words(Side::Middle, 10.0, TEXT, 400));
        }
    }
}

pub(super) fn pareto(chart: &Chart, board: &mut Board) {
    let mut rows: Vec<(&String, f64)> = chart.data.categories.iter().zip(chart.data.first(0).iter().map(|value| value.max(0.0))).collect();
    rows.sort_by(|first, next| next.1.total_cmp(&first.1));
    let total = Some(rows.iter().map(|row| row.1).sum::<f64>()).filter(|total| *total > 0.0).unwrap_or(1.0);
    let scale = chart.value_axis(board, Range::from_zero(0.0, rows[0].1), false);
    let slots = chart.name_axis(board, rows.iter().map(|row| row.0).collect::<Vec<_>>().into_iter(), false);
    let share = |part: f64| chart.area.bottom - part * chart.area.size().1;
    for tick in 0..=5 {
        let part = f64::from(tick) / 5.0;
        board.write(&format!("{}%", tick * 20), (chart.area.right + 6.0, share(part)), words(Side::Start, 10.0, MUTED, 400));
    }
    let (mut sum, mut points) = (0.0, Vec::with_capacity(rows.len()));
    for (index, (_, value)) in rows.iter().enumerate() {
        let (x, top) = (slots.center(index), scale.at(*value));
        board.block([x - slots.size * 0.36, top, slots.size * 0.72, scale.at(0.0) - top], chart.color(0));
        sum += value;
        points.push((x, share(sum / total)));
    }
    board.line(&track(&points), chart.color(1), 2.5);
    points.iter().for_each(|point| board.dot(*point, 3.5, chart.color(1)));
}

fn quantile(sorted: &[f64], part: f64) -> f64 {
    let at = (sorted.len() - 1) as f64 * part;
    let low = at as usize;
    let next = sorted[(low + 1).min(sorted.len() - 1)];
    sorted[low] + (next - sorted[low]) * at.fract()
}

fn put_box(board: &mut Board, sorted: &[f64], scale: Scale, (x, wide, color): (f64, f64, &str)) {
    let [first, middle, third] = [0.25, 0.5, 0.75].map(|part| quantile(sorted, part));
    let fence = (third - first) * WHISKER;
    let is_near = |value: &f64| (first - fence..=third + fence).contains(value);
    let near = || sorted.iter().copied().filter(is_near);
    let (low, high, edge) = (scale.at(lowest(near())), scale.at(highest(near())), shade(color, -0.25));
    let (top, bottom) = (scale.at(third), scale.at(first));
    let mut line = |points: &[Point], width: f64| board.line(&track(points), &edge, width);
    line(&[(x, low), (x, bottom)], 1.5);
    line(&[(x, top), (x, high)], 1.5);
    line(&[(x - wide / 4.0, low), (x + wide / 4.0, low)], 1.5);
    line(&[(x - wide / 4.0, high), (x + wide / 4.0, high)], 1.5);
    let (left, right) = (x - wide / 2.0, x + wide / 2.0);
    let frame = super::board::closed(&[(left, top), (right, top), (right, bottom), (left, bottom)]);
    board.fill(&frame, color, 0.75);
    board.line(&frame, &edge, 1.5);
    board.line(&track(&[(left, scale.at(middle)), (right, scale.at(middle))]), &edge, 2.5);
    let mean = sorted.iter().sum::<f64>() / sorted.len() as f64;
    board.write("×", (x, scale.at(mean)), words(Side::Middle, 13.0, WHITE, 700));
    sorted.iter().filter(|value| !is_near(value)).for_each(|value| board.ring((x, scale.at(*value)), 3.0, ("none", &edge, 1.5)));
}

pub(super) fn boxes(chart: &Chart, board: &mut Board) {
    let scale = chart.value_axis(board, Range::between(lowest(chart.data.all()), highest(chart.data.all())), false);
    let slots = chart.name_axis(board, chart.data.series.iter().map(|series| &series.name), false);
    for (index, series) in chart.data.series.iter().enumerate() {
        let mut sorted: Vec<f64> = series.values.iter().enumerate().filter(|(row, _)| !series.missing.contains(row)).map(|(_, value)| *value).collect();
        sorted.sort_by(f64::total_cmp);
        if !sorted.is_empty() {
            put_box(board, &sorted, scale, (slots.center(index), slots.size * 0.4, chart.color(index)));
        }
    }
}
