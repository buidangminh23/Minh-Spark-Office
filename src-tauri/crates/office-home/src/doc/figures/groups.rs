use super::axes::{highest, lowest, shown};
use super::board::{closed, words, Board, Side, TEXT, WHITE};
use super::chart::Chart;

const PALE: f64 = 241.0;

pub(super) fn funnel(chart: &Chart, board: &mut Board) {
    let (values, (width, height)) = (chart.data.first(0), chart.area.size());
    let most = Some(highest(values.iter().copied())).filter(|most| *most > 0.0).unwrap_or(1.0);
    let (tall, middle) = (height / values.len() as f64, chart.area.middle().0);
    for (row, value) in values.iter().enumerate() {
        let (wide, top) = ((value.max(0.0) / most * width).max(12.0), chart.area.top + row as f64 * tall);
        board.block([middle - wide / 2.0, top + 2.0, wide, tall - 4.0], chart.color(row));
        board.write(&format!("{}: {}", chart.data.categories[row], shown(*value)), (middle, top + tall / 2.0), words(Side::Middle, 12.0, if wide > 140.0 { WHITE } else { TEXT }, 600));
    }
}

fn tiles(values: &[f64], [x, y, width, height]: [f64; 4], placed: &mut Vec<[f64; 4]>) {
    let total: f64 = values.iter().sum();
    if values.len() < 2 {
        return placed.extend(values.iter().map(|_| [x, y, width, height]));
    }
    let (mut split, mut sum) = (1, values[0]);
    while split < values.len() - 1 && sum < total / 2.0 {
        sum += values[split];
        split += 1;
    }
    let part = sum / total;
    let (first, rest) = if width >= height {
        ([x, y, width * part, height], [x + width * part, y, width * (1.0 - part), height])
    } else {
        ([x, y, width, height * part], [x, y + height * part, width, height * (1.0 - part)])
    };
    tiles(&values[..split], first, placed);
    tiles(&values[split..], rest, placed);
}

pub(super) fn treemap(chart: &Chart, board: &mut Board) {
    let mut rows: Vec<(&String, f64)> = chart.data.categories.iter().zip(chart.data.first(0).iter().copied()).filter(|row| row.1 > 0.0).collect();
    rows.sort_by(|first, next| next.1.total_cmp(&first.1));
    let (mut placed, (width, height)) = (Vec::with_capacity(rows.len()), chart.area.size());
    tiles(&rows.iter().map(|row| row.1).collect::<Vec<_>>(), [chart.area.left, chart.area.top, width, height], &mut placed);
    for (index, ([x, y, width, height], (name, value))) in placed.into_iter().zip(rows).enumerate() {
        board.piece(&closed(&[(x, y), (x + width, y), (x + width, y + height), (x, y + height)]), chart.color(index));
        if width > 60.0 && height > 34.0 {
            board.write(name, (x + 8.0, y + 14.0), words(Side::Start, 12.0, WHITE, 700));
            board.write(&shown(value), (x + 8.0, y + 30.0), words(Side::Start, 11.0, WHITE, 400));
        }
    }
}

fn mixed(color: &str, part: f64) -> String {
    let value = u32::from_str_radix(color.trim_start_matches('#'), 16).unwrap_or_default();
    let channel = |shift: u32| (PALE + (f64::from(value >> shift & 255) - PALE) * part).round() as u8;
    format!("#{:02x}{:02x}{:02x}", channel(16), channel(8), channel(0))
}

pub(super) fn heatmap(chart: &Chart, board: &mut Board) {
    let (min, max) = (lowest(chart.data.all()), highest(chart.data.all()));
    let (left, top) = (chart.area.left + 40.0, chart.area.top + 18.0);
    let wide = (chart.area.right - left) / chart.data.series.len() as f64;
    let tall = (chart.area.bottom - top) / chart.data.categories.len() as f64;
    for (column, series) in chart.data.series.iter().enumerate() {
        let x = left + column as f64 * wide;
        board.write(&series.name, (x + wide / 2.0, top - 10.0), words(Side::Middle, 11.0, TEXT, 600));
        for (row, value) in series.values.iter().enumerate() {
            let part = if max > min { (value - min) / (max - min) } else { 1.0 };
            let y = top + row as f64 * tall;
            board.block([x + 1.0, y + 1.0, wide - 2.0, tall - 2.0], &mixed(chart.color(0), part));
            if chart.labels {
                board.write(&shown(*value), (x + wide / 2.0, y + tall / 2.0), words(Side::Middle, 11.0, if part > 0.55 { WHITE } else { TEXT }, 400));
            }
        }
    }
    for (row, name) in chart.data.categories.iter().enumerate() {
        board.write(name, (left - 6.0, top + (row as f64 + 0.5) * tall), words(Side::End, 11.0, TEXT, 400));
    }
}
