use super::attrs::{mark, Attrs};
use super::build::{counted, edge, shaded, twips, valued};
use super::frame::{Frame, Head};
use super::order::{ordered, place, CELL, ROW, TABLE};
use super::Writer;
use crate::json::{content, kind};
use crate::xml::Element;
use serde_json::Value;
use std::collections::BTreeMap;

const MAX_COLUMNS: usize = 63;
const LEAST_COLUMN: i64 = 375;
const SIDES: [&str; 6] = ["top", "left", "bottom", "right", "insideH", "insideV"];
const CELL_SIDES: [&str; 4] = ["top", "left", "bottom", "right"];
const BORDER_COLOR: &str = "334155";
const GRID_COLOR: &str = "C8CED8";
const FIFTIETHS: f64 = 50.0;
const MARGINS: (i64, i64) = (80, 120);
const STRIPE: &str = "F5F7FB";
const BOX_STROKE: &str = "94A3B8";
const BOX_MARGINS: (i64, i64) = (120, 160);
const WHITE: &str = "FFFFFF";
const FILLS: [(&str, &str, Option<&str>); 8] = [
    ("blue", "2B579A", Some(WHITE)), ("dark", "1F2430", Some(WHITE)), ("green", "107C41", Some(WHITE)), ("striped", "E8EDF5", None), ("grid", "F1F4F8", None), ("lines", "F8FAFC", None), ("plain", "", None), ("report", "", None),
];

struct Grid {
    widths: Vec<i64>,
    fixed: bool,
}

struct Look<'a> {
    table: Attrs<'a>,
    preset: &'a str,
    fill: &'static str,
    head: Head,
    margins: (i64, i64),
}

struct Spot {
    column: usize,
    span: usize,
}

#[derive(Clone, Copy)]
struct Held {
    rows: usize,
    span: usize,
}

fn span(cell: &Value, name: &str) -> usize {
    (Attrs::of(cell).given(name).unwrap_or(1.0) as usize).clamp(1, MAX_COLUMNS)
}

fn rows_of(table: &Value) -> Vec<&Value> {
    content(table).iter().filter(|row| !content(row).is_empty()).collect()
}

fn layout(rows: &[&Value]) -> Vec<Vec<Spot>> {
    let mut held: BTreeMap<usize, Held> = BTreeMap::new();
    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        let mut column = 0;
        let mut spots = Vec::new();
        for cell in content(row) {
            while let Some(open) = held.get(&column).filter(|open| open.rows > 0) {
                column += open.span;
            }
            spots.push(Spot { column, span: span(cell, "colspan") });
            column += span(cell, "colspan");
        }
        held.values_mut().for_each(|open| open.rows = open.rows.saturating_sub(1));
        for (cell, spot) in content(row).iter().zip(&spots) {
            held.insert(spot.column, Held { rows: span(cell, "rowspan") - 1, span: spot.span });
        }
        out.push(spots);
    }
    out
}

fn grid(rows: &[&Value], spots: &[Vec<Spot>], room: i64) -> Grid {
    let count = spots.iter().flatten().map(|spot| spot.column + spot.span).max().unwrap_or(1);
    let mut widths = vec![0; count];
    for (row, places) in rows.iter().zip(spots) {
        for (cell, spot) in content(row).iter().zip(places) {
            let given = Attrs::of(cell).get("colwidth").as_array().into_iter().flatten().map(|width| twips(width.as_f64().unwrap_or(0.0)));
            for (at, width) in given.take(spot.span).enumerate().filter(|entry| entry.1 > 0) {
                widths[spot.column + at] = width;
            }
        }
    }
    let open = widths.iter().filter(|width| **width == 0).count() as i64;
    let fixed = open < count as i64;
    if open > 0 {
        let rest = ((room - widths.iter().sum::<i64>()) / open).max(LEAST_COLUMN);
        widths.iter_mut().filter(|width| **width == 0).for_each(|width| *width = rest);
    }
    Grid { widths, fixed }
}

fn margins(name: &str, sides: (i64, i64)) -> Element {
    let side = |(name, width): (&str, i64)| Element::new(name).with("w:w", width.to_string()).with("w:type", "dxa");
    Element::new(name).holding_all([("w:top", sides.0), ("w:left", sides.1), ("w:bottom", sides.0), ("w:right", sides.1)].map(side))
}

fn borders(preset: &str) -> Element {
    let line = |name: &&str| {
        let inner = name.starts_with("inside");
        let vertical = ["left", "right", "insideV"].contains(name);
        let name = format!("w:{name}");
        match preset {
            "plain" => valued(&name, "nil"),
            "lines" if vertical => valued(&name, "nil"),
            "report" if vertical => valued(&name, "nil"),
            "report" if inner => edge(&name, "single", 4, "E2E8F0"),
            "report" => edge(&name, "single", 12, "1F3864"),
            _ => edge(&name, "single", 4, GRID_COLOR),
        }
    };
    Element::new("w:tblBorders").holding_all(SIDES.iter().map(line))
}

fn cell_borders(kind: &str) -> Option<Element> {
    let on: &[&str] = match kind {
        "all" => &CELL_SIDES,
        "none" => &[],
        "bottom" => &["bottom"],
        "top" => &["top"],
        "sides" => &["left", "right"],
        _ => return None,
    };
    let line = |side: &&str| if on.contains(side) { edge(&format!("w:{side}"), "single", 4, BORDER_COLOR) } else { valued(&format!("w:{side}"), "nil") };
    Some(Element::new("w:tcBorders").holding_all(CELL_SIDES.iter().map(line)))
}

fn percent(share: f64) -> Element {
    Element::new("w:tblW").with("w:w", ((share * FIFTIETHS).round() as i64).to_string()).with("w:type", "pct")
}

fn table_look(look: &Look<'_>, grid: &Grid) -> Element {
    let own = look.table;
    let loose = own.text("autofit") == "contents";
    let width = match own.given("tableWidth").filter(|width| *width > 0.0) {
        Some(width) => percent(width),
        None if loose => Element::new("w:tblW").with("w:w", "0").with("w:type", "auto"),
        None => percent(100.0),
    };
    let align = own.shown("tableAlign").filter(|align| ["center", "right"].contains(align)).map(|align| valued("w:jc", align));
    let layout = grid.fixed.then(|| Element::new("w:tblLayout").with("w:type", if loose { "autofit" } else { "fixed" }));
    ordered("w:tblPr", [width, borders(look.preset), margins("w:tblCellMar", look.margins)].into_iter().chain(align).chain(layout), TABLE)
}

fn look_of(table: &Value) -> Look<'_> {
    let own = Attrs::of(table);
    let preset = own.shown("tableStyle").unwrap_or("grid");
    let fill = FILLS.iter().find(|entry| entry.0 == preset).unwrap_or(&FILLS[4]);
    let padding = own.given("cellPadding").map(|px| (twips(px), twips(px)));
    Look { table: own, preset, fill: fill.1, head: Head { color: fill.2 }, margins: padding.unwrap_or(MARGINS) }
}

fn texts<'a>(node: &'a Value, out: &mut Vec<&'a Value>) {
    for child in content(node) {
        if content(child).is_empty() { out.push(child) } else { texts(child, out) }
    }
}

fn removed(row: &Value) -> Option<Attrs<'_>> {
    let mut leaves = Vec::new();
    texts(row, &mut leaves);
    let gone = |leaf: &&Value| match kind(leaf) {
        "text" => mark(leaf, "deletion").is_some(),
        kind => ["hardBreak", "paragraph"].contains(&kind),
    };
    leaves.iter().all(gone).then(|| leaves.iter().find_map(|leaf| mark(leaf, "deletion"))).flatten()
}

fn continued(spot: (usize, usize), grid: &Grid) -> Element {
    let width: i64 = grid.widths.iter().skip(spot.0).take(spot.1).sum();
    let size = Element::new("w:tcW").with("w:w", width.to_string()).with("w:type", "dxa");
    let wide = (spot.1 > 1).then(|| counted("w:gridSpan", spot.1 as i64));
    let look = ordered("w:tcPr", [size, Element::new("w:vMerge")].into_iter().chain(wide), CELL);
    Element::new("w:tc").holding(look).holding(Element::new("w:p"))
}

impl Writer<'_> {
    fn cell(&mut self, cell: &Value, at: (&Spot, usize), scene: (&Look<'_>, &Grid, &Frame)) -> Element {
        let (spot, row) = at;
        let (look, grid, frame) = scene;
        let own = Attrs::of(cell);
        let header = kind(cell) == "tableHeader";
        let width: i64 = grid.widths.iter().skip(spot.column).take(spot.span).sum();
        let stripe = look.preset == "striped" && row % 2 == 0;
        let base = if header { look.fill } else if stripe { STRIPE } else { "" };
        let fill = own.color("backgroundColor").unwrap_or_else(|| base.to_owned());
        let parts = [
            Some(Element::new("w:tcW").with("w:w", width.to_string()).with("w:type", "dxa")),
            (spot.span > 1).then(|| counted("w:gridSpan", spot.span as i64)),
            (span(cell, "rowspan") > 1).then(|| valued("w:vMerge", "restart")),
            cell_borders(own.text("cellBorders")),
            (!fill.is_empty()).then(|| shaded(&fill)),
            [("vertical-rl", "tbRl"), ("vertical-lr", "btLr")].into_iter().find(|entry| entry.0 == own.text("textDirection")).map(|entry| valued("w:textDirection", entry.1)),
            [("top", "top"), ("middle", "center"), ("bottom", "bottom")].into_iter().find(|entry| entry.0 == own.text("vAlign")).map(|entry| valued("w:vAlign", entry.1)),
        ];
        let room = ((width - 2 * look.margins.1).max(LEAST_COLUMN) as f64 / crate::units::TWIPS_PER_PX).min(frame.width);
        let inner = Frame { head: header.then_some(look.head), ..Frame::story(room) };
        let story = self.story(content(cell), &inner);
        Element::new("w:tc").holding(ordered("w:tcPr", parts.into_iter().flatten(), CELL)).holding_all(story)
    }

    fn row_look(&mut self, row: &Value, index: usize) -> Option<Element> {
        let own = Attrs::of(row);
        let mut out = Element::new("w:trPr");
        let height = twips(own.number("rowHeight"));
        if height > 0 {
            place(&mut out, counted("w:trHeight", height).with("w:hRule", "atLeast"), ROW);
        }
        let header = index == 0 && content(row).iter().any(|cell| kind(cell) == "tableHeader");
        if header || own.flag("repeatHeader") {
            place(&mut out, Element::new("w:tblHeader"), ROW);
        }
        if let Some(stamp) = removed(row) {
            place(&mut out, self.revision("w:del", stamp), ROW);
        }
        (!out.children.is_empty()).then_some(out)
    }

    pub fn table(&mut self, table: &Value, frame: &Frame) -> Vec<Element> {
        let rows = rows_of(table);
        if rows.is_empty() {
            return Vec::new();
        }
        let look = look_of(table);
        let spots = layout(&rows);
        let share = look.table.given("tableWidth").filter(|width| *width > 0.0).unwrap_or(100.0) / 100.0;
        let grid = grid(&rows, &spots, twips(frame.width * share));
        let columns = Element::new("w:tblGrid").holding_all(grid.widths.iter().map(|width| Element::new("w:gridCol").with("w:w", width.to_string())));
        let mut out = Element::new("w:tbl").holding(table_look(&look, &grid)).holding(columns);
        let mut held: BTreeMap<usize, Held> = BTreeMap::new();
        for (index, (row, places)) in rows.iter().zip(&spots).enumerate() {
            let mut cells: BTreeMap<usize, Element> = held.iter().filter(|open| open.1.rows > 0).map(|(column, open)| (*column, continued((*column, open.span), &grid))).collect();
            held.values_mut().for_each(|open| open.rows = open.rows.saturating_sub(1));
            for (cell, spot) in content(row).iter().zip(places) {
                cells.insert(spot.column, self.cell(cell, (spot, index), (&look, &grid, frame)));
                held.insert(spot.column, Held { rows: span(cell, "rowspan") - 1, span: spot.span });
            }
            out.push(Element::new("w:tr").holding_all(self.row_look(row, index)).holding_all(cells.into_values()));
        }
        vec![out]
    }

    pub fn boxed(&mut self, node: &Value, frame: &Frame) -> Vec<Element> {
        let own = Attrs::of(node);
        let share = if own.text("align") == "full" || own.get("align").is_null() { 100.0 } else { own.given("boxWidth").filter(|width| *width > 0.0).unwrap_or(50.0) };
        let width = frame.width * share / 100.0;
        let stroke = own.shown("stroke").map_or_else(|| Some(BOX_STROKE.to_owned()), super::attrs::color);
        let line = |side: &&str| stroke.as_ref().map_or_else(|| valued(&format!("w:{side}"), "nil"), |color| edge(&format!("w:{side}"), "single", 8, color));
        let lines = Element::new("w:tblBorders").holding_all(CELL_SIDES.iter().map(line));
        let align = own.shown("align").filter(|align| ["center", "right"].contains(align)).map(|align| valued("w:jc", align));
        let look = ordered("w:tblPr", [percent(share), lines, margins("w:tblCellMar", BOX_MARGINS)].into_iter().chain(align), TABLE);
        let inside = twips(width).max(LEAST_COLUMN);
        let story = self.story(content(node), &Frame::story((width - 2.0 * BOX_MARGINS.1 as f64 / crate::units::TWIPS_PER_PX).max(16.0)));
        let size = Element::new("w:tcW").with("w:w", inside.to_string()).with("w:type", "dxa");
        let cell = Element::new("w:tc").holding(ordered("w:tcPr", std::iter::once(size).chain(own.color("fill").map(|fill| shaded(&fill))), CELL)).holding_all(story);
        let columns = Element::new("w:tblGrid").holding(Element::new("w:gridCol").with("w:w", inside.to_string()));
        vec![Element::new("w:tbl").holding(look).holding(columns).holding(Element::new("w:tr").holding(cell))]
    }
}
