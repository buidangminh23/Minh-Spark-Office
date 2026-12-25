use super::env::Env;
use super::frame::Frame;
use crate::dates::{is_date_format, serial_text};
use crate::js::{self, Fields, Object};
use crate::xml::Node;
use serde_json::Value;
use std::collections::BTreeMap;

const MAX_POINTS: usize = 50_000;
const COLORS: [&str; 8] = ["#4472C4", "#ED7D31", "#A5A5A5", "#FFC000", "#5B9BD5", "#70AD47", "#264478", "#9E480E"];
const BUBBLE_MARKER: f64 = 9.0;
const DEFAULT_MARKER: f64 = 5.0;

fn value(node: Option<&Node>) -> Option<&str> {
    node?.attr("val")
}

fn child_value<'a>(node: &'a Node, name: &str) -> Option<&'a str> {
    value(node.child(name))
}

fn number(raw: Option<&str>) -> Option<f64> {
    raw.filter(|raw| !raw.trim().is_empty()).and_then(js::to_number)
}

fn cached(node: Option<&Node>) -> Vec<String> {
    let Some(node) = node else { return Vec::new() };
    let source = node.first("c:lvl").unwrap_or(node);
    let mut values: Vec<String> = Vec::new();
    for point in source.descendants("c:pt") {
        let Some(index) = point.attr("idx").and_then(js::parse_int).filter(|index| (0.0..MAX_POINTS as f64).contains(index)) else { continue };
        let index = index as usize;
        if values.len() <= index {
            values.resize(index + 1, String::new());
        }
        values[index] = point.child("c:v").map(|node| node.text.clone()).unwrap_or_default();
    }
    let declared = value(source.first("c:ptCount")).and_then(js::parse_int).unwrap_or(0.0).clamp(0.0, MAX_POINTS as f64) as usize;
    values.resize(values.len().max(declared), String::new());
    values
}

fn categories(node: Option<&Node>, from_1904: bool) -> Vec<String> {
    let values = cached(node);
    let cache = node.and_then(|node| node.first("c:numCache").or_else(|| node.child("c:numLit")));
    let code = cache.and_then(|cache| cache.child("c:formatCode").map(|code| code.text.as_str()).or_else(|| cache.first("c:pt")?.attr("formatCode")));
    if !code.is_some_and(is_date_format) {
        return values;
    }
    values.iter().map(|value| serial_text(value, from_1904)).collect()
}

fn title(node: Option<&Node>) -> Option<String> {
    let text = node?.joined("a:t");
    if text.is_empty() { cached(node).into_iter().next() } else { Some(text) }
}

fn axis(node: Option<&Node>) -> Option<Object> {
    let node = node?;
    let limit = |name: &str| number(value(node.path(&["c:scaling", name]))).map(js::number);
    let mut axis = Object::new();
    axis.put_some("title", title(node.child("c:title")));
    axis.put_some("min", limit("c:min"));
    axis.put_some("max", limit("c:max"));
    axis.put_some("majorUnit", number(child_value(node, "c:majorUnit")).map(js::number));
    axis.put("gridLines", node.child("c:majorGridlines").is_some());
    Some(axis)
}

fn points(node: Option<&Node>) -> BTreeMap<u32, f64> {
    let read = |point: &Node| Some((number(point.attr("idx"))? as u32, number(Some(&point.child("c:v")?.text))?));
    node.into_iter().flat_map(|node| node.descendants("c:pt")).filter_map(read).take(MAX_POINTS).collect()
}

fn plot_type(plot: &Node) -> &'static str {
    let kind = plot.local();
    let starts = |names: &[&str]| names.iter().any(|name| kind.starts_with(name));
    match () {
        () if starts(&["scatter", "bubble"]) => "scatter",
        () if starts(&["line", "area", "radar", "stock", "surface"]) => "line",
        () if starts(&["doughnut"]) => "doughnut",
        () if starts(&["pie", "ofPie"]) => "pie",
        () if child_value(plot, "c:barDir") == Some("bar") => "bar",
        () => "column",
    }
}

fn axis_ids(plot: &Node) -> Vec<&str> {
    let mut ids: Vec<&str> = plot.named("c:axId").filter_map(|node| node.attr("val")).collect();
    ids.sort_unstable();
    ids
}

struct Series<'a> {
    node: &'a Node,
    owner: &'a Node,
}

fn all_series<'a>(plots: &[&'a Node]) -> Vec<Series<'a>> {
    let mut series: Vec<Series> = plots.iter().flat_map(|owner| owner.children.iter().filter(|node| node.name == "c:ser").map(|node| Series { node, owner })).collect();
    let order = |series: &Series| number(child_value(series.node, "c:order")).unwrap_or(0.0);
    series.sort_by(|a, b| order(a).total_cmp(&order(b)));
    series
}

impl Series<'_> {
    fn color(&self, env: &Env) -> Option<String> {
        let marker = self.node.path(&["c:marker", "c:spPr", "a:solidFill"]);
        let own = self.node.path(&["c:spPr", "a:solidFill"]);
        let line = self.node.path(&["c:spPr", "a:ln", "a:solidFill"]);
        [marker, own, line].into_iter().find_map(|fill| env.palette.color_in(fill)).map(|color| color.css())
    }

    fn read(&self, index: usize, plot: &Node, env: &Env) -> Object {
        let name = self.node.child("c:tx");
        let name = cached(name).into_iter().next().filter(|name| !name.is_empty()).or_else(|| Some(name?.child("c:v")?.text.clone()).filter(|name| !name.is_empty()));
        let kind = plot_type(self.owner);
        let mut series = Object::new();
        series.put("name", name.unwrap_or_else(|| format!("Chuỗi {}", index + 1)));
        series.put("values", cached(self.node.child("c:val")).iter().map(|value| js::number(js::to_number(value).unwrap_or(0.0))).collect::<Vec<Value>>());
        series.put("color", self.color(env).unwrap_or_else(|| COLORS[index % COLORS.len()].to_owned()));
        if kind != plot_type(plot) {
            series.put("plotType", kind);
        }
        series.put_flag("secondaryAxis", axis_ids(self.owner) != axis_ids(plot));
        if kind == "scatter" {
            self.put_scatter(&mut series);
        }
        series
    }

    fn put_scatter(&self, series: &mut Object) {
        let bubble = self.owner.local().starts_with("bubble");
        let style = child_value(self.owner, "c:scatterStyle").unwrap_or("marker");
        let marker = self.node.child("c:marker");
        let (xs, ys) = (points(self.node.child("c:xVal")), points(self.node.child("c:yVal")));
        let pairs: Vec<(u32, f64, f64)> = ys.iter().filter_map(|(index, y)| Some((*index, *xs.get(index)?, *y))).collect();
        let hidden = self.node.path(&["c:spPr", "a:ln", "a:noFill"]).is_some();
        let unmarked = marker.map_or(!style.to_ascii_lowercase().contains("marker"), |marker| child_value(marker, "c:symbol") == Some("none"));
        let size = marker.and_then(|marker| number(child_value(marker, "c:size"))).unwrap_or(DEFAULT_MARKER);
        series.put("xValues", pairs.iter().map(|(_, x, _)| js::number(*x)).collect::<Vec<_>>());
        series.put("values", pairs.iter().map(|(_, _, y)| js::number(*y)).collect::<Vec<_>>());
        series.put("showLine", !bubble && !hidden && (style.starts_with("line") || style.starts_with("smooth")));
        series.put_number("markerSize", if bubble { BUBBLE_MARKER } else if unmarked { 0.0 } else { size });
        if bubble {
            let sizes = points(self.node.child("c:bubbleSize"));
            series.put("bubbleSizes", pairs.iter().map(|(index, _, _)| js::number(sizes.get(index).copied().unwrap_or(1.0))).collect::<Vec<_>>());
        }
    }
}

pub fn read(path: &str, env: &Env, frame: &Frame, group: Option<&str>) -> Option<Object> {
    let document = env.shared.package.xml(path).ok()??;
    let area = document.first("c:plotArea")?;
    let plots: Vec<&Node> = area.children.iter().filter(|node| node.name.ends_with("Chart") && node.child("c:ser").is_some()).collect();
    let plot = *plots.first()?;
    let series = all_series(&plots);
    let from_1904 = document.first("c:date1904").is_some_and(|node| !node.is_off("val"));
    let names = series.iter().map(|series| categories(series.node.child("c:cat"), from_1904)).find(|names| !names.is_empty());
    let chart_series: Vec<Object> = series.iter().enumerate().map(|(index, series)| series.read(index, plot, env)).collect();
    let longest = chart_series.iter().filter_map(|series| series.get("values")?.as_array().map(Vec::len)).max().unwrap_or(0);
    let mut element = env.placed("chart", frame, group);
    element.put("chartType", plot_type(plot));
    let chart = document.first("c:chart")?;
    element.put_some("chartTitle", title(chart.child("c:title")));
    element.put_some("chartGrouping", child_value(plot, "c:grouping").filter(|grouping| matches!(*grouping, "stacked" | "percentStacked")));
    element.put_some("chartGapWidth", number(child_value(plot, "c:gapWidth")).map(js::number));
    let on_side = |sides: [&str; 2]| area.children.iter().filter(|node| ["catAx", "valAx", "dateAx"].iter().any(|name| node.name.ends_with(name))).find(|node| child_value(node, "c:axPos").is_some_and(|side| sides.contains(&side)));
    element.put_some("chartXAxis", axis(on_side(["b", "t"])));
    element.put_some("chartYAxis", axis(on_side(["l", "r"])));
    element.put("chartLegend", chart.child("c:legend").is_some());
    element.put("chartCategories", names.unwrap_or_else(|| (1..=longest).map(|index| index.to_string()).collect()));
    element.put("chartSeries", chart_series);
    Some(element)
}
