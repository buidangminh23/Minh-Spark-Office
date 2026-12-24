use crate::cut::shared;
use crate::document::Document;
use crate::node::{Body, Kind, Node};
use crate::tables::{Grid, Spot};
use crate::tree::{self, joined, node_at, Path};
use std::ops::Range;
use std::sync::Arc;

pub(crate) struct Picked {
    pub table: Path,
    pub rows: Range<usize>,
    pub columns: Range<usize>,
    pub spots: Vec<Spot>,
}

fn crosses(spot: &Spot, rows: &Range<usize>, columns: &Range<usize>) -> bool {
    spot.row < rows.end && spot.row + spot.rows > rows.start && spot.column < columns.end && spot.column + spot.columns > columns.start
}

fn around(spot: &Spot) -> (Range<usize>, Range<usize>) {
    (spot.row..spot.row + spot.rows, spot.column..spot.column + spot.columns)
}

fn union(left: &Range<usize>, right: &Range<usize>) -> Range<usize> {
    left.start.min(right.start)..left.end.max(right.end)
}

impl Picked {
    fn new(table: Path, grid: &Grid, first: &Spot, last: &Spot) -> Self {
        let ((rows, columns), (last_rows, last_columns)) = (around(first), around(last));
        let mut area = (union(&rows, &last_rows), union(&columns, &last_columns));
        loop {
            let spots: Vec<Spot> = grid.spots.iter().filter(|spot| crosses(spot, &area.0, &area.1)).copied().collect();
            let grown = spots.iter().map(around).fold(area.clone(), |area, spot| (union(&area.0, &spot.0), union(&area.1, &spot.1)));
            if grown == area {
                return Self { table, rows: area.0, columns: area.1, spots };
            }
            area = grown;
        }
    }

    pub fn paths(&self) -> Vec<Path> {
        self.spots.iter().map(|spot| joined(&self.table, &[spot.row, spot.index])).collect()
    }
}

impl Document {
    pub(crate) fn picked_cells(&self) -> Option<Picked> {
        let (anchor, head) = (&self.selection.anchor.path, &self.selection.head.path);
        let both = shared(anchor, head);
        let len = (1..=both).rev().find(|len| node_at(&self.blocks, &head[..*len]).is_some_and(|node| node.kind == Kind::Table))?;
        if both >= len + 2 {
            return None;
        }
        let grid = Grid::of(node_at(&self.blocks, &head[..len])?);
        let spot_of = |path: &Path| grid.at(*path.get(len)?, *path.get(len + 1)?);
        Some(Picked::new(head[..len].to_vec(), &grid, &spot_of(anchor)?, &spot_of(head)?))
    }

    pub(crate) fn covered_leaves(&self) -> Vec<(Path, Arc<Node>, Range<usize>)> {
        let length = |node: &Node| node.inline().map_or(0, |inline| inline.len());
        if let Some(picked) = self.picked_cells() {
            let inside = |cell: Path| {
                let node = node_at(&self.blocks, &cell)?;
                let (first, last) = (tree::edge_leaf(node, true)?, tree::edge_leaf(node, false)?);
                Some(tree::leaves(&self.blocks, &joined(&cell, &first), &joined(&cell, &last)).collect::<Vec<_>>())
            };
            return picked.paths().into_iter().filter_map(inside).flatten().map(|(path, node)| (path, node.clone(), 0..length(node))).collect();
        }
        let (start, end) = self.selection.ordered();
        let piece = |(path, node): (Path, &Arc<Node>)| {
            let from = if path == start.path { start.offset } else { 0 };
            let to = if path == end.path { end.offset } else { length(node) };
            (path, node.clone(), from..to)
        };
        tree::leaves(&self.blocks, &start.path, &end.path).map(piece).collect()
    }

    pub(crate) fn picked_table(&self) -> Option<Arc<Node>> {
        let picked = self.picked_cells()?;
        let table = node_at(&self.blocks, &picked.table)?;
        let row = |row: usize| {
            let line = &table.children()[row];
            line.like(picked.spots.iter().filter(|spot| spot.row == row).map(|spot| line.children()[spot.index].clone()).collect())
        };
        Some(table.like(picked.rows.clone().map(row).collect()))
    }

    pub(crate) fn picked_text(&self) -> Option<String> {
        let table = self.picked_table()?;
        let cell = |cell: &Arc<Node>| crate::clip::text_of(cell.children(), " ");
        let row = |row: &Arc<Node>| row.children().iter().map(cell).collect::<Vec<_>>().join("\t");
        Some(table.children().iter().map(row).collect::<Vec<_>>().join("\n"))
    }

    pub(crate) fn empty_cells(&mut self, picked: &Picked) {
        let cells = picked.paths();
        self.rework_at(&picked.table, |blocks, table| {
            for cell in &cells {
                let local = joined(table, &cell[table.len()..]);
                if let Some(node) = tree::node_mut(blocks, &local) {
                    node.body = Body::Blocks(vec![Node::paragraph()]);
                }
            }
        });
        if let Some(first) = cells.first() {
            self.place(joined(first, &[0]), 0);
        }
    }

    pub(crate) fn fill_cells(&mut self, source: &Node) -> bool {
        let Some(inside) = self.inside_table() else { return false };
        let from = Grid::of(source);
        let (top, left) = (inside.rows.start, inside.columns.start);
        for row in inside.grid.rows..top + from.rows {
            self.change_table(|table, _| crate::tables::insert_row(table, row));
        }
        for column in inside.grid.columns..left + from.columns {
            self.change_table(|table, _| crate::tables::insert_column(table, column));
        }
        let mut last = None;
        self.change_table(|table, _| {
            let grid = Grid::of(table);
            for spot in &from.spots {
                let Some(target) = grid.covering(top + spot.row, left + spot.column) else { continue };
                let content = source.children()[spot.row].children()[spot.index].body.clone();
                if let Some(cell) = crate::tables::cell_mut(table, &target) {
                    cell.body = content;
                    last = Some([target.row, target.index]);
                }
            }
        });
        if let Some(last) = last {
            self.enter_cell(&joined(&inside.table, &last));
        }
        true
    }
}
