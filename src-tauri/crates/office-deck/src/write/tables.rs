use super::page::Page;
use super::paint::{self, emu, Stroke};
use super::place::Place;
use super::run::{font_face, Look};
use super::shapes::Drawn;
use super::text;
use crate::css;
use crate::js::{Fields, Lookup, Object};
use serde_json::Value;

const TABLE: &str = "http://schemas.openxmlformats.org/drawingml/2006/table";
const HEADER_FILL: &str = "#D83B01";
const HEADER_TEXT: &str = "#FFFFFF";
const BORDER: &str = "CBD5E1";
const FONT_SIZE: f64 = 12.0;
const SIDES: [&str; 4] = ["lnL", "lnR", "lnT", "lnB"];

#[derive(Clone, Copy, PartialEq)]
struct Merge {
    row: usize,
    col: usize,
    rows: usize,
    cols: usize,
}

struct Grid<'a> {
    element: &'a Object,
    rows: Vec<&'a [Value]>,
    cols: usize,
    merges: Vec<Merge>,
    borders: String,
}

pub fn fractions(sizes: &[Value], count: usize) -> Vec<f64> {
    let last = sizes.last();
    let weights: Option<Vec<f64>> = (0..count).map(|index| sizes.get(index).or(last)?.as_f64().filter(|size| *size > 0.0)).collect();
    let weights = weights.unwrap_or_else(|| vec![1.0; count]);
    let total: f64 = weights.iter().sum();
    weights.into_iter().map(|weight| weight / total).collect()
}

impl Merge {
    fn covers(&self, row: usize, col: usize) -> bool {
        (self.row..self.row + self.rows).contains(&row) && (self.col..self.col + self.cols).contains(&col)
    }

    fn meets(&self, other: &Self) -> bool {
        self.row < other.row + other.rows && other.row < self.row + self.rows && self.col < other.col + other.cols && other.col < self.col + self.cols
    }

    fn read(value: &Value, rows: usize, cols: usize) -> Option<Self> {
        let whole = |name: &str| value.get(name)?.as_u64().map(|value| value as usize);
        let (row, col) = (whole("row").filter(|row| *row < rows)?, whole("col").filter(|col| *col < cols)?);
        let merge = Self { row, col, rows: whole("rowSpan")?.min(rows - row), cols: whole("colSpan")?.min(cols - col) };
        (merge.rows > 0 && merge.cols > 0 && merge.rows * merge.cols > 1).then_some(merge)
    }
}

impl<'a> Grid<'a> {
    fn new(element: &'a Object) -> Self {
        let rows: Vec<&[Value]> = element.list("tableData").iter().filter_map(Value::as_array).map(Vec::as_slice).collect();
        let cols = rows.iter().map(|row| row.len()).max().unwrap_or(0);
        let mut merges: Vec<Merge> = Vec::new();
        for merge in element.list("tableMerges").iter().filter_map(|value| Merge::read(value, rows.len(), cols)) {
            if !merges.iter().any(|known| known.meets(&merge)) {
                merges.push(merge);
            }
        }
        let border = element.text("tableBorderColor").and_then(css::parse).unwrap_or_else(|| BORDER.to_owned());
        let line = Stroke::plain(&border, 1.0).xml();
        let borders = SIDES.iter().map(|side| line.replacen("<a:ln ", &format!("<a:{side} "), 1).replace("</a:ln>", &format!("</a:{side}>"))).collect();
        Self { element, rows, cols, merges, borders }
    }

    fn style(&self, row: usize, col: usize) -> Object {
        let header = row == 0 && self.element.flag("tableHeaderRow");
        let named = |name: &str, fallback: &str| self.element.filled(name).unwrap_or(fallback).to_owned();
        let mut style = Object::new();
        style.put("fill", if header { named("tableHeaderColor", HEADER_FILL) } else { (if row % 2 == 0 { "#F8FAFC" } else { "#FFFFFF" }).to_owned() });
        style.put("color", if header { named("tableHeaderTextColor", HEADER_TEXT) } else { "#1E293B".to_owned() });
        style.put("bold", header);
        style.put("align", "center");
        style.put("verticalAlign", "middle");
        let own = self.element.list("tableCellStyles").get(row).and_then(|row| row.get(col)?.as_object());
        style.extend(own.into_iter().flatten().filter(|(_, value)| !value.is_null()).map(|(key, value)| (key.clone(), value.clone())));
        style
    }

    fn look(style: &Object) -> Look {
        Look {
            size: style.float("fontSize").filter(|size| *size > 0.0).unwrap_or(FONT_SIZE),
            face: font_face(style.text("fontFace")),
            paint: paint::css_solid(style.text("color"), 1.0).unwrap_or_else(|| paint::solid("000000", 1.0)),
            bold: style.flag("bold"),
            italic: style.flag("italic"),
            ..Look::default()
        }
    }

    fn cell(&self, row: usize, col: usize) -> String {
        let style = self.style(row, col);
        let look = Self::look(&style);
        let merge = self.merges.iter().find(|merge| merge.covers(row, col));
        let span = merge.map(|merge| span(merge, row, col)).unwrap_or_default();
        let shown = merge.is_none_or(|merge| (merge.row, merge.col) == (row, col));
        let value = self.rows[row].get(col).and_then(Value::as_str).filter(|_| shown).unwrap_or_default();
        let align = text::align(style.text("align").unwrap_or_default());
        let paragraphs: String = value.split('\n').map(|line| text::paragraph(align, &look.run(line), &look)).collect();
        let padding: Vec<f64> = style.list("padding").iter().filter_map(Value::as_f64).collect();
        let insets = match padding[..] {
            [top, right, bottom, left] => [("marL", left), ("marR", right), ("marT", top), ("marB", bottom)].iter().map(|(name, side)| format!(" {name}=\"{}\"", emu(side.max(0.0)))).collect(),
            _ => String::new(),
        };
        let anchor = text::anchor(style.text("verticalAlign").unwrap_or_default());
        let fill = paint::css_solid(style.text("fill"), 1.0).unwrap_or_else(|| "<a:noFill/>".to_owned());
        format!("<a:tc{span}><a:txBody><a:bodyPr/><a:lstStyle/>{paragraphs}</a:txBody><a:tcPr{insets} anchor=\"{anchor}\">{}{fill}</a:tcPr></a:tc>", self.borders)
    }

    fn xml(&self, place: &Place) -> String {
        let widths = fractions(self.element.list("tableColumnWidths"), self.cols);
        let heights = fractions(self.element.list("tableRowHeights"), self.rows.len());
        let grid: String = widths.iter().map(|width| format!("<a:gridCol w=\"{}\"/>", emu(width * place.w))).collect();
        let rows: String = heights.iter().enumerate().map(|(row, height)| {
            let cells: String = (0..self.cols).map(|col| self.cell(row, col)).collect();
            format!("<a:tr h=\"{}\">{cells}</a:tr>", emu(height * place.h))
        }).collect();
        let first = if self.element.flag("tableHeaderRow") { " firstRow=\"1\"" } else { "" };
        format!("<a:tbl><a:tblPr{first}/><a:tblGrid>{grid}</a:tblGrid>{rows}</a:tbl>")
    }
}

fn span(merge: &Merge, row: usize, col: usize) -> String {
    let (first_row, first_col) = (row == merge.row, col == merge.col);
    let mut text = String::new();
    if first_col && merge.cols > 1 {
        text += &format!(" gridSpan=\"{}\"", merge.cols);
    }
    if first_row && merge.rows > 1 {
        text += &format!(" rowSpan=\"{}\"", merge.rows);
    }
    text += if first_col { "" } else { " hMerge=\"1\"" };
    text + if first_row { "" } else { " vMerge=\"1\"" }
}

pub fn graphic_frame(identity: &str, place: &Place, uri: &str, graphic: &str) -> String {
    let locks = if uri == TABLE { "<a:graphicFrameLocks noGrp=\"1\"/>" } else { "" };
    format!("<p:graphicFrame><p:nvGraphicFramePr>{identity}<p:cNvGraphicFramePr>{locks}</p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>{}<a:graphic><a:graphicData uri=\"{uri}\">{graphic}</a:graphicData></a:graphic></p:graphicFrame>", place.xfrm("p:xfrm"))
}

impl<'a> Page<'a> {
    pub fn table(&mut self, element: &'a Object, place: Place) -> Option<Drawn> {
        let grid = Grid::new(element);
        if grid.cols == 0 {
            return None;
        }
        let place = place.upright();
        let xml = graphic_frame(&self.identity(element, None), &place, TABLE, &grid.xml(&place));
        Some(Drawn { xml, bounds: place.bounds(), groupable: false })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn merged_cells_keep_a_full_grid() {
        let table = json!({"tableData": [["A", "", "B"], ["", "", "C"]], "tableMerges": [{"row": 0, "col": 0, "rowSpan": 2, "colSpan": 2}, {"row": 1, "col": 1, "rowSpan": 1, "colSpan": 2}], "tableColumnWidths": [1, 1, 2], "tableHeaderRow": true});
        let grid = Grid::new(table.as_object().expect("object"));
        let xml = grid.xml(&Place::at(0.0, 0.0, 400.0, 100.0));
        assert_eq!(xml.matches("<a:tc").count() - xml.matches("<a:tcPr").count(), 6);
        assert!(xml.contains("<a:tc gridSpan=\"2\" rowSpan=\"2\">") && xml.contains("<a:tc hMerge=\"1\" vMerge=\"1\">") && xml.contains("<a:gridCol w=\"2540000\"/>"), "{xml}");
    }
}
