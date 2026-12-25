use super::book;
use super::charts::{Chart, Plot};
use super::paint::solid;
use crate::css;
use crate::js::{self, Lookup, Object};
use crate::xml::escape;
use serde_json::Value;

const COLORS: [&str; 8] = ["0284C7", "16A34A", "F59E0B", "DC2626", "7C3AED", "0D9488", "DB2777", "64748B"];
const MARKER: f64 = 5.0;
const LINE_MARKER: f64 = 6.0;
const COLUMNS_PER_CLOUD: usize = 3;

pub struct Points {
    pub xs: Vec<Option<f64>>,
    pub ys: Vec<Option<f64>>,
    pub sizes: Vec<Option<f64>>,
}

fn numbers(item: &Object, name: &str) -> Vec<Option<f64>> {
    item.list(name).iter().map(|value| value.as_f64().or_else(|| js::to_number(value.as_str()?))).collect()
}

impl Points {
    pub fn of(item: &Object) -> Self {
        let ys = numbers(item, "values");
        let known = numbers(item, "xValues");
        let xs = (0..ys.len()).map(|index| known.get(index).copied().flatten().or(Some(index as f64 + 1.0))).collect();
        Self { xs, ys, sizes: numbers(item, "bubbleSizes") }
    }
}

pub fn name(item: &Object) -> String {
    item.text("name").unwrap_or_default().to_owned()
}

pub fn label(value: &Value) -> String {
    value.as_str().map_or_else(|| value.as_f64().map(js::text_of).unwrap_or_default(), str::to_owned)
}

fn numeric(tag: &str, column: usize, values: &[Option<f64>]) -> String {
    let points: String = values.iter().enumerate().filter_map(|(index, value)| Some(format!("<c:pt idx=\"{index}\"><c:v>{}</c:v></c:pt>", js::text_of((*value)?)))).collect();
    format!("<c:{tag}><c:numRef><c:f>{}</c:f><c:numCache><c:formatCode>General</c:formatCode><c:ptCount val=\"{}\"/>{points}</c:numCache></c:numRef></c:{tag}>", book::range(column, values.len()), values.len())
}

fn categories(chart: &Chart) -> String {
    let labels = chart.element.list("chartCategories");
    if labels.is_empty() {
        return String::new();
    }
    let points: String = labels.iter().enumerate().map(|(index, value)| format!("<c:pt idx=\"{index}\"><c:v>{}</c:v></c:pt>", escape(&label(value)))).collect();
    format!("<c:cat><c:strRef><c:f>{}</c:f><c:strCache><c:ptCount val=\"{}\"/>{points}</c:strCache></c:strRef></c:cat>", book::range(0, labels.len()), labels.len())
}

fn marker(size: f64, color: &str) -> String {
    if size <= 0.0 {
        return "<c:marker><c:symbol val=\"none\"/></c:marker>".to_owned();
    }
    let paint = solid(color, 1.0);
    format!("<c:marker><c:symbol val=\"circle\"/><c:size val=\"{}\"/><c:spPr>{paint}<a:ln w=\"9525\">{paint}</a:ln></c:spPr></c:marker>", js::round(size).clamp(2.0, 72.0))
}

fn slices(count: usize) -> String {
    (0..count).map(|index| format!("<c:dPt><c:idx val=\"{index}\"/><c:bubble3D val=\"0\"/><c:spPr>{}</c:spPr></c:dPt>", solid(COLORS[index % COLORS.len()], 1.0))).collect()
}

fn line(color: &str, shown: bool) -> String {
    if shown { format!("<a:ln w=\"25400\" cap=\"rnd\">{}<a:round/></a:ln>", solid(color, 1.0)) } else { "<a:ln><a:noFill/></a:ln>".to_owned() }
}

fn cloud(chart: &Chart, index: usize, color: &str) -> [String; 2] {
    let item = chart.series[index];
    let points = Points::of(item);
    let first = index * COLUMNS_PER_CLOUD;
    let pairs = numeric("xVal", first, &points.xs) + &numeric("yVal", first + 1, &points.ys);
    if chart.bubble {
        let sizes = numeric("bubbleSize", first + 2, &points.sizes);
        return [solid(color, 1.0), format!("<c:invertIfNegative val=\"0\"/>{pairs}{sizes}<c:bubble3D val=\"0\"/>")];
    }
    let dot = marker(item.float("markerSize").unwrap_or(MARKER), color);
    [solid(color, 1.0) + &line(color, item.flag("showLine")), format!("{dot}{pairs}<c:smooth val=\"0\"/>")]
}

pub fn xml(chart: &Chart, plot: &Plot, index: usize) -> String {
    let item = chart.series[index];
    let color = item.text("color").and_then(css::parse).unwrap_or_else(|| COLORS[index % COLORS.len()].to_owned());
    let values = Points::of(item).ys;
    let data = || categories(chart) + &numeric("val", index + 1, &values);
    let [paint, body] = match plot.kind {
        "scatter" => cloud(chart, index, &color),
        "pie" | "doughnut" => [solid(&color, 1.0), slices(values.len()) + &data()],
        "line" => [solid(&color, 1.0) + &line(&color, true), format!("{}{}<c:smooth val=\"0\"/>", marker(LINE_MARKER, &color), data())],
        _ => [solid(&color, 1.0), format!("<c:invertIfNegative val=\"0\"/>{}", data())],
    };
    let head = if plot.kind == "scatter" { index * COLUMNS_PER_CLOUD + 1 } else { index + 1 };
    let title = format!("<c:tx><c:strRef><c:f>Sheet1!${}$1</c:f><c:strCache><c:ptCount val=\"1\"/><c:pt idx=\"0\"><c:v>{}</c:v></c:pt></c:strCache></c:strRef></c:tx>", book::letters(head), escape(&name(item)));
    format!("<c:ser><c:idx val=\"{index}\"/><c:order val=\"{index}\"/>{title}<c:spPr>{paint}</c:spPr>{body}</c:ser>")
}
