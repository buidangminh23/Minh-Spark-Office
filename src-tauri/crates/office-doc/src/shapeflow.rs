use crate::boxes::stacked;
use crate::floats::Side;
use crate::flow::{Flow, Room};
use crate::look::color;
use crate::node::{Kind, Node};
use crate::support::{Found, Missing};
use crate::turned::Turned;
use crate::units::{CellBox, Drawn, Layer, RowUnit, UnitBody};
use crate::wordshape::{Area, Scene, Shape, ShapeWrap};
use office_paint::{Color, Rect};

const MARGIN: f32 = 4.0;
const SQUARE_GAP: f32 = 12.0;
const BAND_GAP: f32 = 8.0;

fn whole(shape: &Shape) -> Area {
    Area { place: [0.0, 0.0, shape.size.0, shape.size.1], ..Area::default() }
}

fn is_shown(node: &Node) -> bool {
    let Some(shape) = Shape::of(node).filter(|shape| !shape.in_row) else { return false };
    let Some(scene) = Scene::of(&shape) else { return false };
    if shape.is_single() {
        return node.kind == Kind::TextBox && scene.areas.first().is_none_or(|area| area.clockwise().is_some());
    }
    node.kind == Kind::ShapeGroup && node.children().iter().all(|child| Area::of(child).is_some_and(|area| area.clockwise().is_some()))
}

pub fn check(node: &Node, found: &mut Found) {
    let is_member = || node.kind == Kind::TextBox && Area::of(node).is_some();
    if (node.kind == Kind::ShapeGroup || node.word("wordShape").is_some()) && !is_member() && !is_shown(node) {
        found.insert(Missing::Shape);
    }
}

fn shifted(units: &mut CellBox, by: f32) {
    units.units.iter_mut().for_each(|unit| unit.0 += by);
}

impl Flow<'_> {
    fn area_cell(&mut self, node: &Node, area: &Area) -> (CellBox, f32) {
        let (across, down, [top, right, bottom, left]) = area.lying();
        let mut inner = Flow::new(self.tools.again(), self.path.clone());
        let mut room = Room { x: left, ..Room::page((across - left - right).max(1.0)) };
        room.around.color = Some(color(&area.color).unwrap_or(Color::BLACK));
        inner.children(node, &room);
        let (units, end) = stacked(inner.finish(), top);
        let spare = down - bottom - end;
        let share = match area.anchor.as_str() {
            "ctr" => 0.5,
            "b" => 1.0,
            _ => 0.0,
        };
        let mut cell = CellBox::plain(0.0, across, down, units);
        if !(area.grows && spare < 0.0) {
            shifted(&mut cell, spare * share);
        }
        (cell, end + bottom)
    }

    fn placed_cell(&mut self, node: &Node, area: &Area) -> CellBox {
        let [x, y, width, height] = area.place;
        let (mut cell, _) = self.area_cell(node, area);
        let (long, wide, _) = area.lying();
        let (middle, center) = (x + width / 2.0, y + height / 2.0);
        let Some(clockwise) = area.clockwise().flatten() else {
            shifted(&mut cell, center - wide / 2.0);
            return CellBox { x: middle - long / 2.0, ..cell };
        };
        let (x, y) = (middle - wide / 2.0, center - long / 2.0);
        CellBox { x, width: wide, height: long, turn: Some(Turned { clockwise, offset: if clockwise { y } else { -y } }), ..cell }
    }

    fn single(&mut self, node: &Node, shape: &mut Shape) -> (Scene, Vec<CellBox>) {
        let mut scene = Scene::of(shape).unwrap_or_default();
        let mut area = scene.areas.first().cloned().unwrap_or_else(|| whole(shape));
        if area.grows && area.clockwise() == Some(None) {
            let needed = self.area_cell(node, &area).1;
            if needed > area.place[3] {
                shape.size.1 = shape.size.1.max(needed);
                scene = Scene::of(shape).unwrap_or_default();
                area = scene.areas.first().cloned().unwrap_or(area);
            }
        }
        let cell = self.placed_cell(node, &area);
        (scene, vec![cell])
    }

    pub fn word_shape(&mut self, node: &Node, room: &Room) -> bool {
        let Some(mut shape) = Shape::of(node) else { return false };
        let (scene, cells) = if shape.is_single() {
            self.single(node, &mut shape)
        } else {
            let mut cells = Vec::new();
            for (index, child) in node.children().iter().enumerate() {
                self.path.push(index);
                cells.extend(Area::of(child).map(|area| self.placed_cell(child, &area)));
                self.path.pop();
            }
            (Scene::of(&shape).unwrap_or_default(), cells)
        };
        let art = scene.art.into_iter().map(|sketch| Drawn { picture: sketch.picture, area: sketch.area }).collect();
        self.put_shape(&shape, room, RowUnit { cells, table: self.units.len(), art, ..RowUnit::default() });
        true
    }

    fn put_shape(&mut self, shape: &Shape, room: &Room, mut row: RowUnit) {
        let ((width, height), (x, y)) = (shape.size, shape.shift);
        let is_right = shape.align == "right";
        match shape.wrap {
            ShapeWrap::Square => {
                let around = if is_right { [y, -x, SQUARE_GAP, SQUARE_GAP] } else { [y, SQUARE_GAP, SQUARE_GAP, x] };
                self.put_float(Side { right: is_right, width, height, around }, (room.x, room.width), row);
            }
            ShapeWrap::Front | ShapeWrap::Behind => {
                row.layer = Some(if shape.wrap == ShapeWrap::Front { Layer::Front } else { Layer::Behind });
                row.shift(x, y);
                let (loose, fixed) = (self.loose, self.fixed);
                let gap = loose + fixed;
                self.emit(room.x, width, 0.0, UnitBody::Row(row));
                (self.loose, self.fixed) = (loose, fixed - gap);
            }
            ShapeWrap::Block | ShapeWrap::Band => {
                let is_band = shape.wrap == ShapeWrap::Band;
                let (above, below) = if is_band { (BAND_GAP + y, BAND_GAP) } else { (MARGIN, MARGIN) };
                let share = match shape.align.as_str() {
                    "center" if !is_band => 0.5,
                    "right" if !is_band => 1.0,
                    _ => 0.0,
                };
                self.margin(above);
                self.clear();
                self.emit(room.x + if is_band { x } else { (room.width - width).max(0.0) * share }, width, height, UnitBody::Row(row));
                self.margin(below);
            }
        }
    }
}

impl RowUnit {
    fn shift(&mut self, x: f32, y: f32) {
        for drawn in &mut self.art {
            drawn.area = Rect::new(drawn.area.x + x, drawn.area.y + y, drawn.area.width, drawn.area.height);
        }
        for cell in &mut self.cells {
            cell.x += x;
            match &mut cell.turn {
                Some(turn) => turn.offset += if turn.clockwise { y } else { -y },
                None => shifted(cell, y),
            }
        }
    }

    pub fn over(&self) -> f32 {
        if self.layer.is_none() { 0.0 } else { self.art.iter().map(|drawn| drawn.area.bottom()).fold(0.0, f32::max) }
    }
}

pub fn place(node: &Node) -> Option<(i64, i64)> {
    let shape = Shape::of(node).filter(|shape| shape.wrap != ShapeWrap::Block)?;
    Some((shape.shift.0.round() as i64, shape.shift.1.round() as i64))
}

pub fn move_to(node: &mut Node, to: (i64, i64)) {
    if let Some(text) = Shape::moved(node, to) {
        node.set("wordShape", &text.into());
    }
}
