use crate::document::{Document, StepKind};
use crate::fields::Fields;
use crate::node::{Blocks, Kind, Node};
use crate::tree::{self, joined, node_at, Path};
use serde_json::Value as Json;
use std::ops::Range;
use std::sync::Arc;

pub const NARROWEST_COLUMN: f64 = 24.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Spot {
    pub row: usize,
    pub index: usize,
    pub column: usize,
    pub rows: usize,
    pub columns: usize,
}

#[derive(Debug, Default)]
pub struct Grid {
    pub spots: Vec<Spot>,
    pub columns: usize,
    pub rows: usize,
}

fn span(cell: &Node, key: &str) -> usize {
    cell.number(key).map_or(1, |span| span.clamp(1.0, 1000.0) as usize)
}

impl Grid {
    pub fn of(table: &Node) -> Self {
        let mut grid = Self { rows: table.children().len(), ..Self::default() };
        let mut taken: Vec<usize> = Vec::new();
        for (row, line) in table.children().iter().enumerate() {
            let mut column = 0;
            for (index, cell) in line.children().iter().enumerate() {
                while taken.get(column).is_some_and(|until| *until > row) {
                    column += 1;
                }
                let (columns, rows) = (span(cell, "colspan"), span(cell, "rowspan").min(grid.rows - row));
                taken.resize(taken.len().max(column + columns), 0);
                taken[column..column + columns].fill(row + rows);
                grid.spots.push(Spot { row, index, column, rows, columns });
                column += columns;
            }
        }
        grid.columns = taken.len();
        grid
    }

    pub fn at(&self, row: usize, index: usize) -> Option<Spot> {
        self.spots.iter().find(|spot| spot.row == row && spot.index == index).copied()
    }

    pub fn covering(&self, row: usize, column: usize) -> Option<Spot> {
        self.spots.iter().find(|spot| (spot.row..spot.row + spot.rows).contains(&row) && (spot.column..spot.column + spot.columns).contains(&column)).copied()
    }

    pub(crate) fn slot(&self, row: usize, column: usize) -> usize {
        self.spots.iter().filter(|spot| spot.row == row && spot.column < column).count()
    }
}

pub(crate) fn new_cell(kind: Kind, columns: usize, widths: Json) -> Arc<Node> {
    Node::group(kind, vec![Node::paragraph()]).with(Fields::from([("colspan", Json::from(columns)), ("rowspan", Json::from(1)), ("colwidth", widths)]))
}

pub fn widths(cell: &Node) -> Vec<f64> {
    let listed = cell.attrs.as_ref().and_then(|attrs| attrs.json("colwidth"));
    listed.and_then(|widths| Some(widths.as_array()?.iter().map(|width| width.as_f64().unwrap_or(0.0)).collect())).unwrap_or_default()
}

pub(crate) fn cell_mut<'a>(table: &'a mut Node, spot: &Spot) -> Option<&'a mut Node> {
    let row = Arc::make_mut(table.children_mut()?.get_mut(spot.row)?);
    row.children_mut()?.get_mut(spot.index).map(Arc::make_mut)
}

fn whole(width: f64) -> Json {
    if width.fract() == 0.0 { Json::from(width as i64) } else { Json::from(width) }
}

pub(crate) fn set_widths(cell: &mut Node, widths: Vec<f64>) {
    let known = widths.iter().any(|width| *width > 0.0);
    cell.set("colwidth", &if known { widths.into_iter().map(whole).collect() } else { Json::Null });
}

pub(crate) fn insert_row(table: &mut Node, at: usize) {
    let grid = Grid::of(table);
    let model = if at == 0 { 0 } else { at - 1 };
    let whole_header = table.children()[model].children().iter().all(|cell| cell.kind == Kind::HeaderCell);
    let mut cells = Blocks::new();
    let mut column = 0;
    while column < grid.columns {
        let Some(spot) = grid.covering(model, column) else { break };
        column = spot.column + spot.columns;
        let crosses = at > spot.row && at < spot.row + spot.rows;
        let Some(cell) = cell_mut(table, &spot) else { break };
        if crosses {
            cell.set("rowspan", &Json::from(spot.rows + 1));
            continue;
        }
        let kind = if whole_header { Kind::Cell } else { cell.kind };
        let widths = cell.attrs.as_ref().and_then(|attrs| attrs.json("colwidth")).unwrap_or(Json::Null);
        cells.push(new_cell(kind, spot.columns, widths));
    }
    if let Some(rows) = table.children_mut() {
        rows.insert(at, Node::group(Kind::Row, cells));
    }
}

fn delete_row(table: &mut Node, at: usize) {
    let grid = Grid::of(table);
    let mut moved: Vec<(usize, Arc<Node>)> = Vec::new();
    for spot in grid.spots.iter().filter(|spot| spot.rows > 1 && (spot.row..spot.row + spot.rows).contains(&at)) {
        let Some(cell) = cell_mut(table, spot) else { continue };
        cell.set("rowspan", &Json::from(spot.rows - 1));
        if spot.row == at {
            moved.push((spot.column, Arc::new(cell.clone())));
        }
    }
    let Some(rows) = table.children_mut() else { return };
    for (column, cell) in moved.into_iter().rev() {
        if let Some(cells) = rows.get_mut(at + 1).and_then(|row| Arc::make_mut(row).children_mut()) {
            cells.insert(grid.slot(at + 1, column), cell);
        }
    }
    rows.remove(at);
}

pub(crate) fn insert_column(table: &mut Node, at: usize) {
    let grid = Grid::of(table);
    let mut row = grid.rows;
    while row > 0 {
        row -= 1;
        let Some(spot) = grid.covering(row, at.saturating_sub(1)) else { continue };
        let crosses = at > spot.column && at < spot.column + spot.columns;
        let Some(cell) = cell_mut(table, &spot) else { continue };
        if crosses {
            if spot.row == row {
                let mut widths = widths(cell);
                widths.resize(spot.columns, 0.0);
                widths.insert(at - spot.column, 0.0);
                cell.set("colspan", &Json::from(spot.columns + 1));
                set_widths(cell, widths);
            }
            continue;
        }
        let kind = cell.kind;
        if let Some(cells) = table.children_mut().and_then(|rows| Arc::make_mut(&mut rows[row]).children_mut()) {
            cells.insert(grid.slot(row, at), new_cell(kind, 1, Json::Null));
        }
    }
}

fn delete_column(table: &mut Node, at: usize) {
    let grid = Grid::of(table);
    for spot in grid.spots.iter().rev().filter(|spot| (spot.column..spot.column + spot.columns).contains(&at)) {
        if spot.columns == 1 {
            if let Some(cells) = table.children_mut().and_then(|rows| Arc::make_mut(&mut rows[spot.row]).children_mut()) {
                cells.remove(spot.index);
            }
            continue;
        }
        let Some(cell) = cell_mut(table, spot) else { continue };
        let mut widths = widths(cell);
        widths.resize(spot.columns, 0.0);
        widths.remove(at - spot.column);
        cell.set("colspan", &Json::from(spot.columns - 1));
        set_widths(cell, widths);
    }
}

pub(crate) struct Inside {
    pub table: Path,
    pub spot: Spot,
    pub grid: Grid,
    pub rows: Range<usize>,
    pub columns: Range<usize>,
    pub spots: Vec<Spot>,
}

impl Inside {
    fn doomed_rows(&self) -> Range<usize> {
        if self.spots.len() == 1 { self.spot.row..self.spot.row + 1 } else { self.rows.clone() }
    }

    fn doomed_columns(&self) -> Range<usize> {
        if self.spots.len() == 1 { self.spot.column..self.spot.column + 1 } else { self.columns.clone() }
    }
}

impl Document {
    pub(crate) fn inside_table(&self) -> Option<Inside> {
        let picked = self.picked_cells();
        let cell = match &picked {
            Some(picked) => self.selection.head.path[..picked.table.len() + 2].to_vec(),
            None => tree::enclosing(&self.blocks, &self.selection.head.path, Kind::is_cell)?,
        };
        let table = cell[..cell.len() - 2].to_vec();
        let grid = Grid::of(node_at(&self.blocks, &table)?);
        let spot = grid.at(cell[cell.len() - 2], cell[cell.len() - 1])?;
        let (rows, columns, spots) = match picked {
            Some(picked) => (picked.rows, picked.columns, picked.spots),
            None => (spot.row..spot.row + spot.rows, spot.column..spot.column + spot.columns, vec![spot]),
        };
        Some(Inside { table, spot, grid, rows, columns, spots })
    }

    pub(crate) fn change_table(&mut self, change: impl FnOnce(&mut Node, &Inside)) {
        let Some(inside) = self.inside_table() else { return };
        self.transact(StepKind::Other, |document| {
            let first = inside.table[0];
            let local = tree::rebased(&inside.table, first);
            document.restructure(first..first + 1, |blocks| {
                if let Some(table) = tree::node_mut(blocks, &local) {
                    change(table, &inside);
                }
            });
            document.select(document.selection.clone());
        });
    }

    pub fn insert_table(&mut self, rows: usize, columns: usize) {
        let line = |row: usize| {
            let kind = if row == 0 { Kind::HeaderCell } else { Kind::Cell };
            Node::group(Kind::Row, (0..columns.max(1)).map(|_| new_cell(kind, 1, Json::Null)).collect())
        };
        let table = Node::group(Kind::Table, (0..rows.max(1)).map(line).collect());
        self.transact(StepKind::Other, |document| document.insert_block(table));
    }

    pub fn add_row(&mut self, below: bool) {
        self.change_table(|table, inside| insert_row(table, if below { inside.rows.end } else { inside.rows.start }));
    }

    pub fn add_column(&mut self, after: bool) {
        self.change_table(|table, inside| insert_column(table, if after { inside.columns.end } else { inside.columns.start }));
    }

    pub fn delete_row(&mut self) {
        if self.inside_table().is_some_and(|inside| inside.doomed_rows().len() == inside.grid.rows) {
            return self.delete_table();
        }
        self.change_table(|table, inside| inside.doomed_rows().rev().for_each(|row| delete_row(table, row)));
    }

    pub fn delete_column(&mut self) {
        if self.inside_table().is_some_and(|inside| inside.doomed_columns().len() == inside.grid.columns) {
            return self.delete_table();
        }
        self.change_table(|table, inside| inside.doomed_columns().rev().for_each(|column| delete_column(table, column)));
    }

    pub fn delete_table(&mut self) {
        let Some(inside) = self.inside_table() else { return };
        self.transact(StepKind::Other, |document| {
            document.rework_at(&inside.table, tree::remove);
            document.place(inside.table, 0);
        });
    }

    pub fn set_column_widths(&mut self, sizes: &[f64]) {
        self.change_table(|table, inside| {
            for spot in &inside.grid.spots {
                let sizes = sizes.iter().skip(spot.column).take(spot.columns).map(|size| size.round().max(NARROWEST_COLUMN)).collect();
                if let Some(cell) = cell_mut(table, spot) {
                    set_widths(cell, sizes);
                }
            }
        });
    }

    pub fn set_cell_color(&mut self, color: Option<&str>) {
        self.change_table(|table, inside| {
            for spot in &inside.spots {
                if let Some(cell) = cell_mut(table, spot) {
                    cell.set("backgroundColor", &color.map_or(Json::Null, Json::from));
                }
            }
        });
    }

    pub(crate) fn next_cell(&mut self) -> bool {
        let Some(inside) = self.inside_table() else { return false };
        if let Some(cell) = self.neighbour(&inside, true) {
            self.enter_cell(&cell);
            return true;
        }
        self.change_table(|table, inside| insert_row(table, inside.grid.rows));
        self.enter_cell(&joined(&inside.table, &[inside.grid.rows, 0]));
        true
    }

    pub(crate) fn previous_cell(&mut self) -> bool {
        let Some(inside) = self.inside_table() else { return false };
        if let Some(cell) = self.neighbour(&inside, false) {
            self.enter_cell(&cell);
        }
        true
    }

    fn neighbour(&self, inside: &Inside, forward: bool) -> Option<Path> {
        let at = inside.grid.spots.iter().position(|spot| *spot == inside.spot)?;
        let next = if forward { at.checked_add(1) } else { at.checked_sub(1) };
        let spot = inside.grid.spots.get(next?)?;
        Some(joined(&inside.table, &[spot.row, spot.index]))
    }

    pub(crate) fn enter_cell(&mut self, cell: &[usize]) {
        let end = self.end_of(cell);
        self.place(end.path, end.offset);
    }
}
