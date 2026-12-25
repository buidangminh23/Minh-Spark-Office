use super::axes::{highest, shown, Range};
use super::bars::shade;
use super::board::{closed, polar, sector, track, words, Board, Point, Side, MUTED, TEXT, WHITE};
use super::chart::Chart;
use std::f64::consts::PI;

const GRID: &str = "#e3e7ee";
const EMPTY: &str = "#e5e7eb";
const TOP: f64 = -PI / 2.0;
const FULL: f64 = PI * 2.0;
const RINGS: u32 = 4;
const LEVELS: [(f64, &str); 3] = [(0.4, "#dc2626"), (0.7, "#f59e0b"), (f64::INFINITY, "#16a34a")];

fn shares(chart: &Chart) -> (Vec<f64>, f64) {
    let values: Vec<f64> = chart.data.first(0).iter().map(|value| value.max(0.0)).collect();
    let total = values.iter().sum::<f64>();
    (values, if total > 0.0 { total } else { 1.0 })
}

fn side_of(turn: f64, slack: f64) -> Side {
    if turn < -slack { Side::End } else if turn > slack { Side::Start } else { Side::Middle }
}

fn pie_names(chart: &Chart, board: &mut Board, values: &[f64]) {
    let left = chart.area.left + chart.area.size().0 * 0.72;
    for (row, name) in chart.data.categories.iter().enumerate() {
        let y = chart.area.top + 20.0 + row as f64 * 24.0;
        board.block([left, y - 6.0, 12.0, 12.0], chart.color(row));
        board.write(&format!("{name}: {}", shown(values[row])), (left + 18.0, y), words(Side::Start, 12.0, TEXT, 400));
    }
}

pub(super) fn pie(chart: &Chart, board: &mut Board) {
    let ((values, total), (width, height)) = (shares(chart), chart.area.size());
    let center = (if chart.legend { chart.area.left + width * 0.36 } else { chart.area.middle().0 }, chart.area.middle().1);
    let radius = (if chart.legend { width * 0.33 } else { width / 2.0 }).min(height / 2.0) - 4.0;
    let inner = if chart.kind == "doughnut" { radius * 0.56 } else { 0.0 };
    let apart = if chart.kind == "pie-exploded" { (radius * 0.06).max(4.0) } else { 0.0 };
    let mut angle = TOP;
    for (row, value) in values.iter().enumerate() {
        let sweep = value / total * FULL;
        let middle = angle + sweep / 2.0;
        board.piece(&sector(polar(center, apart, middle), (inner, radius), (angle, sweep)), chart.color(row));
        if chart.labels && sweep > 0.25 {
            let reach = if inner > 0.0 { (radius + inner) / 2.0 } else { radius * 0.64 };
            board.write(&format!("{}%", (value / total * 100.0).round()), polar(center, reach, middle), words(Side::Middle, 12.0, WHITE, 700));
        }
        angle += sweep;
    }
    if inner > 0.0 {
        board.write(&shown(total), center, words(Side::Middle, 18.0, TEXT, 700));
    }
    if chart.legend {
        pie_names(chart, board, &values);
    }
}

pub(super) fn rose(chart: &Chart, board: &mut Board) {
    let ((values, _), center, (width, height)) = (shares(chart), chart.area.middle(), chart.area.size());
    let most = Some(highest(values.iter().copied())).filter(|most| *most > 0.0).unwrap_or(1.0);
    let radius = width.min(height) / 2.0 - 20.0;
    let sweep = FULL / values.len() as f64;
    (1..=RINGS).for_each(|ring| board.ring(center, radius * f64::from(ring) / f64::from(RINGS), ("none", GRID, 1.0)));
    for (row, value) in values.iter().enumerate() {
        let start = TOP + row as f64 * sweep;
        let middle = start + sweep / 2.0;
        board.piece(&sector(center, (0.0, (value / most).sqrt() * radius), (start, sweep)), chart.color(row));
        board.write(&chart.data.categories[row], polar(center, radius + 12.0, middle), words(side_of(middle.cos(), 0.2), 11.0, TEXT, 400));
    }
}

struct Slice<'a> {
    group: &'a str,
    name: &'a str,
    value: f64,
}

fn sun_ring(board: &mut Board, (center, reach): (Point, (f64, f64)), (start, sweep): (f64, f64), (color, name): (&str, &str)) {
    board.piece(&sector(center, reach, (start, sweep)), color);
    if sweep > 0.35 {
        board.write(name, polar(center, (reach.0 + reach.1) / 2.0, start + sweep / 2.0), words(Side::Middle, 11.0, WHITE, 600));
    }
}

pub(super) fn sunburst(chart: &Chart, board: &mut Board) {
    let ((values, total), center, (width, height)) = (shares(chart), chart.area.middle(), chart.area.size());
    let radius = width.min(height) / 2.0 - 4.0;
    let slices: Vec<Slice> = chart.data.categories.iter().zip(values).map(|(name, value)| {
        let mut parts = name.split(['>', '/']).map(str::trim);
        let group = parts.next().unwrap_or_default();
        Slice { group, name: parts.next_back().unwrap_or(group), value }
    }).collect();
    let mut groups: Vec<&str> = Vec::new();
    slices.iter().for_each(|slice| if !groups.contains(&slice.group) { groups.push(slice.group) });
    let mut angle = TOP;
    for (index, group) in groups.iter().enumerate() {
        let children: Vec<&Slice> = slices.iter().filter(|slice| slice.group == *group).collect();
        let sweep = |value: f64| value / total * FULL;
        let whole = sweep(children.iter().map(|child| child.value).sum());
        sun_ring(board, (center, (radius * 0.22, radius * 0.58)), (angle, whole), (chart.color(index), group));
        let mut inner = angle;
        for (at, child) in children.iter().enumerate() {
            if children.len() > 1 || child.name != *group {
                sun_ring(board, (center, (radius * 0.6, radius)), (inner, sweep(child.value)), (&shade(chart.color(index), 0.08 + at as f64 * 0.07), child.name));
            }
            inner += sweep(child.value);
        }
        angle += whole;
    }
}

pub(super) fn gauge(chart: &Chart, board: &mut Board) {
    let value = chart.data.first(0)[0];
    let most = chart.data.first(1).first().copied().filter(|most| *most != 0.0).unwrap_or_else(|| Range::from_zero(0.0, value).max);
    let (part, (width, height)) = ((value / most).clamp(0.0, 1.0), chart.area.size());
    let radius = (width / 2.0).min(height - 96.0) - 6.0;
    let center = (chart.area.middle().0, chart.area.top + radius + 10.0);
    let thick = radius * 0.28;
    let color = LEVELS.iter().find(|level| part < level.0).map_or(EMPTY, |level| level.1);
    board.fill(&sector(center, (radius - thick, radius), (PI, PI)), EMPTY, 1.0);
    board.fill(&sector(center, (radius - thick, radius), (PI, PI * part)), color, 1.0);
    board.line(&track(&[center, polar(center, radius - thick / 2.0, PI + PI * part)]), TEXT, 3.0);
    board.dot(center, 6.0, TEXT);
    let mut write = |text: &str, (across, down): (f64, f64), (size, ink, weight): (f64, &str, u32)| board.write(text, (center.0 + across, center.1 + down), words(Side::Middle, size, ink, weight));
    write(&shown(value), (0.0, 34.0), (28.0, TEXT, 700));
    write(&format!("{}% của {}", (value / most * 100.0).round(), shown(most)), (0.0, 62.0), (12.0, MUTED, 400));
    write(&chart.data.categories[0], (0.0, 82.0), (13.0, TEXT, 600));
    write("0", (thick / 2.0 - radius, 14.0), (11.0, MUTED, 400));
    write(&shown(most), (radius - thick / 2.0, 14.0), (11.0, MUTED, 400));
}

pub(super) fn radar(chart: &Chart, board: &mut Board) {
    let (center, (width, height)) = (chart.area.middle(), chart.area.size());
    let count = chart.data.categories.len().max(3);
    let radius = width.min(height) / 2.0 - 22.0;
    let most = Range::around(0.0, highest(chart.data.all()).max(0.0), f64::from(RINGS)).max;
    let at = |index: usize, reach: f64| polar(center, reach, TOP + index as f64 * FULL / count as f64);
    for ring in 1..=RINGS {
        let points: Vec<Point> = (0..count).map(|index| at(index, radius * f64::from(ring) / f64::from(RINGS))).collect();
        board.line(&closed(&points), GRID, 1.0);
    }
    for index in 0..count {
        board.line(&track(&[center, at(index, radius)]), GRID, 1.0);
        let place = at(index, radius + 14.0);
        let name = chart.data.categories.get(index).map_or("", String::as_str);
        board.write(name, place, words(side_of(place.0 - center.0, 4.0), 11.0, TEXT, 400));
    }
    for (index, series) in chart.data.series.iter().enumerate() {
        let points: Vec<Point> = series.values.iter().enumerate().map(|(row, value)| at(row, radius * value.max(0.0) / most)).collect();
        board.fill(&closed(&points), chart.color(index), if chart.kind == "radar-filled" { 0.5 } else { 0.1 });
        board.line(&closed(&points), chart.color(index), 2.0);
    }
}
