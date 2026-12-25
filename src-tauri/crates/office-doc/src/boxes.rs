use crate::columns::Sections;
use crate::floats::Side;
use crate::flow::{Flow, Room};
use crate::look::color;
use crate::node::Node;
use crate::units::{CellBox, Laid, RowUnit, Unit, UnitBody};

const MARGIN: f32 = 12.0;
const PAD: f32 = 12.0;
const EDGE: f32 = 1.0;
const RADIUS: f32 = 4.0;
const LEFT_AROUND: [f32; 4] = [4.0, 16.0, 8.0, 0.0];
const RIGHT_AROUND: [f32; 4] = [4.0, 0.0, 8.0, 16.0];
const USUAL_FILL: &str = "#ffffff";
const USUAL_STROKE: &str = "#94a3b8";
const USUAL_SHARE: f64 = 50.0;

pub fn stacked(laid: Laid, start: f32) -> (Vec<(f32, Unit)>, f32) {
    let mut y = start;
    let mut units = Vec::with_capacity(laid.units.len());
    for unit in laid.units {
        y += unit.gap;
        let height = unit.height;
        units.push((y, unit));
        y += height;
    }
    let floats = laid.floats.iter().map(|float| float.until).fold(0.0, f32::max);
    (units, y + laid.trail.fixed + floats.max(0.0))
}

impl CellBox {
    pub fn plain(x: f32, width: f32, height: f32, units: Vec<(f32, Unit)>) -> Self {
        Self { x, width, height, fill: None, borders: [None; 4], radius: 0.0, units, node: None, natural: height, shift: 0.0, turn: None }
    }
}

impl Flow<'_> {
    fn box_cell(&mut self, node: &Node, width: f32) -> CellBox {
        let inset = PAD + EDGE;
        let mut inner = Flow::new(self.tools.again(), self.path.clone());
        inner.children(node, &Room { x: inset, ..Room::page((width - 2.0 * inset).max(1.0)) });
        let (units, bottom) = stacked(inner.finish(), inset);
        let paint = |key: &str, usual: &str| color(&node.word(key).unwrap_or_else(|| usual.to_owned()));
        let edge = paint("stroke", USUAL_STROKE).map(|color| (EDGE as i32, color));
        CellBox { fill: paint("fill", USUAL_FILL), borders: [edge; 4], radius: RADIUS, ..CellBox::plain(0.0, width, bottom + inset, units) }
    }

    pub fn text_box(&mut self, node: &Node, room: &Room) {
        let align = node.word("align").unwrap_or_default();
        let share = node.number("boxWidth").filter(|share| *share > 0.0).unwrap_or(USUAL_SHARE) as f32 / 100.0;
        let placed = matches!(align.as_str(), "left" | "right" | "center");
        let width = if placed { room.width * share } else { room.width };
        let cell = self.box_cell(node, width);
        let height = cell.height;
        let row = RowUnit { cells: vec![cell], table: self.units.len(), repeats: false, ..RowUnit::default() };
        let around = match align.as_str() {
            "left" => LEFT_AROUND,
            "right" => RIGHT_AROUND,
            _ => {
                self.margin(MARGIN);
                self.clear();
                self.emit(room.x + (room.width - width) / 2.0, width, height, UnitBody::Row(row));
                return self.margin(MARGIN);
            }
        };
        self.put_float(Side { right: align == "right", width, height, around }, (room.x, room.width), row);
    }

    pub fn column_section(&mut self, node: &Node, room: &Room) {
        self.margin(MARGIN);
        self.clear();
        let mut sections = Sections::of(node, room.width);
        let tall = (self.tools.sheet.content_bottom() - self.tools.sheet.top).max(1.0);
        let probe = self.section(node, sections.width);
        let runs = sections.runs(&probe, tall);
        for run in runs {
            let cells = run.columns.iter().enumerate().map(|(index, column)| {
                let units = column.keep(self.section(node, sections.width));
                sections.cell(index, (run.height, index + 1 < run.columns.len()), units)
            }).collect();
            let table = self.units.len();
            self.emit(room.x, room.width, run.height, UnitBody::Row(RowUnit { cells, table, repeats: false, ..RowUnit::default() }));
        }
        self.margin(MARGIN);
    }

    fn section(&mut self, node: &Node, width: f32) -> Vec<(f32, Unit)> {
        let mut inner = Flow::new(self.tools.again(), self.path.clone());
        inner.children(node, &Room::page(width));
        stacked(inner.finish(), 0.0).0
    }
}
