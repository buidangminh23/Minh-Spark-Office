use crate::fields::Fields;
use office_paint::tiny_skia::Transform;
use office_paint::Rect;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Direction {
    Right,
    Left,
    Stacked,
}

impl Direction {
    pub fn of(fields: &Fields) -> Option<Self> {
        match fields.text("textDirection").as_deref() {
            Some("rotate-90") => Some(Self::Right),
            Some("rotate-270") => Some(Self::Left),
            Some("stacked") => Some(Self::Stacked),
            _ => None,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Right => "rotate-90",
            Self::Left => "rotate-270",
            Self::Stacked => "stacked",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Turn {
    pub area: Rect,
    pub direction: Direction,
}

impl Turn {
    fn point(&self, x: f32, y: f32) -> (f32, f32) {
        if self.direction == Direction::Left { (self.area.x + y, self.area.bottom() - x) } else { (self.area.right() - y, self.area.y + x) }
    }

    pub fn inside(&self, x: f32, y: f32) -> (f32, f32) {
        if self.direction == Direction::Left { (self.area.bottom() - y, x - self.area.x) } else { (y - self.area.y, self.area.right() - x) }
    }

    pub fn placed(&self, spot: Rect) -> Rect {
        let (one, two) = (self.point(spot.x, spot.y), self.point(spot.right(), spot.bottom()));
        Rect::new(one.0.min(two.0), one.1.min(two.1), (one.0 - two.0).abs(), (one.1 - two.1).abs())
    }

    pub fn transform(&self, at: (f32, f32)) -> Transform {
        if self.direction == Direction::Left {
            Transform::from_row(0.0, -1.0, 1.0, 0.0, at.0 + self.area.x - at.1, at.1 + self.area.bottom() + at.0)
        } else {
            Transform::from_row(0.0, 1.0, -1.0, 0.0, at.0 + self.area.right() + at.1, at.1 + self.area.y - at.0)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_turned_point_comes_back() {
        for direction in [Direction::Left, Direction::Right] {
            let turn = Turn { area: Rect::new(10.0, 20.0, 60.0, 90.0), direction };
            let (x, y) = turn.point(7.0, 9.0);
            assert_eq!(turn.inside(x, y), (7.0, 9.0));
            let mut points = [office_paint::tiny_skia::Point::from_xy(107.0, 209.0)];
            turn.transform((100.0, 200.0)).map_points(&mut points);
            assert!((points[0].x - 100.0 - x).abs() < 0.01 && (points[0].y - 200.0 - y).abs() < 0.01);
        }
    }
}
