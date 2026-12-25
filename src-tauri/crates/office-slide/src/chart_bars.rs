use crate::board::{Anchor, Board, Ink};
use crate::charts::Chart;
use crate::layer::Shadow;
use office_paint::tiny_skia::PathBuilder;
use office_paint::{Color, Rect};

const PADDING: f32 = 12.0;
const TITLE_HEIGHT: f32 = 28.0;
const TITLE: f32 = 15.0;
const NAME: f32 = 11.0;
const NAME_HEIGHT: f32 = 17.0;
const BAR: f32 = 20.0;
const BARS: f32 = 140.0;
const BAR_GAP: f32 = 4.0;
const GROUP_GAP: f32 = 16.0;
const LEAST: f64 = 8.0;
const CARD: Color = Color::WHITE.with_alpha(242);
const HEADING: Color = Color::rgb(30, 41, 59);
const FAINT: Color = Color::rgb(100, 116, 139);
const SHADOW: Shadow = Shadow { across: 0.0, down: 2.0, blur: 8.0, color: Color::BLACK.with_alpha(15) };

fn bar(board: &mut Board, area: Rect, color: Color) {
    let round = BAR_GAP.min(area.height);
    let mut path = PathBuilder::new();
    path.move_to(area.x, area.bottom());
    path.line_to(area.x, area.y + round);
    path.quad_to(area.x, area.y, area.x + round, area.y);
    path.line_to(area.right() - round, area.y);
    path.quad_to(area.right(), area.y, area.right(), area.y + round);
    path.line_to(area.right(), area.bottom());
    path.close();
    if let Some(path) = path.finish() {
        board.fill(&path, color);
    }
}

pub fn paint_bars(chart: &Chart, board: &mut Board, (width, height): (f32, f32)) {
    let card = Rect::new(0.0, 0.0, width, height);
    board.shade(card, 8.0, SHADOW);
    board.round(card, 8.0, CARD);
    if !chart.title.is_empty() {
        board.label(&chart.title, Ink::new(TITLE, HEADING).bold(), Anchor::Middle, (width / 2.0, PADDING + TITLE));
    }
    let most = chart.series.iter().flat_map(|series| &series.values).copied().fold(f64::NEG_INFINITY, f64::max);
    let most = if most.is_finite() && most != 0.0 { most } else { 100.0 };
    let count = chart.categories.len().max(1) as f32;
    let inside = width - PADDING * 2.0 - GROUP_GAP * 2.0;
    let column = ((inside - GROUP_GAP * (count - 1.0)) / count).max(1.0);
    let floor = height - PADDING - 10.0 - NAME_HEIGHT - 6.0;
    let high = BARS.min(floor - if chart.title.is_empty() { PADDING } else { PADDING + TITLE_HEIGHT }).max(1.0);
    let group = chart.series.len() as f32 * (BAR + BAR_GAP) - BAR_GAP;
    let shrink = (column / group.max(1.0)).min(1.0);
    for (index, name) in chart.categories.iter().enumerate() {
        let middle = PADDING + GROUP_GAP + index as f32 * (column + GROUP_GAP) + column / 2.0;
        for (order, series) in chart.series.iter().enumerate() {
            let share = (series.value(index) / most * 100.0).round().max(LEAST) as f32 / 100.0;
            let left = middle + (order as f32 * (BAR + BAR_GAP) - group / 2.0) * shrink;
            bar(board, Rect::new(left, floor - high * share, BAR * shrink, high * share), series.color());
        }
        board.label(name, Ink::new(NAME, FAINT).bold(), Anchor::Middle, (middle, floor + 6.0 + NAME));
    }
}
