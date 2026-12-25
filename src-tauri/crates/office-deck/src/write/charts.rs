use super::axes::{self, Axis, Kind};
use super::book::{Cell, Column};
use super::page::{Page, OFFICE};
use super::place::Place;
use super::series::{self, Points};
use super::shapes::Drawn;
use super::tables::graphic_frame;
use crate::js::{self, Lookup, Object};
use crate::rels::{rels_path, Rels, HEADER};
use serde_json::Value;

const CHART: &str = "http://schemas.openxmlformats.org/drawingml/2006/chart";
const TITLE_SIZE: u32 = 1800;
const GAP: f64 = 150.0;
const GAPS: std::ops::RangeInclusive<f64> = 0.0..=500.0;
const FIRST_AXIS: u32 = 2_094_734_552;
const CLEAR: &str = "<c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>";

pub struct Plot<'a> {
    pub kind: &'a str,
    secondary: bool,
    series: Vec<usize>,
}

pub struct Chart<'a> {
    pub element: &'a Object,
    pub series: Vec<&'a Object>,
    pub kind: &'a str,
    pub bubble: bool,
}

impl<'a> Chart<'a> {
    fn new(element: &'a Object) -> Option<Self> {
        let series: Vec<&Object> = element.list("chartSeries").iter().filter_map(Value::as_object).collect();
        let kind = element.filled("chartType").unwrap_or("column");
        let bubble = kind == "scatter" && series.iter().all(|item| !item.list("bubbleSizes").is_empty());
        (!series.is_empty()).then_some(Self { element, series, kind, bubble })
    }

    fn is_round(&self) -> bool {
        matches!(self.kind, "pie" | "doughnut")
    }

    fn mixed(&self) -> Option<Vec<Plot<'a>>> {
        let mut plots: Vec<Plot> = Vec::new();
        for (index, item) in self.series.iter().enumerate() {
            let kind = item.filled("plotType").unwrap_or(self.kind);
            let secondary = item.flag("secondaryAxis");
            match plots.iter_mut().find(|plot| plot.kind == kind && plot.secondary == secondary) {
                Some(plot) => plot.series.push(index),
                None => plots.push(Plot { kind, secondary, series: vec![index] }),
            }
        }
        let usable = plots.len() > 1 && plots.iter().all(|plot| matches!(plot.kind, "column" | "line")) && plots.iter().any(|plot| !plot.secondary);
        plots.sort_by_key(|plot| plot.secondary);
        usable.then_some(plots)
    }

    fn plot_xml(&self, plot: &Plot, stacked: bool) -> String {
        let body: String = plot.series.iter().map(|index| series::xml(self, plot, *index)).collect();
        let first = FIRST_AXIS + if plot.secondary { 2 } else { 0 };
        let ids = format!("<c:axId val=\"{first}\"/><c:axId val=\"{}\"/>", first + 1);
        let grouping = self.element.text("chartGrouping").filter(|grouping| stacked && matches!(*grouping, "stacked" | "percentStacked"));
        let still = "<c:varyColors val=\"0\"/>";
        match plot.kind {
            "pie" => format!("<c:pieChart><c:varyColors val=\"1\"/>{body}<c:firstSliceAng val=\"0\"/></c:pieChart>"),
            "doughnut" => format!("<c:doughnutChart><c:varyColors val=\"1\"/>{body}<c:firstSliceAng val=\"0\"/><c:holeSize val=\"50\"/></c:doughnutChart>"),
            "scatter" if self.bubble => format!("<c:bubbleChart>{still}{body}<c:bubbleScale val=\"100\"/><c:showNegBubbles val=\"0\"/>{ids}</c:bubbleChart>"),
            "scatter" => format!("<c:scatterChart><c:scatterStyle val=\"lineMarker\"/>{still}{body}{ids}</c:scatterChart>"),
            "line" => format!("<c:lineChart><c:grouping val=\"{}\"/>{still}{body}<c:marker val=\"1\"/>{ids}</c:lineChart>", grouping.unwrap_or("standard")),
            kind => {
                let gap = js::round(self.element.float("chartGapWidth").filter(|gap| GAPS.contains(gap)).unwrap_or(GAP));
                let overlap = if grouping.is_some() { 100 } else { 0 };
                let direction = if kind == "bar" { "bar" } else { "col" };
                format!("<c:barChart><c:barDir val=\"{direction}\"/><c:grouping val=\"{}\"/>{still}{body}<c:gapWidth val=\"{gap}\"/><c:overlap val=\"{overlap}\"/>{ids}</c:barChart>", grouping.unwrap_or("clustered"))
            }
        }
    }

    fn axes_xml(&self, secondary: bool) -> String {
        let (across, up) = (self.element.part("chartXAxis"), self.element.part("chartYAxis"));
        let scatter = self.kind == "scatter";
        let sides = if self.kind == "bar" { [("l", up), ("b", across)] } else { [("b", across), ("l", up)] };
        let between = if scatter { "midCat" } else { "between" };
        let kind = if scatter { Kind::Value } else { Kind::Category };
        let [(first_side, first), (second_side, second)] = sides;
        let axis = Axis { kind, id: FIRST_AXIS, crosses: FIRST_AXIS + 1, side: first_side, settings: first, grid: scatter, hidden: false, between };
        let xml = axis.xml() + &Axis { kind: Kind::Value, id: FIRST_AXIS + 1, crosses: FIRST_AXIS, side: second_side, settings: second, grid: true, ..axis }.xml();
        if !secondary {
            return xml;
        }
        let other = Axis { id: FIRST_AXIS + 3, crosses: FIRST_AXIS + 2, side: "r", settings: None, grid: false, kind: Kind::Value, hidden: false, between };
        xml + &other.xml() + &Axis { id: FIRST_AXIS + 2, crosses: FIRST_AXIS + 3, side: "b", kind: Kind::Category, hidden: true, ..other }.xml()
    }

    fn xml(&self) -> String {
        let mixed = self.mixed();
        let single = mixed.is_none();
        let plots = mixed.unwrap_or_else(|| vec![Plot { kind: self.kind, secondary: false, series: (0..self.series.len()).collect() }]);
        let secondary = plots.iter().any(|plot| plot.secondary);
        let body: String = plots.iter().map(|plot| self.plot_xml(plot, single || plot.kind != "line")).collect();
        let axes = if self.is_round() { String::new() } else { self.axes_xml(secondary) };
        let title = self.element.filled("chartTitle").map(|text| axes::title(text, TITLE_SIZE));
        let untitled = u8::from(title.is_none());
        let wanted = self.element.get("chartLegend").and_then(Value::as_bool).unwrap_or(self.is_round() || self.series.len() > 1);
        let legend = if wanted { format!("<c:legend><c:legendPos val=\"b\"/><c:overlay val=\"0\"/>{}</c:legend>", axes::labels()) } else { String::new() };
        format!(
            "{HEADER}<c:chartSpace xmlns:c=\"{CHART}\" xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\" xmlns:r=\"{OFFICE}\"><c:date1904 val=\"0\"/><c:roundedCorners val=\"0\"/><c:chart>{}<c:autoTitleDeleted val=\"{untitled}\"/><c:plotArea><c:layout/>{body}{axes}{CLEAR}</c:plotArea>{legend}<c:plotVisOnly val=\"1\"/><c:dispBlanksAs val=\"gap\"/></c:chart>{CLEAR}<c:externalData r:id=\"rId1\"><c:autoUpdate val=\"0\"/></c:externalData></c:chartSpace>",
            title.unwrap_or_default()
        )
    }

    fn columns(&self) -> Vec<Column> {
        let cells = |values: Vec<Option<f64>>| values.into_iter().map(|value| value.map_or(Cell::Empty, Cell::Number)).collect();
        if self.kind == "scatter" {
            return self.series.iter().flat_map(|item| {
                let points = Points::of(item);
                [("X".to_owned(), points.xs), (series::name(item), points.ys), (String::new(), points.sizes)].map(|(name, values)| Column { name, cells: cells(values) })
            }).collect();
        }
        let labels = self.element.list("chartCategories").iter().map(|label| Cell::Text(series::label(label))).collect();
        let first = Column { name: String::new(), cells: labels };
        std::iter::once(first).chain(self.series.iter().map(|item| Column { name: series::name(item), cells: cells(Points::of(item).ys) })).collect()
    }
}

impl<'a> Page<'a> {
    pub fn chart(&mut self, element: &'a Object, place: Place) -> Option<Drawn> {
        let chart = Chart::new(element)?;
        let relation = {
            let mut files = self.deck.files.borrow_mut();
            let number = files.count("ppt/charts/") / 2 + 1;
            let path = format!("ppt/charts/chart{number}.xml");
            let sheet = format!("Microsoft_Excel_Worksheet{number}.xlsx");
            let mut rels = Rels::default();
            rels.add(&format!("{OFFICE}/package"), &format!("../embeddings/{sheet}"));
            files.add(rels_path(&path), rels.xml());
            files.add(path, chart.xml());
            files.books.push((format!("ppt/embeddings/{sheet}"), chart.columns()));
            format!("../charts/chart{number}.xml")
        };
        let id = self.relate("chart", &relation);
        let place = place.upright();
        let graphic = format!("<c:chart xmlns:c=\"{CHART}\" r:id=\"{id}\"/>");
        Some(Drawn { xml: graphic_frame(&self.identity(element, None), &place, CHART, &graphic), bounds: place.bounds(), groupable: true })
    }
}
