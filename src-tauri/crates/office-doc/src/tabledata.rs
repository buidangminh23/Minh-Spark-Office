use crate::document::{Document, StepKind};
use crate::inline::Inline;
use crate::node::{Blocks, Body, Kind, Node};
use crate::tableorder::{compare, number_of};
use crate::tables::Grid;
use crate::tree;
use std::sync::Arc;

const GROUP: usize = 3;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Sum {
    Total,
    Average,
    Count,
    Largest,
    Smallest,
}

impl Sum {
    fn of(self, values: &[f64]) -> f64 {
        let total: f64 = values.iter().sum();
        match self {
            Self::Total => total,
            Self::Average => total / values.len() as f64,
            Self::Count => values.len() as f64,
            Self::Largest => values.iter().copied().fold(f64::NEG_INFINITY, f64::max),
            Self::Smallest => values.iter().copied().fold(f64::INFINITY, f64::min),
        }
    }
}

fn written(value: f64) -> String {
    let text = format!("{:.2}", value.abs());
    let (whole, share) = text.split_once('.').unwrap_or((&text, ""));
    let mut grouped = String::new();
    for (index, digit) in whole.chars().enumerate() {
        if index > 0 && (whole.len() - index) % GROUP == 0 {
            grouped.push('.');
        }
        grouped.push(digit);
    }
    let share = share.trim_end_matches('0');
    let sign = if value < 0.0 && text.bytes().any(|byte| (b'1'..=b'9').contains(&byte)) { "-" } else { "" };
    if share.is_empty() { format!("{sign}{grouped}") } else { format!("{sign}{grouped},{share}") }
}

fn words(table: &Node, grid: &Grid, (row, column): (usize, usize)) -> String {
    let cell = grid.covering(row, column).and_then(|spot| table.children().get(spot.row)?.children().get(spot.index));
    cell.map(|cell| crate::clip::text_of(cell.children(), " ")).unwrap_or_default()
}

fn gather(blocks: &[Arc<Node>], line: &mut Inline, (filled, extras): (&mut bool, &mut Blocks)) {
    for node in blocks {
        match &node.body {
            Body::Text(text) if !text.is_empty() => {
                if std::mem::replace(filled, true) {
                    line.append(Inline::line_break(Default::default()));
                }
                line.append(text.clone());
            }
            Body::Text(_) => {}
            Body::Blocks(children) if node.kind != Kind::Table => gather(children, line, (filled, extras)),
            _ => extras.push(node.clone()),
        }
    }
}

fn as_lines(table: &Node) -> Blocks {
    let mut lines = Blocks::new();
    for row in table.children() {
        let (mut line, mut extras) = (Inline::default(), Blocks::new());
        for (index, cell) in row.children().iter().enumerate() {
            if index > 0 {
                line.append(Inline::plain("\t", Default::default()));
            }
            gather(cell.children(), &mut line, (&mut false, &mut extras));
        }
        lines.push(Node::text(Kind::Paragraph, line));
        lines.append(&mut extras);
    }
    lines
}

fn sorted(table: &mut Node, column: usize, descending: bool) {
    let grid = Grid::of(table);
    let rows = table.children().to_vec();
    let is_header = |row: &Arc<Node>| !row.children().is_empty() && row.children().iter().all(|cell| cell.kind == Kind::HeaderCell);
    let head = rows.iter().position(|row| !is_header(row)).unwrap_or(rows.len().min(1));
    let mut body: Vec<(String, Arc<Node>)> = rows.iter().enumerate().skip(head).map(|(index, row)| (words(table, &grid, (index, column)), row.clone())).collect();
    body.sort_by(|left, right| if descending { compare(&right.0, &left.0) } else { compare(&left.0, &right.0) });
    table.body = Body::Blocks(rows.into_iter().take(head).chain(body.into_iter().map(|entry| entry.1)).collect());
}

impl Document {
    pub fn can_sort_table(&self) -> bool {
        self.inside_table().is_some_and(|inside| inside.grid.spots.iter().all(|spot| spot.rows == 1))
    }

    pub fn sort_table(&mut self, descending: bool) {
        if self.can_sort_table() {
            self.change_table(|table, inside| sorted(table, inside.spot.column, descending));
        }
    }

    pub fn table_to_text(&mut self) {
        let Some(inside) = self.inside_table() else { return };
        self.transact(StepKind::Other, |document| {
            document.rework_at(&inside.table, |blocks, at| {
                let Some((last, parent)) = at.split_last() else { return };
                let Some(siblings) = tree::children_mut(blocks, parent) else { return };
                let lines = as_lines(&siblings[*last]);
                siblings.splice(*last..=*last, lines);
            });
            document.place(inside.table, 0);
        });
    }

    pub fn put_table_sum(&mut self, sum: Sum, leftward: bool) -> bool {
        let Some(inside) = self.inside_table() else { return false };
        let Some(table) = tree::node_at(&self.blocks, &inside.table) else { return false };
        let (row, column) = (inside.spot.row, inside.spot.column);
        let mut seen = Vec::new();
        let mut values = Vec::new();
        for index in 0..if leftward { column } else { row } {
            let place = if leftward { (row, index) } else { (index, column) };
            let Some(spot) = inside.grid.covering(place.0, place.1).filter(|spot| !seen.contains(spot)) else { continue };
            seen.push(spot);
            values.extend(number_of(&words(table, &inside.grid, place)));
        }
        if values.is_empty() {
            return false;
        }
        let marks = self.typing_marks();
        self.transact(StepKind::Other, |document| document.insert_inline(Inline::plain(&written(sum.of(&values)), marks)));
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{doc, place, shape, undone};
    use serde_json::{json, Value};

    fn table(rows: &[&[&str]]) -> Document {
        let cell = |kind: &str, text: &str| json!({"type": kind, "content": [{"type": "paragraph", "content": if text.is_empty() { json!([]) } else { json!([{"type": "text", "text": text}]) }}]});
        let row = |(index, cells): (usize, &&[&str])| json!({"type": "tableRow", "content": cells.iter().map(|text| cell(if index == 0 { "tableHeader" } else { "tableCell" }, text)).collect::<Vec<Value>>()});
        doc(json!([{"type": "table", "attrs": {"kept": 1}, "content": rows.iter().enumerate().map(row).collect::<Vec<_>>()}, {"type": "paragraph"}]))
    }

    fn column(document: &Document, at: usize) -> Vec<String> {
        document.blocks()[0].children().iter().map(|row| row.children()[at].children()[0].inline().unwrap().text.clone()).collect()
    }

    #[test]
    fn rows_are_sorted_under_their_heading() {
        let mut document = table(&[&["Tên", "Giá"], &["cam", "1.200"], &["ổi", "90"], &["bưởi", "15.000"]]);
        let bytes = document.bytes().unwrap();
        place(&mut document, &[0, 1, 1, 0], 0);
        document.sort_table(false);
        assert_eq!(column(&document, 0), ["Tên", "ổi", "cam", "bưởi"]);
        document.sort_table(true);
        assert_eq!(column(&document, 1), ["Giá", "15.000", "1.200", "90"]);
        undone(&mut document, &bytes);
        place(&mut document, &[0, 1, 0, 0], 0);
        document.sort_table(false);
        assert_eq!(column(&document, 0), ["Tên", "bưởi", "cam", "ổi"]);
    }

    #[test]
    fn a_table_becomes_lines_with_tabs() {
        let mut document = table(&[&["a", "b"], &["", "d"]]);
        let bytes = document.bytes().unwrap();
        place(&mut document, &[0, 0, 0, 0], 0);
        document.table_to_text();
        assert_eq!(shape(&document), "paragraph:a\tb paragraph:\td paragraph:");
        document.type_text("x");
        undone(&mut document, &bytes);
    }

    #[test]
    fn sums_are_written_into_the_cell() {
        let mut document = table(&[&["Giá", ""], &["1.200,5", "4"], &["x", ""], &["800", ""], &["", ""]]);
        let bytes = document.bytes().unwrap();
        for (sum, wanted) in [(Sum::Total, "2.000,5"), (Sum::Average, "1.000,25"), (Sum::Count, "2"), (Sum::Largest, "1.200,5"), (Sum::Smallest, "800")] {
            place(&mut document, &[0, 4, 0, 0], 0);
            assert!(document.put_table_sum(sum, false));
            assert_eq!(column(&document, 0)[4], wanted);
            undone(&mut document, &bytes);
        }
        place(&mut document, &[0, 2, 1, 0], 0);
        assert!(!document.put_table_sum(Sum::Total, true));
        assert_eq!((written(-0.001), written(-1234.5), written(1e6)), ("0".into(), "-1.234,5".into(), "1.000.000".into()));
    }
}
