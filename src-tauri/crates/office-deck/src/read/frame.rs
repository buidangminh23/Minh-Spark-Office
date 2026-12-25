use crate::js;
use crate::xml::Node;

const ANGLE_UNIT: f64 = 60_000.0;
const HALF_TURN: f64 = 180.0;

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Frame {
    pub x: f64,
    pub y: f64,
    pub cx: f64,
    pub cy: f64,
    pub rotation: f64,
    pub flip_h: bool,
    pub flip_v: bool,
}

pub fn whole(node: &Node, name: &str) -> f64 {
    node.attr(name).and_then(js::parse_int).unwrap_or(0.0)
}

impl Frame {
    pub fn read(node: Option<&Node>) -> Option<Self> {
        let node = node?;
        let (offset, extent) = (node.child("a:off")?, node.child("a:ext")?);
        Some(Self {
            x: whole(offset, "x"),
            y: whole(offset, "y"),
            cx: whole(extent, "cx"),
            cy: whole(extent, "cy"),
            rotation: whole(node, "rot") / ANGLE_UNIT,
            flip_h: node.is_on("flipH"),
            flip_v: node.is_on("flipV"),
        })
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Transform {
    scale: [f64; 2],
    matrix: [f64; 4],
    shift: [f64; 2],
    angle: f64,
    mirror: bool,
}

impl Default for Transform {
    fn default() -> Self {
        Self::IDENTITY
    }
}

impl Transform {
    pub const IDENTITY: Self = Self { scale: [1.0, 1.0], matrix: [1.0, 0.0, 0.0, 1.0], shift: [0.0, 0.0], angle: 0.0, mirror: false };

    fn side_scales(&self, rotation: f64) -> [f64; 2] {
        let angle = rotation.rem_euclid(HALF_TURN);
        if (45.0..135.0).contains(&angle) { [self.scale[1], self.scale[0]] } else { self.scale }
    }

    fn turn(&self, x: f64, y: f64) -> [f64; 2] {
        let [a, b, c, d] = self.matrix;
        [a * x + c * y, b * x + d * y]
    }

    fn map(&self, x: f64, y: f64) -> [f64; 2] {
        let [mapped_x, mapped_y] = self.turn(x, y);
        [mapped_x + self.shift[0], mapped_y + self.shift[1]]
    }

    pub fn apply(&self, frame: Frame) -> Frame {
        let [scale_x, scale_y] = self.side_scales(frame.rotation);
        let (cx, cy) = (frame.cx * scale_x, frame.cy * scale_y);
        let [x, y] = self.map(frame.x + frame.cx / 2.0, frame.y + frame.cy / 2.0);
        let turned = self.angle != 0.0 || self.mirror;
        let direction = if self.mirror { -1.0 } else { 1.0 };
        Frame {
            x: x - cx / 2.0,
            y: y - cy / 2.0,
            cx,
            cy,
            rotation: if turned { self.angle + direction * frame.rotation } else { frame.rotation },
            flip_h: frame.flip_h != self.mirror,
            flip_v: frame.flip_v,
        }
    }

    pub fn shifted(&self, x: f64, y: f64) -> Self {
        Self { shift: self.map(x, y), ..*self }
    }

    pub fn group(&self, outer: Frame, child: Frame) -> Self {
        let scale = [ratio(outer.cx, child.cx), ratio(outer.cy, child.cy)];
        let radians = outer.rotation.to_radians();
        let (fx, fy) = (if outer.flip_h { -1.0 } else { 1.0 }, if outer.flip_v { -1.0 } else { 1.0 });
        let spin = Self { matrix: [radians.cos() * fx, radians.sin() * fx, -radians.sin() * fy, radians.cos() * fy], ..Self::default() };
        let center = [outer.x + outer.cx / 2.0, outer.y + outer.cy / 2.0];
        let turned = spin.turn(outer.x - child.x * scale[0] - center[0], outer.y - child.y * scale[1] - center[1]);
        let own = [center[0] + turned[0], center[1] + turned[1]];
        let [ma, mb, mc, md] = spin.matrix;
        let [a, b] = self.turn(ma * scale[0], mb * scale[0]);
        let [c, d] = self.turn(mc * scale[1], md * scale[1]);
        let [outer_x, outer_y] = self.side_scales(outer.rotation);
        let own_angle = outer.rotation + if outer.flip_v { HALF_TURN } else { 0.0 };
        Self {
            scale: [outer_x * scale[0], outer_y * scale[1]],
            matrix: [a, b, c, d],
            shift: self.map(own[0], own[1]),
            angle: self.angle + if self.mirror { -own_angle } else { own_angle },
            mirror: self.mirror != (outer.flip_h != outer.flip_v),
        }
    }
}

fn ratio(outer: f64, inner: f64) -> f64 {
    if inner == 0.0 { 1.0 } else { outer / inner }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn groups_scale_and_turn_children() {
        let outer = Frame { x: 100.0, y: 100.0, cx: 200.0, cy: 200.0, ..Frame::default() };
        let inner = Frame { cx: 100.0, cy: 100.0, ..Frame::default() };
        let child = Frame { x: 10.0, y: 20.0, cx: 30.0, cy: 40.0, ..Frame::default() };
        let plain = Transform::default().group(outer, inner).apply(child);
        assert_eq!([plain.x, plain.y, plain.cx, plain.cy], [120.0, 140.0, 60.0, 80.0]);
        let half = Transform::default().group(Frame { rotation: 180.0, ..outer }, inner).apply(child);
        assert!((half.x - 220.0).abs() < 1e-9 && (half.y - 180.0).abs() < 1e-9);
        assert_eq!(half.rotation, 180.0);
    }
}
