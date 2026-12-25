use crate::boxes::stacked;
use crate::flow::{Flow, Room};
use crate::format::TextAlign;
use crate::look::color;
use crate::node::{Kind, Node};
use crate::tables::{widths, Grid, Spot};
use crate::tree::Path;
use crate::turned::{widest, Turned, ENDLESS};
use crate::units::{CellBox, RowUnit, Unit, UnitBody};
use crate::view::Slot;
use office_paint::Color;
use std::collections::HashMap;
use std::sync::Arc;

const OUTSIDE: f32 = 12.0;
const INSIDE: f32 = 16.0;
const FLUSH: &str = "flush";
pub(crate) const CELL_PAD: (f32, f32) = (8.0, 4.0);
const LEAST_COLUMN: f32 = 25.0;
const LEAST_ROW: f32 = 12.0;
const LINE: f32 = 1.0;
const NAVY: Color = Color::rgb(0x1f, 0x38, 0x64);
const HEADER_FILL: Color = Color::rgb(0xf4, 0xf6, 0xfa);
const STRONG: Color = Color::rgb(0x33, 0x41, 0x55);

pub(crate) type Borders = [Option<(i32, Color)>; 4];

pub(crate) struct CellLook {
    pub fill: Option<Color>,
    pub ink: Option<Color>,
    pub borders: Borders,
}

#[derive(Default)]
pub struct KeptCells {
    table: Option<Arc<Node>>,
    cells: HashMap<usize, CellBox>,
}

impl From<Slot> for KeptCells {
    fn from(slot: Slot) -> Self {
        let mut cells = HashMap::new();
        for unit in slot.laid.into_iter().flat_map(|laid| laid.units) {
            let UnitBody::Row(row) = unit.body else { continue };
            cells.extend(row.cells.into_iter().filter_map(|cell| Some((Arc::as_ptr(cell.node.as_ref()?) as usize, cell))));
        }
        Self { table: Some(slot.node).filter(|node| node.kind == Kind::Table), cells }
    }
}

impl KeptCells {
    fn take(&mut self, table: &Node, cell: &Arc<Node>, width: f32, path: &[usize]) -> Option<(Vec<(f32, Unit)>, f32)> {
        let same_look = match (&self.table.as_ref()?.attrs, &table.attrs) {
            (Some(old), Some(new)) => Arc::ptr_eq(old, new),
            (None, None) => true,
            _ => false,
        };
        let known = self.cells.remove(&(Arc::as_ptr(cell) as usize)).filter(|known| same_look && known.width == width)?;
        let shift = known.shift;
        let units = known.units.into_iter().map(|(y, mut unit)| {
            move_paths(&mut unit, path);
            (y - shift, unit)
        });
        Some((units.collect(), known.natural))
    }
}

fn move_paths(unit: &mut Unit, base: &[usize]) {
    unit.path[..base.len()].copy_from_slice(base);
    if let Some(marker) = &mut unit.marker {
        marker.item[..base.len()].copy_from_slice(base);
    }
    if let UnitBody::Row(row) = &mut unit.body {
        row.cells.iter_mut().flat_map(|cell| &mut cell.units).for_each(|(_, unit)| move_paths(unit, base));
    }
}

struct Filled {
    units: Vec<(f32, Unit)>,
    height: f32,
    look: CellLook,
    low: f32,
    node: Arc<Node>,
}

fn sides(top: Option<(i32, Color)>, right: Option<(i32, Color)>, bottom: Option<(i32, Color)>, left: Option<(i32, Color)>) -> Borders {
    [top, right, bottom, left]
}

fn themed(style: &str, header: bool, row: usize) -> CellLook {
    let grid = [Some((1, Color::rgb(0xd4, 0xda, 0xe5))); 4];
    let under = |width, color| sides(None, None, Some((width, color)), None);
    let look = |fill, ink, borders| CellLook { fill, ink, borders };
    let filled = |color| look(Some(color), Some(Color::WHITE), grid);
    match (style, header) {
        ("plain", _) => look(None, None, [None; 4]),
        ("lines", true) => look(Some(Color::rgb(0xf8, 0xfa, 0xfc)), None, under(1, Color::rgb(0xc8, 0xce, 0xd8))),
        ("lines", false) => look(None, None, under(1, Color::rgb(0xc8, 0xce, 0xd8))),
        ("striped", true) => look(Some(Color::rgb(0xe8, 0xed, 0xf5)), None, grid),
        ("striped", false) => look((row % 2 == 1).then_some(Color::rgb(0xf5, 0xf7, 0xfb)), None, grid),
        ("blue", true) => filled(Color::rgb(0x2b, 0x57, 0x9a)),
        ("dark", true) => filled(Color::rgb(0x1f, 0x24, 0x30)),
        ("green", true) => filled(Color::rgb(0x10, 0x7c, 0x41)),
        ("report", true) => look(None, Some(NAVY), under(2, NAVY)),
        ("report", false) => look(None, None, under(1, Color::rgb(0xe2, 0xe8, 0xf0))),
        (_, true) => look(Some(HEADER_FILL), None, grid),
        _ => look(None, None, grid),
    }
}

pub(crate) fn cell_look(table: &Node, cell: &Node, spot: &Spot, rows: usize) -> CellLook {
    let style = table.word("tableStyle").unwrap_or_default();
    let mut look = themed(&style, cell.kind == Kind::HeaderCell, spot.row);
    if style == "report" {
        if spot.row == 0 {
            look.borders[0] = Some((2, NAVY));
        }
        if spot.row + spot.rows == rows {
            look.borders[2] = Some((2, NAVY));
        }
    }
    if let Some(fill) = cell.word("backgroundColor").and_then(|text| color(&text)) {
        look.fill = Some(fill);
    }
    let line = Some((1, STRONG));
    match cell.word("cellBorders").as_deref() {
        Some("none") => look.borders = [None; 4],
        Some("all") => look.borders = [line; 4],
        Some("bottom") => look.borders = sides(None, None, line, None),
        Some("top") => look.borders = sides(line, None, None, None),
        Some("sides") => look.borders = sides(None, line, None, line),
        _ => {}
    }
    look
}

pub(crate) fn columns(table: &Node, grid: &Grid, room: f32) -> Vec<f32> {
    let mut sizes = vec![0.0_f32; grid.columns];
    for spot in &grid.spots {
        for (offset, width) in widths(&table.children()[spot.row].children()[spot.index]).into_iter().take(spot.columns).enumerate() {
            let size = &mut sizes[spot.column + offset];
            if *size == 0.0 {
                *size = width.max(0.0) as f32;
            }
        }
    }
    let percent = table.number("tableWidth").filter(|percent| *percent > 0.0);
    let known: f32 = sizes.iter().sum();
    let free = sizes.iter().filter(|size| **size == 0.0).count();
    let wanted = percent.map_or(room, |percent| room * percent as f32 / 100.0);
    if free > 0 {
        let share = ((wanted - known) / free as f32).max(LEAST_COLUMN);
        sizes.iter_mut().filter(|size| **size == 0.0).for_each(|size| *size = share);
    } else if percent.is_some() && known > 0.0 {
        sizes.iter_mut().for_each(|size| *size *= wanted / known);
    }
    sizes
}

fn row_heights(table: &Node, grid: &Grid, cells: &[Filled]) -> Vec<f32> {
    let mut heights: Vec<f32> = table.children().iter().map(|row| row.number("rowHeight").map_or(LEAST_ROW, |height| height.max(0.0) as f32)).collect();
    let mut order: Vec<usize> = (0..cells.len()).collect();
    order.sort_by_key(|index| grid.spots[*index].rows);
    for index in order {
        let spot = &grid.spots[index];
        let rows = spot.row..spot.row + spot.rows;
        let missing = cells[index].height - heights[rows.clone()].iter().sum::<f32>();
        if missing > 0.0 {
            heights[rows.end - 1] += missing;
        }
    }
    heights
}

impl Flow<'_> {
    pub fn table(&mut self, table: &Node, room: &Room) {
        let grid = Grid::of(table);
        let own_width = table.number("tableWidth").is_some_and(|percent| percent > 0.0);
        let by_content = table.word("autofit").as_deref() == Some("contents") && !own_width;
        let sizes = if by_content { self.content_columns(table, &grid, room.width) } else { columns(table, &grid, room.width) };
        let total: f32 = sizes.iter().sum();
        let spare = (room.width - total).max(0.0);
        let shift = match table.word("tableAlign").as_deref() {
            Some("center") => spare / 2.0,
            Some("right") => spare,
            _ => 0.0,
        };
        let edges: Vec<f32> = std::iter::once(0.0).chain(sizes.iter().scan(0.0, |at, size| { *at += size; Some(*at) })).collect();
        let cells: Vec<Filled> = grid.spots.iter().map(|spot| self.fill(table, &grid, spot, &edges)).collect();
        let heights = row_heights(table, &grid, &cells);
        let (outside, inside) = if table.flag(FLUSH) { (0.0, 0.0) } else { (OUTSIDE, INSIDE) };
        self.margin(outside);
        self.barrier(inside);
        self.rows(table, &grid, cells, &heights, (room.x + shift, total), &edges);
        self.barrier(inside);
        self.margin(outside);
    }

    fn rows(&mut self, table: &Node, grid: &Grid, cells: Vec<Filled>, heights: &[f32], (x, total): (f32, f32), edges: &[f32]) {
        let first = self.units.len();
        let mut lines: Vec<Vec<CellBox>> = heights.iter().map(|_| Vec::new()).collect();
        for (spot, cell) in grid.spots.iter().zip(cells) {
            let height: f32 = heights[spot.row..spot.row + spot.rows].iter().sum();
            let shift = (height - cell.height).max(0.0) * cell.low;
            let turn = Turned::of(&cell.node).map(|turn| Turned { offset: shift, ..turn });
            let shift = if turn.is_some() { 0.0 } else { shift };
            let units = cell.units.into_iter().map(|(y, unit)| (y + shift, unit)).collect();
            lines[spot.row].push(CellBox { x: edges[spot.column], width: edges[spot.column + spot.columns] - edges[spot.column], height, fill: cell.look.fill, borders: cell.look.borders, radius: 0.0, units, node: Some(cell.node), natural: cell.height, shift, turn });
        }
        for (index, boxes) in lines.into_iter().enumerate() {
            let repeats = table.children()[index].flag("repeatHeader");
            self.path.push(index);
            self.emit(x, total, heights[index], UnitBody::Row(RowUnit { cells: boxes, table: first, repeats, ..RowUnit::default() }));
            self.path.pop();
        }
    }

    fn fill(&mut self, table: &Node, grid: &Grid, spot: &Spot, edges: &[f32]) -> Filled {
        let cell = &table.children()[spot.row].children()[spot.index];
        let look = cell_look(table, cell, spot, grid.rows);
        let width = edges[spot.column + spot.columns] - edges[spot.column];
        let mut path = self.path.clone();
        path.extend([spot.row, spot.index]);
        let kept = if self.path.is_empty() { self.kept.take(table, cell, width, &path) } else { None };
        let (units, height) = kept.unwrap_or_else(|| match Turned::of(cell) {
            Some(_) => self.turned_cell(table, cell, look.ink, path),
            None => self.lay_cell(cell, (width, self.cell_pad(table), look.ink), path),
        });
        let low = match cell.word("vAlign").as_deref() {
            Some("middle") => 0.5,
            Some("bottom") => 1.0,
            _ => 0.0,
        };
        Filled { units, height, look, low, node: cell.clone() }
    }

    pub fn cell_pad(&self, table: &Node) -> (f32, f32) {
        table.number("cellPadding").map_or(CELL_PAD, |pad| (pad.max(0.0) as f32, pad.max(0.0) as f32))
    }

    fn turned_cell(&mut self, table: &Node, cell: &Node, ink: Option<Color>, path: Path) -> (Vec<(f32, Unit)>, f32) {
        let pad = self.cell_pad(table);
        let mut probe = Flow::new(self.tools.again(), path.clone());
        probe.children(cell, &Room::cell(0.0, ENDLESS, cell.kind == Kind::HeaderCell, ink, None));
        let length = widest(&probe.finish().units).ceil() + 1.0;
        let (units, _) = self.lay_cell(cell, (length + 2.0 * pad.1 + LINE, (pad.1, pad.0), ink), path);
        (units, length + 2.0 * pad.1 + LINE)
    }

    fn lay_cell(&mut self, cell: &Node, (width, pad, ink): (f32, (f32, f32), Option<Color>), path: Path) -> (Vec<(f32, Unit)>, f32) {
        let align = cell.word("align").and_then(|name| TextAlign::parse(&name));
        let room = Room::cell(pad.0 + LINE / 2.0, (width - 2.0 * pad.0 - LINE).max(1.0), cell.kind == Kind::HeaderCell, ink, align);
        let mut inner = Flow::new(self.tools.again(), path);
        inner.children(cell, &room);
        let laid = inner.finish();
        let loose = laid.trail.loose;
        let (units, bottom) = stacked(laid, pad.1 + LINE / 2.0);
        (units, bottom + loose + pad.1 + LINE / 2.0)
    }
}
