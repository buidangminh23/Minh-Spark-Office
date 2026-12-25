use crate::document::{Document, Selection};
use crate::node::Node;
use crate::tables::{cell_mut, set_widths, widths, NARROWEST_COLUMN};
use crate::tree::{self, joined, Position};
use crate::units::UnitBody;
use crate::view::View;
use serde_json::{json, Value as Json};
use std::ops::Range;
use std::sync::Arc;

pub const LEAST_ROW: f64 = 12.0;
pub const LEAST_COLUMN: f64 = NARROWEST_COLUMN;
pub const MOST_PAD: f64 = 48.0;
const LEAST_WIDTH: f64 = 10.0;
const FULL_WIDTH: f64 = 100.0;
const LEFT: &str = "left";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reach {
    Cell,
    Row,
    Column,
    Table,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct TableShape {
    pub width: Option<f64>,
    pub align: String,
    pub pad: Option<f64>,
}

fn size_rows(table: &mut Node, rows: Range<usize>, height: &Json) {
    let Some(lines) = table.children_mut() else { return };
    lines.iter_mut().take(rows.end).skip(rows.start).for_each(|row| Arc::make_mut(row).set("rowHeight", height));
}

impl Document {
    fn table_node(&self) -> Option<&Arc<Node>> {
        tree::node_at(&self.blocks, &self.inside_table()?.table)
    }

    pub fn row_height(&self) -> Option<f64> {
        let row = self.inside_table()?.rows.start;
        self.table_node()?.children().get(row)?.number("rowHeight")
    }

    pub fn picked_rows(&self) -> Option<(usize, Range<usize>)> {
        let inside = self.inside_table()?;
        let rows = if inside.rows.len() > 1 { inside.rows } else { 0..inside.grid.rows };
        Some((inside.table[0], rows))
    }

    pub fn set_row_height(&mut self, height: Option<f64>) {
        let height = height.map_or(Json::Null, |height| json!(height.round().max(LEAST_ROW) as i64));
        self.change_table(|table, inside| size_rows(table, inside.rows.clone(), &height));
    }

    pub fn even_rows(&mut self, height: f64) {
        let Some((_, rows)) = self.picked_rows() else { return };
        self.change_table(|table, _| size_rows(table, rows, &json!(height.round().max(LEAST_ROW) as i64)));
    }

    pub fn column_width(&self) -> Option<f64> {
        let inside = self.inside_table()?;
        let cell = self.table_node()?.children().get(inside.spot.row)?.children().get(inside.spot.index)?;
        widths(cell).first().copied().filter(|width| *width > 0.0)
    }

    pub fn set_column_width(&mut self, width: Option<f64>) {
        let width = width.map_or(0.0, |width| width.round().max(LEAST_COLUMN));
        self.change_table(|table, inside| {
            for spot in &inside.grid.spots {
                let Some(cell) = cell_mut(table, spot) else { continue };
                let mut sizes = widths(cell);
                sizes.resize(spot.columns, 0.0);
                sizes.iter_mut().enumerate().filter(|(at, _)| inside.columns.contains(&(spot.column + at))).for_each(|(_, size)| *size = width);
                set_widths(cell, sizes);
            }
        });
    }

    pub fn pick_in_table(&mut self, reach: Reach) {
        let Some(inside) = self.inside_table() else { return };
        let (rows, columns) = match reach {
            Reach::Cell => (inside.rows, inside.columns),
            Reach::Row => (inside.rows, 0..inside.grid.columns),
            Reach::Column => (0..inside.grid.rows, inside.columns),
            Reach::Table => (0..inside.grid.rows, 0..inside.grid.columns),
        };
        let edge = |row: usize, column: usize, is_first: bool| {
            let spot = inside.grid.covering(row, column)?;
            let cell = joined(&inside.table, &[spot.row, spot.index]);
            let node = tree::node_at(&self.blocks, &cell)?;
            let leaf = tree::edge_leaf(node, is_first)?;
            let offset = if is_first { 0 } else { tree::node_at(node.children(), &leaf).and_then(|leaf| leaf.inline()).map_or(0, |text| text.len()) };
            Some(Position::new(joined(&cell, &leaf), offset))
        };
        if let (Some(anchor), Some(head)) = (edge(rows.start, columns.start, true), edge(rows.end - 1, columns.end - 1, false)) {
            self.select(Selection { anchor, head });
        }
    }

    pub fn table_shape(&self) -> Option<TableShape> {
        let table = self.table_node()?;
        let align = table.word("tableAlign").unwrap_or_else(|| LEFT.to_owned());
        Some(TableShape { width: table.number("tableWidth"), align, pad: table.number("cellPadding") })
    }

    pub fn set_table_shape(&mut self, shape: &TableShape) {
        let width = shape.width.filter(|width| *width >= LEAST_WIDTH).map_or(Json::Null, |width| json!(width.min(FULL_WIDTH).round() as i64));
        let pad = shape.pad.map_or(Json::Null, |pad| json!(pad.clamp(0.0, MOST_PAD).round() as i64));
        let align = if shape.align == LEFT { Json::Null } else { json!(shape.align) };
        self.change_table(|table, _| {
            for (key, value) in [("tableWidth", width), ("tableAlign", align), ("cellPadding", pad)] {
                table.set(key, &value);
            }
        });
    }
}

impl View {
    pub fn row_heights(&self, block: usize) -> Vec<f32> {
        let units = self.slots.get(block).and_then(|slot| slot.laid.as_ref()).map(|laid| laid.units.iter());
        units.into_iter().flatten().filter(|unit| matches!(unit.body, UnitBody::Row(_))).map(|unit| unit.height).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Position, Selection};

    fn table() -> Document {
        let mut document = Document::new().unwrap();
        document.insert_table(3, 2);
        document
    }

    fn heights(document: &Document) -> Vec<Option<f64>> {
        document.blocks()[0].children().iter().map(|row| row.number("rowHeight")).collect()
    }

    #[test]
    fn one_row_or_every_row_takes_a_height() {
        let mut document = table();
        document.set_row_height(Some(40.4));
        assert_eq!((document.row_height(), heights(&document)), (Some(40.0), vec![Some(40.0), None, None]));
        document.even_rows(3.0);
        assert_eq!(heights(&document), [Some(LEAST_ROW); 3]);
        let caret = Position::new(vec![0, 1, 0, 0], 0);
        document.select(Selection::caret(caret));
        document.set_row_height(None);
        assert_eq!(heights(&document), [Some(LEAST_ROW), None, Some(LEAST_ROW)]);
    }

    #[test]
    fn the_shape_of_a_table_is_kept_within_limits() {
        let mut document = table();
        assert_eq!(document.table_shape(), Some(TableShape { width: None, align: "left".into(), pad: None }));
        document.set_table_shape(&TableShape { width: Some(250.0), align: "center".into(), pad: Some(90.0) });
        assert_eq!(document.table_shape(), Some(TableShape { width: Some(100.0), align: "center".into(), pad: Some(48.0) }));
        document.set_table_shape(&TableShape { width: Some(3.0), align: "left".into(), pad: None });
        assert_eq!(document.table_shape(), Some(TableShape { align: "left".into(), ..TableShape::default() }));
        assert!(document.undo());
    }
    #[test]
    fn a_column_is_sized_and_parts_are_picked() {
        let mut document = table();
        document.set_column_width(Some(3.0));
        assert_eq!(document.column_width(), Some(LEAST_COLUMN));
        document.pick_in_table(Reach::Row);
        let picked = document.inside_table().unwrap();
        assert_eq!((picked.rows, picked.columns), (0..1, 0..2));
        document.pick_in_table(Reach::Table);
        assert_eq!(document.inside_table().unwrap().spots.len(), 6);
        document.set_column_width(None);
        assert_eq!(document.column_width(), None);
    }
}
