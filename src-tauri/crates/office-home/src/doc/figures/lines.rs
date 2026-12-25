use super::axes::{highest, lowest, shown, Range, Scale, Slots};
use super::bars::{part_of, value_range};
use super::board::{closed, smooth, track, words, Board, Point, Side, TEXT, WHITE};
use super::chart::Chart;
use super::data::number;

const LARGEST_BUBBLE: f64 = 34.0;

struct Layer {
    lower: Vec<f64>,
    upper: Vec<f64>,
}

fn layers(chart: &Chart, skipped: usize) -> Vec<Layer> {
    let is_stacked = matches!(chart.kind.as_str(), "area-stacked" | "area-percent");
    let mut sums = vec![0.0; chart.data.categories.len()];
    let layer = |series: &super::data::Series| {
        let value = |row: usize| if chart.is_percent() { part_of(series.values[row], chart.data.total(row)) } else { series.values[row] };
        let values: Vec<f64> = (0..sums.len()).map(value).collect();
        if !is_stacked {
            return Layer { lower: vec![0.0; values.len()], upper: values };
        }
        let lower = sums.clone();
        sums.iter_mut().zip(values).for_each(|(sum, value)| *sum += value.max(0.0));
        Layer { lower, upper: sums.clone() }
    };
    chart.data.series[skipped..].iter().map(layer).collect()
}

pub(super) fn draw_lines(chart: &Chart, board: &mut Board, (skipped, scale, slots): (usize, Scale, Slots)) {
    let is_area = chart.kind.starts_with("area");
    let is_stacked = is_area && chart.kind != "area";
    let layers = layers(chart, skipped);
    let along = |values: &[f64]| values.iter().enumerate().map(|(row, value)| (slots.center(row), scale.at(*value))).collect::<Vec<Point>>();
    let order: Vec<usize> = if is_stacked { (0..layers.len()).rev().collect() } else { (0..layers.len()).collect() };
    for index in order {
        let (points, color) = (along(&layers[index].upper), chart.color(index + skipped));
        if is_area {
            let edge: Vec<Point> = points.iter().copied().chain(along(&layers[index].lower).into_iter().rev()).collect();
            board.fill(&closed(&edge), color, if is_stacked { 0.85 } else { 0.3 });
        }
        board.line(&if chart.kind == "line-smooth" { smooth(&points) } else { track(&points) }, color, 2.5);
        if !is_area {
            points.iter().for_each(|point| board.ring(*point, 3.5, (WHITE, color, 2.0)));
        }
        if chart.labels {
            for (value, (x, y)) in chart.data.series[index + skipped].values.iter().zip(&points) {
                board.write(&shown(*value), (*x, y - 12.0), words(Side::Middle, 10.0, TEXT, 400));
            }
        }
    }
}

pub(super) fn lines(chart: &Chart, board: &mut Board) {
    let scale = chart.value_axis(board, value_range(chart), false);
    let slots = chart.name_axis(board, chart.data.categories.iter(), false);
    draw_lines(chart, board, (0, scale, slots));
}

fn places(chart: &Chart) -> Vec<(usize, f64)> {
    chart.data.categories.iter().enumerate().filter_map(|(row, name)| Some((row, number(name)?))).collect()
}

pub(super) fn scatter(chart: &Chart, board: &mut Board) {
    let places = places(chart);
    let scale = chart.value_axis(board, value_range(chart), false);
    let across = chart.across_axis(board, Range::of(places.iter().map(|place| place.1)));
    for (index, series) in chart.data.series.iter().enumerate() {
        places.iter().for_each(|(row, x)| board.dot((across.at(*x), scale.at(series.values[*row])), 5.0, chart.color(index)));
    }
}

pub(super) fn curves(chart: &Chart, board: &mut Board) {
    let mut places = places(chart);
    places.sort_by(|first, next| first.1.total_cmp(&next.1));
    let across = chart.across_axis(board, Range::between(lowest(places.iter().map(|place| place.1)), highest(places.iter().map(|place| place.1))));
    let scale = chart.value_axis(board, value_range(chart), false);
    for (index, series) in chart.data.series.iter().enumerate().filter(|_| !places.is_empty()) {
        let points: Vec<Point> = places.iter().map(|(row, x)| (across.at(*x), scale.at(series.values[*row]))).collect();
        board.line(&smooth(&points), chart.color(index), 2.5);
        points.iter().for_each(|point| board.dot(*point, 4.0, chart.color(index)));
    }
}

pub(super) fn bubbles(chart: &Chart, board: &mut Board) {
    let [across, up, sizes] = [0, 1, 2].map(|index| chart.data.first(index));
    let range = |values: &[f64]| Range::between(lowest(values.iter().copied()), highest(values.iter().copied()));
    let scale = chart.value_axis(board, range(up), false);
    let places = chart.across_axis(board, range(across));
    let largest = Some(highest(sizes.iter().map(|size| size.abs()))).filter(|size| *size > 0.0).unwrap_or(1.0);
    for (row, name) in chart.data.categories.iter().enumerate() {
        let of = |values: &[f64], usual: f64| values.get(row).copied().unwrap_or(usual);
        let point = (places.at(of(across, 0.0)), scale.at(of(up, 0.0)));
        let radius = ((of(sizes, 1.0).abs() / largest).max(0.0).sqrt() * LARGEST_BUBBLE).clamp(3.0, LARGEST_BUBBLE);
        board.body.push_str(r#"<g fill-opacity="0.7">"#);
        board.ring(point, radius, (chart.color(row), WHITE, 1.5));
        board.body.push_str("</g>");
        if chart.labels {
            board.write(name, point, words(Side::Middle, 11.0, WHITE, 600));
        }
    }
}
