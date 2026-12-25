use crate::document::{Document, StepKind};
use crate::node::{Blocks, Body, Kind, Node};
use crate::tables::{cell_mut, set_widths, widths, Grid, Inside, Spot};
use crate::tree::{self, joined, node_at};
use serde_json::Value as Json;
use std::sync::Arc;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fitting {
    Contents,
    Window,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct TableState {
    pub style: String,
    pub borders: String,
    pub align: String,
    pub direction: String,
    pub can_merge: bool,
    pub can_split: bool,
    pub header_row: bool,
    pub header_column: bool,
    pub repeats: bool,
}

fn is_blank(cell: &Node) -> bool {
    matches!(cell.children(), [only] if only.kind == Kind::Paragraph && only.inline().is_some_and(|inline| inline.is_empty()))
}

fn cell_at<'a>(table: &'a Node, spot: &Spot) -> &'a Arc<Node> {
    &table.children()[spot.row].children()[spot.index]
}

fn merged(table: &Node, inside: &Inside) -> Option<Node> {
    let mut spots = inside.spots.iter().map(|spot| cell_at(table, spot));
    let mut cell = Node::clone(spots.next()?);
    let mut blocks = if is_blank(&cell) { Blocks::new() } else { cell.children().to_vec() };
    blocks.extend(spots.filter(|cell| !is_blank(cell)).flat_map(|cell| cell.children().iter().cloned()));
    if blocks.is_empty() {
        blocks.push(Node::paragraph());
    }
    let mut sizes = widths(&cell);
    sizes.resize(inside.columns.len(), 0.0);
    cell.body = Body::Blocks(blocks);
    cell.set("colspan", &Json::from(inside.columns.len()));
    cell.set("rowspan", &Json::from(inside.rows.len()));
    set_widths(&mut cell, sizes);
    Some(cell)
}

fn merge(table: &mut Node, inside: &Inside) {
    let (Some(cell), Some(first)) = (merged(table, inside), inside.spots.first()) else { return };
    let Some(rows) = table.children_mut() else { return };
    for spot in inside.spots.iter().skip(1).rev() {
        if let Some(cells) = Arc::make_mut(&mut rows[spot.row]).children_mut() {
            cells.remove(spot.index);
        }
    }
    if let Some(cells) = Arc::make_mut(&mut rows[first.row]).children_mut() {
        cells[first.index] = Arc::new(cell);
    }
}

fn split(table: &mut Node, inside: &Inside) {
    let spot = inside.spot;
    let whole = cell_at(table, &spot).clone();
    let mut sizes = widths(&whole);
    sizes.resize(spot.columns, 0.0);
    let piece = |row: usize, column: usize| {
        let mut cell = Node::clone(&whole);
        if (row, column) != (0, 0) {
            cell.body = Body::Blocks(vec![Node::paragraph()]);
        }
        cell.set("colspan", &Json::from(1));
        cell.set("rowspan", &Json::from(1));
        set_widths(&mut cell, vec![sizes[column]]);
        Arc::new(cell)
    };
    let Some(rows) = table.children_mut() else { return };
    for row in 0..spot.rows {
        let at = inside.grid.slot(spot.row + row, spot.column);
        if let Some(cells) = Arc::make_mut(&mut rows[spot.row + row]).children_mut() {
            cells.splice(at..at + usize::from(row == 0), (0..spot.columns).map(|column| piece(row, column)));
        }
    }
}

fn is_headed(table: &Node, grid: &Grid, by_row: bool) -> bool {
    let mut edge = grid.spots.iter().filter(|spot| if by_row { spot.row == 0 } else { spot.column == 0 }).peekable();
    edge.peek().is_some() && edge.all(|spot| cell_at(table, spot).kind == Kind::HeaderCell)
}

fn toggle_header(table: &mut Node, grid: &Grid, by_row: bool) {
    let kind = if is_headed(table, grid, by_row) { Kind::Cell } else { Kind::HeaderCell };
    let from = usize::from(is_headed(table, grid, !by_row));
    let is_edge = |spot: &&Spot| if by_row { spot.row == 0 && spot.column + spot.columns > from } else { spot.column == 0 && spot.row + spot.rows > from };
    for spot in grid.spots.iter().filter(is_edge) {
        if let Some(cell) = cell_mut(table, spot) {
            cell.kind = kind;
        }
    }
}

fn repeats(table: &Node, inside: &Inside) -> bool {
    table.children()[inside.rows.clone()].iter().all(|row| row.flag("repeatHeader"))
}

impl Document {
    pub fn table_state(&self) -> Option<TableState> {
        let inside = self.inside_table()?;
        let table = node_at(&self.blocks, &inside.table)?;
        let cell = cell_at(table, &inside.spot);
        let word = |node: &Node, key: &str| node.word(key).unwrap_or_default();
        let style = table.word("tableStyle").unwrap_or_else(|| "grid".to_owned());
        let align = cell.word("vAlign").unwrap_or_else(|| "top".to_owned());
        Some(TableState {
            style,
            borders: word(cell, "cellBorders"),
            align,
            direction: word(cell, "textDirection"),
            can_merge: inside.spots.len() > 1,
            can_split: inside.spots.len() == 1 && inside.spot.rows * inside.spot.columns > 1,
            header_row: is_headed(table, &inside.grid, true),
            header_column: is_headed(table, &inside.grid, false),
            repeats: repeats(table, &inside),
        })
    }

    pub fn merge_cells(&mut self) -> bool {
        let Some(inside) = self.inside_table().filter(|inside| inside.spots.len() > 1) else { return false };
        self.as_one(|document| {
            document.change_table(merge);
            document.enter_cell(&joined(&inside.table, &[inside.spots[0].row, inside.spots[0].index]));
        });
        true
    }

    pub fn split_cell(&mut self) -> bool {
        if !self.table_state().is_some_and(|state| state.can_split) {
            return false;
        }
        self.change_table(split);
        true
    }

    pub fn split_table(&mut self) -> bool {
        let Some(inside) = self.inside_table().filter(|inside| inside.spot.row > 0) else { return false };
        let row = inside.spot.row;
        self.transact(StepKind::Other, |document| {
            document.rework_at(&inside.table, |blocks, at| {
                let Some((last, parent)) = at.split_last() else { return };
                let Some(siblings) = tree::children_mut(blocks, parent) else { return };
                let table = siblings[*last].clone();
                let (top, bottom) = table.children().split_at(row);
                siblings.splice(*last..=*last, [table.like(top.to_vec()), Node::paragraph(), table.like(bottom.to_vec())]);
            });
            let mut below = inside.table.clone();
            if let Some(last) = below.last_mut() {
                *last += 2;
            }
            document.enter_cell(&joined(&below, &[0, inside.spot.index]));
        });
        true
    }

    pub fn set_table(&mut self, key: &str, value: &Json) {
        self.change_table(|table, _| table.set(key, value));
    }

    pub fn set_cells(&mut self, key: &str, value: &Json) {
        self.change_table(|table, inside| {
            for spot in &inside.spots {
                if let Some(cell) = cell_mut(table, spot) {
                    cell.set(key, value);
                }
            }
        });
    }

    pub fn toggle_header(&mut self, by_row: bool) {
        self.change_table(|table, inside| toggle_header(table, &inside.grid, by_row));
    }

    pub fn toggle_repeat(&mut self) {
        self.change_table(|table, inside| {
            let value = if repeats(table, inside) { Json::Null } else { Json::Bool(true) };
            for row in table.children_mut().into_iter().flatten().take(inside.rows.end) {
                Arc::make_mut(row).set("repeatHeader", &value);
            }
        });
    }

    pub fn even_columns(&mut self) {
        self.change_table(|table, inside| forget_widths(table, &inside.grid));
    }

    pub fn fit_table(&mut self, fitting: Fitting) {
        self.change_table(|table, inside| {
            forget_widths(table, &inside.grid);
            table.set("autofit", &if fitting == Fitting::Contents { "contents" } else { "window" }.into());
        });
    }
}

fn forget_widths(table: &mut Node, grid: &Grid) {
    for spot in &grid.spots {
        if let Some(cell) = cell_mut(table, spot) {
            cell.set("colwidth", &Json::Null);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::document::Selection;
    use crate::tests::{doc, place, ready, shape, undone};
    use crate::tree::Position;
    use serde_json::json;

    fn table() -> Document {
        let cell = |text: &str| json!({"type": "tableCell", "attrs": {"colwidth": [100], "zOwn": text}, "content": [{"type": "paragraph", "content": [{"type": "text", "text": text}]}]});
        let row = |texts: [&str; 3]| json!({"type": "tableRow", "content": texts.map(cell)});
        doc(json!([{"type": "table", "content": [row(["a", "b", "c"]), row(["d", "e", "f"]), row(["g", "h", "i"])]}, {"type": "paragraph"}]))
    }

    fn pick(document: &mut Document, from: [usize; 2], to: [usize; 2]) {
        let at = |cell: [usize; 2]| Position::new(vec![0, cell[0], cell[1], 0], 0);
        document.select(Selection { anchor: at(from), head: at(to) });
    }

    fn cells(document: &Document) -> Vec<usize> {
        document.blocks()[0].children().iter().map(|row| row.children().len()).collect()
    }

    #[test]
    fn cells_are_merged_split_and_put_back() {
        let mut document = table();
        let before = document.bytes().unwrap();
        assert!(!document.merge_cells() && !document.split_cell());
        pick(&mut document, [0, 0], [1, 1]);
        assert!(document.table_state().unwrap().can_merge && document.merge_cells());
        assert_eq!(cells(&document), [2, 1, 3]);
        let merged = document.blocks()[0].children()[0].children()[0].clone();
        assert_eq!((merged.children().len(), merged.number("colspan"), merged.number("rowspan"), widths(&merged)), (4, Some(2.0), Some(2.0), vec![100.0, 0.0]));
        assert!(document.split_cell());
        assert_eq!(cells(&document), [3, 3, 3]);
        let mut kept = ready(&document.bytes().unwrap());
        assert_eq!(shape(&kept), shape(&document));
        pick(&mut kept, [0, 0], [0, 2]);
        assert!(kept.merge_cells());
        undone(&mut document, &before);
    }

    #[test]
    fn a_table_is_split_below_a_chosen_row() {
        let mut document = table();
        place(&mut document, &[0, 0, 0, 0], 0);
        assert!(!document.split_table());
        place(&mut document, &[0, 1, 1, 0], 0);
        assert!(document.split_table());
        assert_eq!((document.blocks()[0].children().len(), document.blocks()[1].kind, document.blocks()[2].children().len()), (1, Kind::Paragraph, 2));
        assert_eq!(document.selection().head.path, [2, 0, 1, 0]);
    }

    #[test]
    fn headers_borders_and_repeats_are_set_on_the_chosen_part() {
        let mut document = table();
        let before = document.bytes().unwrap();
        place(&mut document, &[0, 1, 1, 0], 0);
        document.toggle_header(true);
        document.toggle_header(false);
        document.set_table("tableStyle", &"blue".into());
        document.set_cells("cellBorders", &"all".into());
        document.set_cells("vAlign", &"middle".into());
        document.toggle_repeat();
        document.fit_table(Fitting::Contents);
        let state = document.table_state().unwrap();
        assert!(state.header_row && state.header_column && state.repeats && !state.can_split);
        assert_eq!((state.style.as_str(), state.borders.as_str(), state.align.as_str()), ("blue", "all", "middle"));
        let kept = ready(&document.bytes().unwrap());
        let table = &kept.blocks()[0];
        assert_eq!((table.children()[1].children()[0].kind, table.children()[1].children()[1].kind), (Kind::HeaderCell, Kind::Cell));
        assert_eq!((table.word("autofit").as_deref(), widths(&table.children()[0].children()[0]).len()), (Some("contents"), 0));
        document.toggle_header(true);
        assert_eq!(document.blocks()[0].children()[0].children()[0].kind, Kind::HeaderCell);
        undone(&mut document, &before);
    }
}
