use crate::board::Board;
use crate::chart_bars::paint_bars;
use crate::chart_marks::paint_marks;
use crate::chart_plot::paint_plot;
use crate::color::color;
use crate::element::Element;
use crate::fields::Fields;
use office_paint::Color;

pub const BLUE: Color = Color::rgb(2, 132, 199);
pub const SERIES_LIMIT: usize = 64;
pub const POINT_LIMIT: usize = 4_096;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ChartKind {
    Column,
    Bar,
    Line,
    Pie,
    Doughnut,
    Scatter,
}

impl ChartKind {
    pub const ALL: [(Self, &'static str, &'static str); 6] = [
        (Self::Column, "column", "Cột đứng"),
        (Self::Bar, "bar", "Thanh ngang"),
        (Self::Line, "line", "Đường"),
        (Self::Pie, "pie", "Tròn"),
        (Self::Doughnut, "doughnut", "Vành khuyên"),
        (Self::Scatter, "scatter", "Phân tán"),
    ];

    pub fn read(name: Option<&str>) -> Option<Self> {
        Self::ALL.iter().find(|(_, id, _)| Some(*id) == name).map(|(kind, ..)| *kind)
    }

    pub fn id(self) -> &'static str {
        Self::ALL.iter().find(|(kind, ..)| *kind == self).map_or("column", |(_, id, _)| id)
    }

    pub fn is_round(self) -> bool {
        matches!(self, Self::Pie | Self::Doughnut)
    }
}

#[derive(Clone, Debug, Default)]
pub struct Axis {
    pub title: String,
    pub least: Option<f64>,
    pub most: Option<f64>,
    pub step: Option<f64>,
    pub grid: Option<bool>,
}

#[derive(Clone, Debug)]
pub struct Series {
    pub name: String,
    pub values: Vec<f64>,
    pub ink: Option<String>,
    pub kind: Option<ChartKind>,
    pub is_secondary: bool,
    pub bubbles: Option<Vec<f64>>,
    pub across: Option<Vec<f64>>,
    pub has_line: bool,
    pub marker: Option<f64>,
}

impl Series {
    pub fn color(&self) -> Color {
        self.ink.as_deref().and_then(color).unwrap_or(BLUE)
    }

    pub fn across_at(&self, index: usize) -> f64 {
        self.across.as_ref().and_then(|across| across.get(index)).copied().unwrap_or(index as f64 + 1.0)
    }

    pub fn value(&self, index: usize) -> f64 {
        self.values.get(index).copied().unwrap_or(0.0)
    }
}

#[derive(Clone, Debug)]
pub struct Chart {
    pub kind: Option<ChartKind>,
    pub title: String,
    pub categories: Vec<String>,
    pub series: Vec<Series>,
    pub is_stacked: bool,
    pub is_percent: bool,
    pub gap: f64,
    pub legend: Option<bool>,
    pub x: Axis,
    pub y: Axis,
}

fn numbers(fields: &Fields, key: &str) -> Option<Vec<f64>> {
    let values: Vec<Option<f64>> = fields.get(key)?;
    Some(values.into_iter().take(POINT_LIMIT).map(|value| value.filter(|value| value.is_finite()).unwrap_or(0.0)).collect())
}

fn read_series(fields: Fields) -> Series {
    Series {
        name: fields.text("name").unwrap_or_default(),
        values: numbers(&fields, "values").unwrap_or_default(),
        ink: fields.text("color"),
        kind: ChartKind::read(fields.text("plotType").as_deref()),
        is_secondary: fields.flag("secondaryAxis"),
        bubbles: numbers(&fields, "bubbleSizes"),
        across: numbers(&fields, "xValues"),
        has_line: fields.flag("showLine"),
        marker: fields.number("markerSize"),
    }
}

fn read_axis(fields: &Fields, key: &str) -> Axis {
    let axis: Fields = fields.get(key).unwrap_or_default();
    let number = |key: &str| axis.number(key).filter(|value| value.is_finite());
    Axis { title: axis.text("title").unwrap_or_default(), least: number("min"), most: number("max"), step: number("majorUnit"), grid: axis.get("gridLines") }
}

impl Chart {
    pub fn of(element: &Element) -> Option<Self> {
        let fields = &element.fields;
        if fields.text("type").as_deref() != Some("chart") {
            return None;
        }
        let series: Vec<Fields> = fields.get("chartSeries")?;
        let categories: Vec<Option<String>> = fields.get("chartCategories")?;
        let grouping = fields.text("chartGrouping");
        Some(Self {
            kind: ChartKind::read(fields.text("chartType").as_deref()),
            title: fields.text("chartTitle").unwrap_or_default(),
            categories: categories.into_iter().take(POINT_LIMIT).map(Option::unwrap_or_default).collect(),
            series: series.into_iter().take(SERIES_LIMIT).map(read_series).collect(),
            is_stacked: grouping.is_some(),
            is_percent: grouping.as_deref() == Some("percentStacked"),
            gap: fields.number("chartGapWidth").unwrap_or(100.0),
            legend: fields.get("chartLegend"),
            x: read_axis(fields, "chartXAxis"),
            y: read_axis(fields, "chartYAxis"),
        })
    }

    pub fn is(&self, kind: ChartKind) -> bool {
        self.kind == Some(kind)
    }

    pub fn has_negative(&self) -> bool {
        self.series.iter().flat_map(|series| &series.values).any(|value| *value < 0.0)
    }

    fn is_mixed(&self) -> bool {
        self.series.iter().any(|series| series.is_secondary || series.bubbles.is_some() || (series.kind.is_some() && series.kind != self.kind))
    }

    pub fn paint(&self, board: &mut Board, size: (f32, f32)) {
        let plain = matches!(self.kind, Some(ChartKind::Column | ChartKind::Scatter)) && !self.is_mixed();
        if !plain {
            paint_marks(self, board, size);
        } else if self.is(ChartKind::Scatter) || self.is_stacked || self.has_negative() {
            paint_plot(self, board, size);
        } else {
            paint_bars(self, board, size);
        }
    }
}

pub fn significant(value: f64, digits: usize) -> String {
    if value == 0.0 || !value.is_finite() {
        return "0".to_owned();
    }
    let places = digits as i32 - 1 - value.abs().log10().floor() as i32;
    let unit = 10_f64.powi(-places);
    let rounded = if places > 0 { format!("{value:.*}", places as usize) } else { format!("{:.0}", (value / unit).round() * unit) };
    if rounded.contains('.') { rounded.trim_end_matches('0').trim_end_matches('.').to_owned() } else { rounded }
}

pub fn grouped(value: f64, digits: usize) -> String {
    let text = significant(value, digits);
    let (sign, rest) = text.strip_prefix('-').map_or(("", text.as_str()), |rest| ("-", rest));
    let (whole, part) = rest.split_once('.').unwrap_or((rest, ""));
    let mut parts = String::new();
    for (index, digit) in whole.chars().enumerate() {
        if index > 0 && (whole.len() - index) % 3 == 0 {
            parts.push(',');
        }
        parts.push(digit);
    }
    if part.is_empty() { format!("{sign}{parts}") } else { format!("{sign}{parts}.{part}") }
}
