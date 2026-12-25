use crate::look::Surroundings;
use crate::markers::ListPlace;
use crate::node::{Kind, Node};
use crate::sheet::Sheet;
use crate::tableflow::{cell_look, columns, CellLook, CELL_PAD};
use crate::tables::{Grid, Spot};
use crate::format::TextAlign;
use std::sync::Arc;

#[derive(Clone)]
pub(super) struct Frame {
    pub around: Surroundings,
    pub lists: Vec<ListPlace>,
    pub room: f32,
    pub quotes: usize,
    pub in_table: bool,
}

impl Frame {
    pub fn page(sheet: &Sheet) -> Self {
        let around = Surroundings { quoted: false, compact: false, bold: false, color: None, align: None };
        Self { around, lists: Vec::new(), room: sheet.column_width(), quotes: 0, in_table: false }
    }

    pub fn quoted(&self) -> Self {
        let mut inner = Self { quotes: self.quotes + 1, ..self.clone() };
        inner.around.quoted = true;
        inner
    }

    pub fn listed(&self, lists: Vec<ListPlace>) -> Self {
        Self { lists, ..self.clone() }
    }
}

pub(super) struct CellPlan {
    pub node: Arc<Node>,
    pub spot: Spot,
    pub look: CellLook,
    pub pad: (f32, f32),
    pub low: &'static str,
    pub frame: Frame,
}

pub(super) struct TablePlan {
    pub grid: Grid,
    pub widths: Vec<f32>,
    pub cells: Vec<CellPlan>,
}

impl TablePlan {
    pub fn of(table: &Node, frame: &Frame) -> Self {
        let grid = Grid::of(table);
        let mut widths = columns(table, &grid, frame.room);
        let fit = (frame.room / widths.iter().sum::<f32>()).min(1.0);
        widths.iter_mut().for_each(|width| *width *= fit);
        let pad = table.number("cellPadding").map_or(CELL_PAD, |pad| (pad.max(0.0) as f32, pad.max(0.0) as f32));
        let cells = grid.spots.iter().map(|spot| {
            let node = table.children()[spot.row].children()[spot.index].clone();
            let look = cell_look(table, &node, spot, grid.rows);
            let align = node.word("align").and_then(|name| TextAlign::parse(&name));
            let around = Surroundings { quoted: false, compact: true, bold: node.kind == Kind::HeaderCell, color: look.ink, align };
            let room = (widths[spot.column..spot.column + spot.columns].iter().sum::<f32>() - 2.0 * pad.0).max(1.0);
            let low = match node.word("vAlign").as_deref() {
                Some("middle") => "middle",
                Some("bottom") => "bottom",
                _ => "top",
            };
            CellPlan { node, spot: *spot, look, pad, low, frame: Frame { around, lists: Vec::new(), room, quotes: 0, in_table: true } }
        });
        Self { cells: cells.collect(), widths, grid }
    }

    pub fn covering(&self, row: usize, column: usize) -> Option<&CellPlan> {
        let spot = self.grid.covering(row, column)?;
        self.cells.iter().find(|cell| cell.spot == spot)
    }

    pub fn heads(&self, table: &Node) -> usize {
        table.children().iter().take_while(|row| row.flag("repeatHeader")).count()
    }
}
