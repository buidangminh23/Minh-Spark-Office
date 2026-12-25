use super::paint::emu;
use crate::js::{self, Lookup, Object};

const ANGLE_UNIT: f64 = 60_000.0;
const FULL_TURN: f64 = 360.0;

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Place {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub rotation: f64,
    pub flip_h: bool,
    pub flip_v: bool,
}

impl Place {
    pub fn at(x: f64, y: f64, w: f64, h: f64) -> Self {
        Self { x, y, w, h, ..Self::default() }
    }

    pub fn of(element: &Object, [width, height]: [f64; 2]) -> Self {
        const FARTHEST: f64 = 10_000.0;
        let share = |name: &str, side: f64| element.float(name).unwrap_or(0.0).clamp(-FARTHEST, FARTHEST) / 100.0 * side;
        Self {
            x: share("x", width),
            y: share("y", height),
            w: share("width", width).max(0.0),
            h: share("height", height).max(0.0),
            rotation: js::hundredth(element.float("rotation").unwrap_or(0.0).rem_euclid(FULL_TURN)),
            flip_h: element.flag("flipH"),
            flip_v: element.flag("flipV"),
        }
    }

    pub fn upright(self) -> Self {
        Self::at(self.x, self.y, self.w, self.h)
    }

    pub fn centred(self, w: f64, h: f64) -> Self {
        Self { x: self.x + (self.w - w) / 2.0, y: self.y + (self.h - h) / 2.0, w, h, ..self }
    }

    fn attributes(&self) -> String {
        let turned = js::round(self.rotation * ANGLE_UNIT);
        let mut text = if turned == 0.0 { String::new() } else { format!(" rot=\"{turned}\"") };
        text += if self.flip_h { " flipH=\"1\"" } else { "" };
        text + if self.flip_v { " flipV=\"1\"" } else { "" }
    }

    pub fn xfrm(&self, tag: &str) -> String {
        format!("<{tag}{}><a:off x=\"{}\" y=\"{}\"/><a:ext cx=\"{}\" cy=\"{}\"/></{tag}>", self.attributes(), emu(self.x), emu(self.y), emu(self.w), emu(self.h))
    }

    pub fn bounds(&self) -> [f64; 4] {
        let (sin, cos) = self.rotation.to_radians().sin_cos();
        let half_w = ((self.w * cos).abs() + (self.h * sin).abs()) / 2.0;
        let half_h = ((self.w * sin).abs() + (self.h * cos).abs()) / 2.0;
        let (x, y) = (self.x + self.w / 2.0, self.y + self.h / 2.0);
        [x - half_w, y - half_h, x + half_w, y + half_h]
    }
}
