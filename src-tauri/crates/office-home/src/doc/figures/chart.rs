use super::board::{words, Board, Side, TEXT, WHITE};
use super::data::Data;
use super::{bars, groups, lines, rounds, spread, Catalog};
use crate::doc::drawing::data_url;
use serde_json::Value;

const WIDTH: f64 = 720.0;
const HEIGHT: f64 = 420.0;
const LETTER: f64 = 6.4;
const SWATCH: f64 = 30.0;
const ROUND: [&str; 11] = ["pie", "pie-exploded", "doughnut", "polar-area", "sunburst", "treemap", "radar", "radar-filled", "funnel", "gauge", "heatmap"];
const NAMED_ON_THE_SIDE: [&str; 4] = ["bar", "bar-stacked", "bar-percent", "gantt"];
const TWO_AXES: [&str; 2] = ["pareto", "combo"];
const ONE_SERIES: [&str; 9] = ["bubble", "stock", "histogram", "pareto", "box", "gauge", "gantt", "waterfall", "heatmap"];

#[derive(Clone, Copy)]
pub(super) struct Area {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
}

impl Area {
    pub fn middle(self) -> (f64, f64) {
        ((self.left + self.right) / 2.0, (self.top + self.bottom) / 2.0)
    }

    pub fn size(self) -> (f64, f64) {
        (self.right - self.left, self.bottom - self.top)
    }
}

pub(super) struct Chart {
    pub kind: String,
    pub data: Data,
    pub colors: Vec<String>,
    pub legend: bool,
    pub labels: bool,
    pub grid: bool,
    pub area: Area,
}

impl Chart {
    pub fn color(&self, index: usize) -> &str {
        self.colors.get(index % self.colors.len().max(1)).map_or(TEXT, String::as_str)
    }

    pub fn is_percent(&self) -> bool {
        self.kind.ends_with("percent")
    }

    fn has_legend(&self) -> bool {
        let kind = self.kind.as_str();
        self.legend && self.data.series.len() > 1 && !ROUND.contains(&kind) && !ONE_SERIES.contains(&kind)
    }

    fn place(&mut self, is_titled: bool) {
        let kind = self.kind.as_str();
        let is_round = ROUND.contains(&kind);
        self.area = Area {
            left: if is_round { 24.0 } else if NAMED_ON_THE_SIDE.contains(&kind) { 120.0 } else { 64.0 },
            top: if is_titled { 52.0 } else { 20.0 },
            right: WIDTH - if TWO_AXES.contains(&kind) { 52.0 } else { 28.0 },
            bottom: HEIGHT - if self.has_legend() { 50.0 } else if is_round { 20.0 } else { 36.0 },
        };
    }

    fn read(spec: &Value) -> Self {
        let word = |key: &str| spec[key].as_str().unwrap_or_default();
        let flag = |key: &str, usual: bool| spec[key].as_bool().unwrap_or(usual);
        let mut chart = Self {
            kind: word("chartKind").to_owned(),
            data: Data::read(word("raw")),
            colors: Catalog::charts().colors(word("palette")),
            legend: flag("legend", true),
            labels: flag("labels", false),
            grid: flag("grid", true),
            area: Area { left: 0.0, top: 0.0, right: 0.0, bottom: 0.0 },
        };
        chart.place(!word("title").is_empty());
        chart
    }

    fn paint(&self, board: &mut Board) {
        match self.kind.as_str() {
            "bar" | "bar-stacked" | "bar-percent" => bars::bars(self, board, true),
            "column-3d" => bars::solid(self, board),
            "waterfall" => bars::waterfall(self, board),
            "gantt" => bars::plan(self, board),
            "line" | "line-smooth" | "area" | "area-stacked" | "area-percent" => lines::lines(self, board),
            "scatter" => lines::scatter(self, board),
            "scatter-line" => lines::curves(self, board),
            "bubble" => lines::bubbles(self, board),
            "pie" | "pie-exploded" | "doughnut" => rounds::pie(self, board),
            "polar-area" => rounds::rose(self, board),
            "sunburst" => rounds::sunburst(self, board),
            "gauge" => rounds::gauge(self, board),
            "radar" | "radar-filled" => rounds::radar(self, board),
            "stock" => spread::stock(self, board),
            "histogram" => spread::histogram(self, board),
            "pareto" => spread::pareto(self, board),
            "box" => spread::boxes(self, board),
            "funnel" => groups::funnel(self, board),
            "treemap" => groups::treemap(self, board),
            "heatmap" => groups::heatmap(self, board),
            _ => bars::bars(self, board, false),
        }
    }

    fn paint_legend(&self, board: &mut Board) {
        let width = |name: &str| name.chars().count() as f64 * LETTER + SWATCH;
        let mut x = (WIDTH - self.data.series.iter().map(|series| width(&series.name)).sum::<f64>()) / 2.0;
        for (index, series) in self.data.series.iter().enumerate() {
            board.block([x, HEIGHT - 22.0, 12.0, 12.0], self.color(index));
            board.write(&series.name, (x + 16.0, HEIGHT - 16.0), words(Side::Start, 12.0, TEXT, 400));
            x += width(&series.name);
        }
    }
}

pub(in crate::doc) fn chart_source(spec: &Value) -> String {
    let chart = Chart::read(spec);
    let mut board = Board::default();
    board.block([0.0, 0.0, WIDTH, HEIGHT], WHITE);
    if let Some(title) = spec["title"].as_str().filter(|title| !title.is_empty()) {
        board.write(title, (WIDTH / 2.0, 28.0), words(Side::Middle, 18.0, TEXT, 600));
    }
    if !chart.data.is_empty() {
        chart.paint(&mut board);
        if chart.has_legend() {
            chart.paint_legend(&mut board);
        }
    }
    data_url(&format!(r#"<svg xmlns="http://www.w3.org/2000/svg" width="{WIDTH}" height="{HEIGHT}" viewBox="0 0 {WIDTH} {HEIGHT}">{}</svg>"#, board.body))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn spec(kind: &str, raw: &str) -> Value {
        json!({"kind": "chart", "chartKind": kind, "title": "Doanh thu & <lãi>", "raw": raw, "palette": "docs", "labels": true})
    }

    #[test]
    fn every_chart_is_drawn_from_its_sample() {
        for kind in Catalog::charts().kinds {
            let source = chart_source(&spec(&kind.id, &kind.raw));
            let drawn = office_doc::draw(&source, (360, 210)).unwrap_or_else(|| panic!("{}", kind.id));
            let coloured = drawn.pixels().as_chunks::<4>().0.iter().filter(|pixel| pixel[0].abs_diff(pixel[2]) > 40 || pixel[1].abs_diff(pixel[2]) > 40).count();
            assert!(coloured > 100, "{} {coloured}", kind.id);
            assert!(!source.contains("NaN") && !source.contains("inf"), "{}", kind.id);
        }
    }

    #[test]
    fn odd_numbers_do_not_break_a_chart() {
        let raws = ["", "a", "a, 0", "a, -5\nb, -5", "a, 1e15, -1e15\nb, 0, 0", "1, 1\n1, 1", "a;;;\nb; ;1", "x, 1"];
        for kind in Catalog::charts().kinds {
            for raw in raws {
                assert!(office_doc::draws(&chart_source(&spec(&kind.id, raw))), "{} {raw}", kind.id);
            }
        }
    }
}
