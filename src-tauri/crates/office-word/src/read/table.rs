use super::context::{Context, MAX_NESTING};
use crate::json::{self, Attrs};
use crate::units::{hex_color, number, TWIPS_PER_PX};
use crate::xml::Element;
use crate::Notice;
use serde_json::{Map, Value};
use std::collections::HashMap;

const MAX_SPAN: f64 = 100.0;
const CONTAINERS: [&str; 6] = ["sdt", "sdtContent", "customXml", "smartTag", "ins", "moveTo"];
const DEFAULT_PADDING: [f64; 4] = [0.0, 0.0, 7.2, 7.2];

struct Cell {
    attrs: Attrs,
    content: Vec<Value>,
    span: usize,
    rows: usize,
    widths: Vec<f64>,
}

struct Row {
    cells: Vec<Cell>,
    attrs: Attrs,
    header: bool,
}

pub fn unwrapped<'a>(parent: &'a Element, name: &str) -> Vec<&'a Element> {
    let mut out = Vec::new();
    for element in parent.elements() {
        if element.is(name) {
            out.push(element);
        } else if CONTAINERS.contains(&element.local()) {
            out.extend(unwrapped(element, name));
        }
    }
    out
}

fn count(holder: Option<&Element>, name: &str, least: f64) -> usize {
    holder.and_then(|holder| holder.child(name)).and_then(|child| child.number("val")).unwrap_or(least).floor().clamp(least, MAX_SPAN) as usize
}

fn span(cell: &Element) -> usize {
    count(cell.child("tcPr"), "gridSpan", 1.0)
}

fn before(row: &Element) -> usize {
    count(row.child("trPr"), "gridBefore", 0.0)
}

struct Grid {
    places: Vec<usize>,
    widths: Vec<f64>,
}

impl Grid {
    fn of(table: &Element, rows: &[&Element]) -> Self {
        let written: Vec<f64> = table.child("tblGrid").into_iter().flat_map(|grid| grid.children("gridCol")).map(|column| (column.number("w").unwrap_or(0.0) / TWIPS_PER_PX).round()).collect();
        let mut places = vec![0];
        for width in &written {
            places.push(places[places.len() - 1] + usize::from(*width > 0.0));
        }
        let collapsed = Self { places, widths: written.iter().copied().filter(|width| *width > 0.0).collect() };
        if !collapsed.widths.is_empty() && rows.iter().all(|row| collapsed.holds(row)) {
            return collapsed;
        }
        Self { places: (0..=written.len()).collect(), widths: written }
    }

    fn place(&self, column: usize) -> usize {
        let last = self.places.len() - 1;
        self.places[column.min(last)] + column.saturating_sub(last)
    }

    fn holds(&self, row: &Element) -> bool {
        let mut column = before(row);
        unwrapped(row, "tc").into_iter().all(|cell| {
            let start = self.place(column);
            column += span(cell);
            self.place(column) > start
        })
    }

    fn widths(&self, from: usize, to: usize) -> Vec<f64> {
        self.widths.get(from..to.min(self.widths.len())).unwrap_or_default().to_vec()
    }
}

fn shown(border: &Element) -> bool {
    !matches!(border.attr("val"), None | Some("none" | "nil"))
}

fn cell_borders(properties: Option<&Element>) -> Option<&'static str> {
    let borders = properties?.child("tcBorders")?;
    let side = |names: [&str; 2]| names.iter().find_map(|name| borders.child(name)).map(shown);
    match (side(["top", "top"]), side(["bottom", "bottom"]), side(["left", "start"]), side(["right", "end"])) {
        (Some(true), Some(true), Some(true), Some(true)) => Some("all"),
        (Some(false), Some(false), Some(false), Some(false)) => Some("none"),
        (Some(false), Some(true), Some(false), Some(false)) => Some("bottom"),
        (Some(true), Some(false), Some(false), Some(false)) => Some("top"),
        (Some(false), Some(false), Some(true), Some(true)) => Some("sides"),
        _ => None,
    }
}

fn cell_look(cell: &Element, context: &Context<'_>) -> Attrs {
    let mut out = Map::new();
    let properties = cell.child("tcPr");
    let mut set = |name: &str, value: Option<String>| {
        if let Some(value) = value {
            out.insert(name.to_owned(), value.into());
        }
    };
    let shading = properties.and_then(|own| own.child("shd"));
    set("backgroundColor", shading.and_then(|shading| hex_color(shading.attr("fill")).or_else(|| context.styles.theme.color(shading))));
    let align = properties.and_then(|own| own.child_attr("vAlign", "val"));
    set("vAlign", align.and_then(|align| ["top", "center", "bottom"].contains(&align).then(|| align.replace("center", "middle"))));
    let direction = match properties.and_then(|own| own.child_attr("textDirection", "val")) {
        Some("tbRl" | "tbRlV" | "tbV" | "rl" | "rlV") => Some("vertical-rl"),
        Some("btLr" | "lr" | "lrV") => Some("vertical-lr"),
        _ => None,
    };
    set("textDirection", direction.map(str::to_owned));
    set("cellBorders", cell_borders(properties).map(str::to_owned));
    out
}

fn merge(cell: &Element) -> Option<&str> {
    cell.child("tcPr")?.child("vMerge").map(|merge| merge.attr("val").unwrap_or("continue"))
}

fn blank(grid: &Grid, count: usize) -> Cell {
    Cell { attrs: json::attrs([("cellBorders", "none".into())]), content: vec![json::paragraph()], span: count, rows: 1, widths: grid.widths(0, count) }
}

fn row_look(row: &Element) -> Attrs {
    let mut out = Map::new();
    let height = row.child("trPr").and_then(|own| own.child("trHeight")).and_then(|height| height.number("val")).filter(|height| *height > 0.0);
    if let Some(height) = height {
        out.insert("rowHeight".to_owned(), number((height / TWIPS_PER_PX).round()));
    }
    out
}

fn cell_node(cell: Cell, header: bool) -> Value {
    let mut attrs = cell.attrs;
    if cell.span > 1 {
        attrs.insert("colspan".to_owned(), cell.span.into());
    }
    if cell.rows > 1 {
        attrs.insert("rowspan".to_owned(), cell.rows.into());
    }
    if !cell.widths.is_empty() && cell.widths.iter().all(|width| *width > 0.0) {
        attrs.insert("colwidth".to_owned(), cell.widths.iter().map(|width| number(*width)).collect());
    }
    json::node(if header { "tableHeader" } else { "tableCell" }, attrs, cell.content)
}

fn preset(borders: &HashMap<String, bool>) -> &'static str {
    let on = |name: &str| borders.get(name).copied().unwrap_or(false);
    let sides = on("left") || on("right") || on("start") || on("end") || on("insideV");
    match (sides, on("insideH") || on("top") || on("bottom")) {
        (true, _) => "grid",
        (false, true) => "lines",
        (false, false) => "plain",
    }
}

fn paddings(properties: &[&Element]) -> Option<f64> {
    let margins = properties.iter().rev().find_map(|own| own.child("tblCellMar"))?;
    let side = |names: [&str; 2]| names.iter().find_map(|name| margins.child(name)).and_then(|side| side.number("w")).map(|twips| (twips / TWIPS_PER_PX * 10.0).round() / 10.0);
    let all = [side(["top", "top"]), side(["bottom", "bottom"]), side(["left", "start"]), side(["right", "end"])];
    let first = all[0]?;
    (all.iter().all(|side| *side == Some(first)) && all != DEFAULT_PADDING.map(Some)).then_some(first)
}

fn table_look(table: &Element, context: &Context<'_>) -> Attrs {
    let own = table.child("tblPr");
    let chain = context.styles.table_chain(own.and_then(|own| own.child_attr("tblStyle", "val")));
    let properties: Vec<&Element> = chain.into_iter().filter_map(|style| style.table.as_ref()).chain(own).collect();
    let mut borders = HashMap::new();
    for side in properties.iter().filter_map(|own| own.child("tblBorders")).flat_map(Element::elements) {
        borders.insert(side.local().to_owned(), shown(side));
    }
    let mut out = Map::new();
    let celled = table.descendants_outside("tcBorders", "tbl").iter().any(|borders| borders.elements().any(shown));
    let style = if borders.is_empty() && celled { "grid" } else { preset(&borders) };
    if style != "grid" {
        out.insert("tableStyle".to_owned(), style.into());
    }
    let align = properties.iter().rev().find_map(|own| own.child_attr("jc", "val"));
    if let Some(align) = align.and_then(|align| [("center", "center"), ("right", "right"), ("end", "right")].into_iter().find(|entry| entry.0 == align)) {
        out.insert("tableAlign".to_owned(), align.1.into());
    }
    if let Some(padding) = paddings(&properties) {
        out.insert("cellPadding".to_owned(), number(padding));
    }
    let width = own.and_then(|own| own.child("tblW")).filter(|width| width.attr("type") == Some("pct"));
    let percent = width.and_then(|width| width.attr("w")).and_then(|value| value.strip_suffix('%').map_or_else(|| crate::xml::parse_number(value).map(|value| value / 50.0), crate::xml::parse_number));
    if let Some(percent) = percent.map(f64::round).filter(|percent| *percent > 0.0 && *percent < 100.0) {
        out.insert("tableWidth".to_owned(), number(percent));
    }
    out
}

impl Context<'_> {
    fn cell_story(&mut self, cell: &Element) -> Vec<Value> {
        let outer = std::mem::take(&mut self.boxes);
        let content = self.story(cell);
        self.boxes = outer;
        content
    }

    fn rows(&mut self, rows: &[&Element], grid: &Grid) -> Vec<Row> {
        let mut out: Vec<Row> = Vec::with_capacity(rows.len());
        let mut merged: HashMap<usize, (usize, usize)> = HashMap::new();
        for (index, row) in rows.iter().enumerate() {
            let mut cells = Vec::new();
            let mut column = before(row);
            if grid.place(column) > 0 {
                cells.push(blank(grid, grid.place(column)));
            }
            for cell in unwrapped(row, "tc") {
                let start = grid.place(column);
                column += span(cell);
                let end = grid.place(column);
                if let Some(origin) = merged.get(&start).filter(|_| merge(cell) == Some("continue")).filter(|origin| origin.0 < index) {
                    out[origin.0].cells[origin.1].rows += 1;
                    continue;
                }
                merged.remove(&start);
                if merge(cell).is_some() {
                    merged.insert(start, (index, cells.len()));
                }
                cells.push(Cell { attrs: cell_look(cell, self), content: self.cell_story(cell), span: (end - start).max(1), rows: 1, widths: grid.widths(start, end) });
            }
            let header = row.child("trPr").and_then(|own| own.flag("tblHeader")) == Some(true);
            out.push(Row { cells, attrs: row_look(row), header });
        }
        out
    }

    pub fn table(&mut self, table: &Element) -> Value {
        if self.depth >= MAX_NESTING {
            self.notices.insert(Notice::DeepTables);
            return super::regions::flat(table);
        }
        self.depth += 1;
        let rows = unwrapped(table, "tr");
        let grid = Grid::of(table, &rows);
        let look = table_look(table, self);
        let built = self.rows(&rows, &grid);
        self.depth -= 1;
        let rows = built.into_iter().filter(|row| !row.cells.is_empty()).map(|row| json::node("tableRow", row.attrs, row.cells.into_iter().map(|cell| cell_node(cell, row.header)).collect())).collect::<Vec<_>>();
        if rows.is_empty() { json::paragraph() } else { json::node("table", look, rows) }
    }
}
