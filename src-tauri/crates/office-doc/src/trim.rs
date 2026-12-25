use crate::fields::Fields;
use office_paint::tiny_skia::Transform;
use office_paint::{Color, Rect};

const DARK: Color = Color::rgb(15, 23, 42);
const BLUE: Color = Color::rgb(59, 130, 246);
const FAR: f32 = 900.0;
const TILT: f32 = 18.0;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Effect {
    #[default]
    None,
    Subtle,
    Shadow,
    Glow,
    Bevel,
    Reflection,
    Soft,
}

#[derive(Clone, Copy, Debug)]
pub struct Shade {
    pub shift: (f32, f32),
    pub blur: f32,
    pub spread: f32,
    pub color: Color,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Cut {
    Whole,
    Round(f32),
    Oval,
    Soft,
    Tilt(f32),
}

#[derive(Clone, Copy, Debug)]
pub struct Mirror {
    pub from: f32,
    pub strength: f32,
}

#[derive(Clone, Debug)]
pub struct Dress {
    pub pad: [f32; 4],
    pub line: f32,
    pub sides: [Color; 4],
    pub back: Option<Color>,
    pub shades: Vec<Shade>,
    pub cut: Cut,
    pub mirror: Option<Mirror>,
    pub spare: f32,
    pub turn: f32,
    pub flip: (bool, bool),
}

impl Default for Dress {
    fn default() -> Self {
        Self { pad: [0.0; 4], line: 0.0, sides: [Color::BLACK; 4], back: None, shades: Vec::new(), cut: Cut::Whole, mirror: None, spare: 0.0, turn: 0.0, flip: (false, false) }
    }
}

fn shade(shift: (f32, f32), blur: f32, alpha: f32) -> Shade {
    Shade { shift, blur, spread: 0.0, color: DARK.with_alpha((alpha * 255.0) as u8) }
}

fn sides(colors: [&str; 4]) -> [Color; 4] {
    colors.map(|color| Color::parse(color).unwrap_or(Color::BLACK))
}

impl Effect {
    pub fn read(page: &Fields) -> Self {
        match page.text("effect").as_deref() {
            Some("subtle") => Self::Subtle,
            Some("shadow") => Self::Shadow,
            Some("glow") => Self::Glow,
            Some("bevel") => Self::Bevel,
            Some("reflection") => Self::Reflection,
            Some("soft") => Self::Soft,
            _ => Self::None,
        }
    }

    fn glow() -> Vec<Shade> {
        vec![Shade { shift: (0.0, 0.0), blur: 14.0, spread: 4.0, color: BLUE.with_alpha(115) }, Shade { shift: (0.0, 0.0), blur: 0.0, spread: 2.0, color: BLUE.with_alpha(140) }]
    }

    pub fn of_box(self) -> Vec<Shade> {
        match self {
            Self::None | Self::Bevel => Vec::new(),
            Self::Subtle => vec![shade((0.0, 1.0), 4.0, 0.18)],
            Self::Shadow => vec![shade((4.0, 6.0), 14.0, 0.38)],
            Self::Glow => Self::glow(),
            Self::Reflection => vec![Shade { spread: -6.0, ..shade((0.0, 8.0), 10.0, 0.35) }],
            Self::Soft => vec![Shade { shift: (0.0, 0.0), blur: 12.0, spread: 6.0, color: Color::rgb(148, 163, 184).with_alpha(115) }],
        }
    }

    fn of_picture(self) -> Dress {
        let plain = Dress::default();
        match self {
            Self::None => plain,
            Self::Subtle => Dress { cut: Cut::Round(6.0), shades: self.of_box(), ..plain },
            Self::Shadow | Self::Glow => Dress { shades: self.of_box(), ..plain },
            Self::Bevel => Dress { line: 3.0, sides: Self::bevel(), ..plain },
            Self::Reflection => Dress { mirror: Some(Mirror { from: 0.62, strength: 0.32 }), spare: 0.18, ..plain },
            Self::Soft => Dress { cut: Cut::Soft, ..plain },
        }
    }

    pub fn bevel() -> [Color; 4] {
        sides(["#f1f5f9", "#64748b", "#64748b", "#f1f5f9"])
    }
}

fn framed(name: &str) -> Option<Dress> {
    let plain = Dress::default();
    Some(match name {
        "thin" => Dress { line: 1.0, sides: sides(["#94a3b8"; 4]), ..plain },
        "thick" => Dress { line: 4.0, sides: sides(["#334155"; 4]), ..plain },
        "shadow" => Dress { shades: vec![shade((0.0, 4.0), 16.0, 0.3)], ..plain },
        "rounded" => Dress { cut: Cut::Round(16.0), ..plain },
        "circle" => Dress { cut: Cut::Oval, ..plain },
        "polaroid" => Dress { pad: [8.0, 8.0, 24.0, 8.0], line: 1.0, sides: sides(["#d4dae5"; 4]), back: Some(Color::WHITE), shades: vec![shade((0.0, 2.0), 8.0, 0.18)], ..plain },
        "soft-shadow" => Dress { cut: Cut::Round(4.0), shades: vec![shade((0.0, 8.0), 28.0, 0.22), shade((0.0, 2.0), 6.0, 0.12)], ..plain },
        "reflection" => Dress { mirror: Some(Mirror { from: 0.55, strength: 0.35 }), spare: 0.3, ..plain },
        "bevel" => Dress { line: 6.0, sides: sides(["#f8fafc", "#94a3b8", "#64748b", "#e2e8f0"]), ..plain },
        "tilt-left" => Dress { cut: Cut::Tilt(TILT), shades: vec![shade((-10.0, 12.0), 24.0, 0.25)], ..plain },
        "tilt-right" => Dress { cut: Cut::Tilt(-TILT), shades: vec![shade((10.0, 12.0), 24.0, 0.25)], ..plain },
        _ => return None,
    })
}

impl Dress {
    pub fn of(attrs: &Fields, effect: Effect) -> Self {
        let frame = attrs.text("frame").and_then(|name| framed(&name));
        let turn = attrs.number("rotate").unwrap_or(0.0) as f32 % 360.0;
        Self { turn, flip: (attrs.flag("flipH"), attrs.flag("flipV")), ..frame.unwrap_or_else(|| effect.of_picture()) }
    }

    pub fn insets(&self) -> [f32; 4] {
        self.pad.map(|pad| pad + self.line)
    }

    pub fn transform(&self, area: Rect) -> Transform {
        if self.turn == 0.0 && self.flip == (false, false) {
            return Transform::identity();
        }
        let (x, y) = (area.x + area.width / 2.0, area.y + area.height / 2.0);
        let side = |flipped: bool| if flipped { -1.0 } else { 1.0 };
        Transform::from_translate(-x, -y).post_scale(side(self.flip.0), side(self.flip.1)).post_concat(Transform::from_rotate(self.turn)).post_translate(x, y)
    }
}

pub fn tilted((x, y): (f32, f32), degrees: f32) -> (f32, f32) {
    let (sine, cosine) = degrees.to_radians().sin_cos();
    let near = FAR / (FAR + x * sine);
    (x * cosine * near, y * near)
}

pub fn untilted((x, y): (f32, f32), degrees: f32) -> (f32, f32) {
    let (sine, cosine) = degrees.to_radians().sin_cos();
    let source = FAR * x / (FAR * cosine - x * sine);
    (source, y * (FAR + source * sine) / FAR)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tilting_there_and_back_is_the_same_place() {
        for at in [(120.0, 40.0), (-300.0, 10.0), (0.0, -7.0)] {
            let back = untilted(tilted(at, TILT), TILT);
            assert!((back.0 - at.0).abs() < 0.01 && (back.1 - at.1).abs() < 0.01, "{at:?} {back:?}");
        }
    }
}
