use super::env::Env;
use super::frame::Frame;
use super::text_style::TextStyle;
use crate::color::{from_hex, hex, modify};
use crate::js::{self, Fields, Lookup, Object};
use crate::theme::{Fill, Palette, EMU_PER_POINT};
use crate::xml::Node;
use serde_json::Value;
use std::collections::BTreeMap;

const MEDIUM_STYLES: [&str; 6] = [
    "{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}",
    "{21E4AEA4-8DFA-4A89-87EB-49C32662AFE0}",
    "{F5AB1C69-6EDB-4FF4-983F-18BD219EF322}",
    "{00A15C55-8517-42AA-B614-E9B94910E393}",
    "{7DF18680-E054-41AD-8BC1-D1AEF772440D}",
    "{93296810-A885-4BE3-A3E7-6D5BEEA58F35}",
];
const MARGINS: [(&str, f64); 4] = [("marT", 45_720.0), ("marR", 91_440.0), ("marB", 45_720.0), ("marL", 91_440.0)];

type Regions = BTreeMap<String, Object>;

struct Merge {
    row: usize,
    column: usize,
    rows: usize,
    columns: usize,
}

fn across(name: Option<&str>) -> &'static str {
    match name {
        Some("ctr") => "center",
        Some("r") => "right",
        Some("just") => "justify",
        _ => "left",
    }
}

fn down(name: Option<&str>) -> &'static str {
    match name {
        Some("ctr") => "middle",
        Some("b") => "bottom",
        _ => "top",
    }
}

impl Merge {
    fn covers(&self, row: usize, column: usize) -> bool {
        (row, column) != (self.row, self.column) && (self.row..self.row + self.rows).contains(&row) && (self.column..self.column + self.columns).contains(&column)
    }

    fn fields(&self) -> Object {
        [("row", self.row), ("col", self.column), ("rowSpan", self.rows), ("colSpan", self.columns)].into_iter().map(|(name, value)| (name.to_owned(), value.into())).collect()
    }
}

struct Table<'a> {
    env: &'a Env<'a>,
    properties: Option<&'a Node>,
    cells: Vec<Vec<&'a Node>>,
    regions: Regions,
}

fn merges(cells: &[Vec<&Node>]) -> Vec<Merge> {
    let span = |cell: &Node, name: &str, limit: usize| cell.attr(name).and_then(js::parse_int).unwrap_or(1.0).clamp(1.0, limit as f64) as usize;
    let mut found = Vec::new();
    for (row, items) in cells.iter().enumerate() {
        for (column, cell) in items.iter().enumerate().filter(|(_, cell)| !cell.is_on("hMerge") && !cell.is_on("vMerge")) {
            let merge = Merge { row, column, rows: span(cell, "rowSpan", cells.len() - row), columns: span(cell, "gridSpan", items.len() - column) };
            if merge.rows * merge.columns > 1 {
                found.push(merge);
            }
        }
    }
    found
}

pub fn paragraph_text(paragraph: &Node) -> String {
    paragraph.children.iter().map(|part| if part.name == "a:br" { "\n".to_owned() } else { part.joined("a:t") }).collect()
}

fn cell_text(cell: &Node) -> String {
    let lines: Vec<String> = cell.child("a:txBody").into_iter().flat_map(|body| body.named("a:p")).map(paragraph_text).collect();
    lines.join("\n").trim().to_owned()
}

fn fill_css(container: Option<&Node>, palette: &Palette) -> Option<String> {
    match palette.fill(container)? {
        Fill::Solid(color) => Some(color.css()),
        Fill::None => Some("transparent".to_owned()),
        _ => None,
    }
}

fn medium_regions(accent: &str, palette: &Palette) -> Regions {
    let tint = |amount: &str| from_hex(accent).map_or_else(|| format!("#{accent}"), |rgb| format!("#{}", hex(modify(rgb, "tint", Some(amount)))));
    let named = |name: &str| format!("#{}", palette.theme.colors.get(name).map_or("000000", String::as_str));
    let mut edge = Object::new();
    edge.put("fill", format!("#{accent}"));
    edge.put("color", named("lt1"));
    edge.put("bold", true);
    let mut band = Object::new();
    band.put("fill", tint("40000"));
    let mut whole = Object::new();
    whole.put("fill", tint("20000"));
    whole.put("color", named("dk1"));
    let edges = ["firstRow", "lastRow", "firstCol", "lastCol"].map(|name| (name.to_owned(), edge.clone()));
    let bands = ["band1H", "band1V"].map(|name| (name.to_owned(), band.clone()));
    edges.into_iter().chain(bands).chain([("wholeTbl".to_owned(), whole)]).collect()
}

fn region_style(region: &Node, palette: &Palette) -> Object {
    let mut style = Object::new();
    let cell = region.child("a:tcStyle");
    let reference = || palette.color_in(cell?.child("a:fillRef")).map(|color| color.css());
    style.put_some("fill", fill_css(cell.and_then(|cell| cell.child("a:fill")), palette).or_else(reference));
    let text = region.child("a:tcTxStyle");
    style.put_some("color", palette.color_in(text).map(|color| color.css()));
    let bold = text.and_then(|text| text.attr("b")).filter(|bold| !matches!(*bold, "" | "def"));
    style.put_some("bold", bold.map(|bold| matches!(bold, "on" | "1" | "true")));
    style
}

pub fn read(node: &Node, env: &Env, frame: &Frame, group: Option<&str>) -> Object {
    let rows: Vec<&Node> = node.named("a:tr").collect();
    let cells: Vec<Vec<&Node>> = rows.iter().map(|row| row.named("a:tc").collect()).collect();
    let properties = node.child("a:tblPr");
    let styles = env.shared.table_styles.as_ref();
    let own_id = properties.and_then(|node| node.child("a:tableStyleId")).map(|id| id.text.trim());
    let id = own_id.or_else(|| styles?.attr("def")).unwrap_or_default();
    let known = styles.and_then(|list| list.named("a:tblStyle").find(|style| style.attr("styleId") == Some(id)));
    let accent = medium_accent(id, &env.palette).filter(|_| known.is_none());
    let regions = match accent {
        Some(accent) => medium_regions(accent, &env.palette),
        None => known.into_iter().flat_map(|style| &style.children).map(|region| (region.local().to_owned(), region_style(region, &env.palette))).collect(),
    };
    let border = cells.first().and_then(|row| row.first()?.path(&["a:tcPr", "a:lnL"]));
    let border = env.palette.line(border).and_then(|line| line.color).map(|color| color.css());
    let table = Table { env, properties, cells, regions };
    let mut element = env.placed("table", frame, group);
    table.put_cells(&mut element);
    let numbers = |values: Vec<Option<&str>>| values.into_iter().map(|value| value.and_then(js::to_number).map_or(Value::Null, js::number)).collect::<Vec<_>>();
    let columns = node.child("a:tblGrid").into_iter().flat_map(|grid| grid.named("a:gridCol")).map(|column| column.attr("w")).collect();
    element.put("tableColumnWidths", numbers(columns));
    element.put("tableRowHeights", numbers(rows.iter().map(|row| row.attr("h")).collect()));
    let light = || accent.and_then(|_| env.palette.theme.colors.get("lt1")).map(|color| format!("#{color}"));
    element.put_some("tableBorderColor", border.or_else(light));
    element
}

fn medium_accent<'a>(id: &str, palette: &Palette<'a>) -> Option<&'a str> {
    let index = MEDIUM_STYLES.iter().position(|style| style.eq_ignore_ascii_case(id))?;
    let name = format!("accent{}", index + 1);
    palette.theme.colors.get(palette.map.get(&name).unwrap_or(&name)).map(String::as_str)
}

impl Table<'_> {
    fn is_on(&self, name: &str) -> bool {
        self.properties.is_some_and(|node| node.is_on(name))
    }

    fn put_cells(&self, element: &mut Object) {
        let merges = merges(&self.cells);
        let covered = |row: usize, column: usize| merges.iter().any(|merge| merge.covers(row, column));
        let text = |row: usize, column: usize, cell: &Node| if covered(row, column) { String::new() } else { cell_text(cell) };
        let data: Vec<Value> = self.cells.iter().enumerate().map(|(row, cells)| cells.iter().enumerate().map(|(column, cell)| Value::from(text(row, column, cell))).collect::<Vec<_>>().into()).collect();
        let styles: Vec<Vec<Object>> = (0..self.cells.len()).map(|row| (0..self.cells[row].len()).map(|column| self.cell_style(row, column)).collect()).collect();
        element.put("tableRows", self.cells.len());
        element.put("tableCols", self.cells.iter().map(Vec::len).max().unwrap_or(0));
        element.put("tableData", data);
        if !merges.is_empty() {
            element.put("tableMerges", merges.iter().map(Merge::fields).collect::<Vec<_>>());
        }
        element.put("tableHeaderRow", self.is_on("firstRow"));
        let first = styles.first().and_then(|row| row.first());
        for (name, key) in [("tableHeaderColor", "fill"), ("tableHeaderTextColor", "color")] {
            element.put_some(name, first.and_then(|style| style.get(key)).cloned());
        }
        let styles: Vec<Value> = styles.into_iter().map(Value::from).collect();
        element.put("tableCellStyles", styles);
    }

    fn region(&self, row: usize, column: usize) -> Object {
        let (header, first_column) = (self.is_on("firstRow"), self.is_on("firstCol"));
        let (first, left) = (header && row == 0, first_column && column == 0);
        let last = self.is_on("lastRow") && row + 1 == self.cells.len();
        let right = self.is_on("lastCol") && column + 1 == self.cells[row].len();
        let band = |index: usize, offset: bool| (index + usize::from(offset)) % 2 == 0;
        let names = [
            (true, "wholeTbl"),
            (self.is_on("bandRow"), if band(row, header) { "band1H" } else { "band2H" }),
            (self.is_on("bandCol"), if band(column, first_column) { "band1V" } else { "band2V" }),
            (left, "firstCol"),
            (right, "lastCol"),
            (first, "firstRow"),
            (last, "lastRow"),
            (first && left, "nwCell"),
            (first && right, "neCell"),
            (last && left, "swCell"),
            (last && right, "seCell"),
        ];
        let regions = names.into_iter().filter(|(applies, _)| *applies).filter_map(|(_, name)| self.regions.get(name));
        regions.flat_map(|region| region.iter()).map(|(key, value)| (key.clone(), value.clone())).collect()
    }

    fn text_style(&self, cell: &Node) -> TextStyle {
        let palette = &self.env.palette;
        let Some(body) = cell.child("a:txBody") else { return TextStyle::default() };
        let paragraph = body.path(&["a:p", "a:pPr"]);
        let level = paragraph.and_then(|node| node.attr("lvl")).and_then(js::parse_int).unwrap_or(0.0).clamp(0.0, 8.0) as usize;
        TextStyle::run(body.first("a:r").and_then(|run| run.child("a:rPr")), palette)
            .over(&TextStyle::paragraph(paragraph, palette))
            .over(&TextStyle::level(body.child("a:lstStyle"), level, palette))
    }

    fn cell_style(&self, row: usize, column: usize) -> Object {
        let cell = self.cells[row][column];
        let region = self.region(row, column);
        let text = self.text_style(cell);
        let properties = cell.child("a:tcPr");
        let first = self.is_on("firstRow") && row == 0;
        let theme = &self.env.palette.theme;
        let named = |name: &str| format!("#{}", theme.colors.get(name).map_or("000000", String::as_str));
        let fallback_fill = || if first { named("accent1") } else if self.is_on("bandRow") && row % 2 == 0 { "#F8FAFC".to_owned() } else { "transparent".to_owned() };
        let fallback_color = || if first { "#FFFFFF".to_owned() } else { named(self.env.palette.map.get("tx1").map_or("dk1", String::as_str)) };
        let own = |name: &str| region.text(name).map(str::to_owned);
        let mut style = Object::new();
        style.put("fill", fill_css(properties, &self.env.palette).or_else(|| own("fill")).unwrap_or_else(fallback_fill));
        style.put("color", text.color.or_else(|| own("color")).unwrap_or_else(fallback_color));
        style.put("bold", text.bold.or_else(|| region.get("bold")?.as_bool()).unwrap_or(first));
        let scale = self.env.points_to_canvas();
        style.put_some("fontSize", text.size.filter(|size| *size != 0.0).map(|size| js::number(size * scale)));
        style.put("fontFace", text.font.as_deref().unwrap_or(&theme.minor_font));
        style.put("align", across(text.align.as_deref()));
        style.put("verticalAlign", down(properties.and_then(|node| node.attr("anchor"))));
        let margin = |(name, fallback): (&str, f64)| js::number(properties.and_then(|node| js::to_number(node.attr(name)?)).unwrap_or(fallback) / EMU_PER_POINT * scale);
        style.put("padding", MARGINS.map(margin).to_vec());
        style
    }
}
