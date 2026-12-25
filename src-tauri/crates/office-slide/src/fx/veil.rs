use crate::layer::Layer;
use office_paint::Rect;

const SLATS: f32 = 0.125;
const BARS: [f32; 3] = [0.07, 0.11, 0.17];
const CHECKER_COLUMN: f32 = 0.125;
const CHECKER_ROW: f32 = 0.25;
const CHECKER_STAGGER: f32 = 0.0625;
const WIND_EDGE: f32 = 0.3;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Veil {
    Blinds { upright: bool },
    Bars { upright: bool },
    Dots(f32),
    Checker,
    Clock,
    Wedge,
    Wind,
}

fn in_dot((x, y): (f32, f32), size: f32, share: f32) -> bool {
    let (across, down) = (x.rem_euclid(size) - size / 2.0, y.rem_euclid(size) - size / 2.0);
    across.hypot(down) < share * size / std::f32::consts::SQRT_2
}

impl Veil {
    fn shows(self, (x, y): (f32, f32), (width, height): (f32, f32), share: f32) -> f32 {
        let (across, down) = (x / width, y / height);
        let turn = || ((across - 0.5) * width).atan2((0.5 - down) * height).to_degrees();
        let is_shown = match self {
            Self::Blinds { upright } => (if upright { across } else { down }).rem_euclid(SLATS) < SLATS * share,
            Self::Bars { upright } => BARS.iter().any(|bar| (if upright { across } else { down }).rem_euclid(*bar) < bar * share),
            Self::Dots(size) => in_dot((x, y), size, share) || in_dot((x - size / 2.0, y - size / 2.0), size, share),
            Self::Checker => {
                let odd = (down / CHECKER_ROW) as u32 % 2 == 1;
                (across - if odd { CHECKER_STAGGER } else { 0.0 }).rem_euclid(CHECKER_COLUMN) < CHECKER_COLUMN * share
            }
            Self::Clock => turn().rem_euclid(360.0) < share * 360.0,
            Self::Wedge => turn().abs() < share * 180.0,
            Self::Wind => return ((across - share) / WIND_EDGE).clamp(0.0, 1.0),
        };
        f32::from(u8::from(is_shown))
    }

    pub fn cover(self, layer: &mut Layer, place: Rect, share: f32) {
        layer.shade(|x, y| self.shows((x - place.x, y - place.y), (place.width, place.height), share));
    }
}
