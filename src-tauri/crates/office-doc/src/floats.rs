use crate::flow::Flow;
use crate::units::{RowUnit, UnitBody};
use office_paint::Shape;

const LEAST_ROOM: f32 = 40.0;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Float {
    pub right: bool,
    pub edge: f32,
    pub until: f32,
}

#[derive(Clone, Copy, Debug)]
pub struct Side {
    pub right: bool,
    pub width: f32,
    pub height: f32,
    pub around: [f32; 4],
}

pub fn shapes(floats: &[Float], (x, width): (f32, f32), top: f32) -> Vec<Shape> {
    let mut ends: Vec<f32> = floats.iter().map(|float| float.until).filter(|until| *until > top).collect();
    ends.sort_by(f32::total_cmp);
    ends.dedup();
    let band = |until: f32| {
        let active = || floats.iter().filter(move |float| float.until >= until);
        let left = active().filter(|float| !float.right).map(|float| float.edge - x).fold(0.0, f32::max);
        let right = active().filter(|float| float.right).map(|float| x + width - float.edge).fold(0.0, f32::max);
        Shape { until: until - top, x: left, width: (width - left - right).max(1.0) }
    };
    ends.into_iter().map(band).filter(|shape| shape.width < width).collect()
}

pub fn overlaid(shapes: &[Shape], cap: Shape, width: f32) -> Vec<Shape> {
    let under = |y: f32| shapes.iter().find(|shape| y < shape.until).map_or((0.0, width), |shape| (shape.x, shape.width));
    let mut ends: Vec<f32> = shapes.iter().map(|shape| shape.until).chain([cap.until]).collect();
    ends.sort_by(f32::total_cmp);
    ends.dedup();
    let mut from = 0.0;
    ends.into_iter().map(|until| {
        let (x, room) = under(from);
        let taken = if from < cap.until { cap.x } else { 0.0 };
        from = until;
        Shape { until, x: x + taken, width: (room - taken).max(1.0) }
    }).collect()
}

impl Flow<'_> {
    pub fn clear(&mut self) {
        let low = self.floats.iter().map(|float| float.until).fold(0.0, f32::max);
        self.fixed += (low - self.top()).max(0.0);
        self.floats.clear();
    }

    pub fn shapes_at(&mut self, x: f32, width: f32) -> Vec<Shape> {
        let found = shapes(&self.floats, (x, width), self.top());
        if found.iter().all(|shape| shape.width >= LEAST_ROOM.min(width)) {
            return found;
        }
        self.clear();
        Vec::new()
    }

    pub fn settle(&mut self, side: Side, (x, room): (f32, f32), mut top: f32) -> (f32, f32) {
        let [above, right, below, left] = side.around;
        let (from, mut open) = (top, (x, room));
        for shape in shapes(&self.floats, open, from) {
            if side.width + left + right <= shape.width {
                open = (x + shape.x, shape.width);
                break;
            }
            top = from + shape.until;
        }
        top += above;
        let start = if side.right { open.0 + open.1 - right - side.width } else { open.0 + left };
        let edge = if side.right { start - left } else { start + side.width + right };
        self.floats.push(Float { right: side.right, edge, until: top + side.height + below });
        (start, top)
    }

    pub fn put_float(&mut self, side: Side, room: (f32, f32), row: RowUnit) {
        let (loose, fixed, from) = (self.loose, self.fixed, self.top());
        let (x, top) = self.settle(side, room, from);
        self.fixed += top - from;
        let gap = self.loose + self.fixed;
        self.emit(x, side.width, 0.0, UnitBody::Row(row)).reach = side.height;
        (self.loose, self.fixed) = (loose, fixed - gap);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lines_narrow_beside_a_float_and_widen_below_it() {
        let floats = [Float { right: false, edge: 100.0, until: 50.0 }, Float { right: true, edge: 380.0, until: 30.0 }];
        let bands = shapes(&floats, (20.0, 400.0), 10.0);
        assert_eq!(bands, [Shape { until: 20.0, x: 80.0, width: 280.0 }, Shape { until: 40.0, x: 80.0, width: 320.0 }]);
        assert!(shapes(&floats, (20.0, 400.0), 60.0).is_empty());
        let capped = overlaid(&bands, Shape { until: 30.0, x: 10.0, width: 0.0 }, 400.0);
        assert_eq!(capped.iter().map(|shape| (shape.until, shape.x, shape.width)).collect::<Vec<_>>(), [(20.0, 90.0, 270.0), (30.0, 90.0, 310.0), (40.0, 80.0, 320.0)]);
    }
}
