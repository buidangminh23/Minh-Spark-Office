use super::frame::{frame, Ease, Frame, Plan, Tilt};
use super::veil::Veil;
use office_paint::Rect;
use std::f32::consts::PI;

const HIGH: f32 = 14.0;
const SPIRAL_STEPS: usize = 16;
const DOTS: f32 = 12.0;

pub struct Space {
    pub slide: (f32, f32),
    pub place: Rect,
}

pub fn way(direction: &str) -> Option<(f32, f32)> {
    Some(match direction.strip_prefix("from-").unwrap_or(direction) {
        "bottom" => (0.0, 1.0),
        "top" => (0.0, -1.0),
        "left" => (-1.0, 0.0),
        "right" => (1.0, 0.0),
        "bottom-left" => (-1.0, 1.0),
        "bottom-right" => (1.0, 1.0),
        "top-left" => (-1.0, -1.0),
        "top-right" => (1.0, -1.0),
        _ => return None,
    })
}

pub fn way_or(direction: &str, fallback: (f32, f32)) -> (f32, f32) {
    way(direction).unwrap_or(fallback)
}

pub fn is_upright(direction: &str, fallback: bool) -> bool {
    match direction {
        "vertical" | "top" | "bottom" | "from-top" | "from-bottom" => true,
        "horizontal" | "left" | "right" | "from-left" | "from-right" => false,
        _ => fallback,
    }
}

pub fn closed((across, down): (f32, f32)) -> Frame {
    if down > 0.0 {
        frame().inset(100.0, 0.0, 0.0, 0.0)
    } else if down < 0.0 {
        frame().inset(0.0, 0.0, 100.0, 0.0)
    } else if across < 0.0 {
        frame().inset(0.0, 100.0, 0.0, 0.0)
    } else {
        frame().inset(0.0, 0.0, 0.0, 100.0)
    }
}

pub fn open() -> Frame {
    frame().inset(0.0, 0.0, 0.0, 0.0)
}

pub fn slit(upright: bool) -> Frame {
    if upright { frame().inset(0.0, 50.0, 0.0, 50.0) } else { frame().inset(50.0, 0.0, 50.0, 0.0) }
}

pub fn unveiled(veil: Veil) -> [Frame; 2] {
    [frame().veil(veil, 0.0), frame().veil(veil, 1.0)]
}

fn plus(half: f32) -> Frame {
    let (a, b) = (50.0 - half, 50.0 + half);
    frame().polygon(&[(a, 0.0), (b, 0.0), (b, a), (100.0, a), (100.0, b), (b, b), (b, 100.0), (a, 100.0), (a, b), (0.0, b), (0.0, a), (a, a)])
}

fn strips(direction: &str) -> [Frame; 2] {
    let (across, down) = way_or(direction, (-1.0, 1.0));
    let corner = |side: f32| if side > 0.0 { (100.0, -100.0) } else { (0.0, 200.0) };
    let ((x, far_x), (y, far_y)) = (corner(across), corner(down));
    [frame().polygon(&[(x, y); 3]), frame().polygon(&[(x, y), (far_x, y), (x, far_y)])]
}

fn off_slide(direction: &str, space: &Space) -> (f32, f32) {
    let (across, down) = way_or(direction, (0.0, 1.0));
    let part = |way: f32, start: f32, length: f32, whole: f32| if way < 0.0 { -(start + length) } else if way > 0.0 { whole - start } else { 0.0 };
    (part(across, space.place.x, space.place.width, space.slide.0), part(down, space.place.y, space.place.height, space.slide.1))
}

fn spiral(space: &Space) -> Vec<Frame> {
    let radius = space.slide.0.min(space.slide.1) * 0.45;
    let step = |step: usize| {
        let share = step as f32 / SPIRAL_STEPS as f32;
        let (sin, cos) = (share * PI * 4.0).sin_cos();
        let (reach, size) = (radius * (1.0 - share), 0.1 + 0.9 * share);
        frame().shift(cos * reach, sin * reach).grow(size, size).fade((share * 4.0).min(1.0))
    };
    (0..=SPIRAL_STEPS).map(step).collect()
}

fn covering(base: &str, direction: &str, space: &Space) -> Option<Plan> {
    let place = space.place;
    Some(match base {
        "appear" => Plan::new(Ease::Hold, [frame().fade(0.0), frame()]),
        "peek" => {
            let (across, down) = way_or(direction, (0.0, 1.0));
            let from = Frame { shift: (across * place.width, down * place.height), ..closed((-across, -down)) };
            Plan::new(Ease::OUT, [from, open()])
        }
        "wipe" => Plan::new(Ease::Linear, [closed(way_or(direction, (0.0, 1.0))), open()]),
        "split" => Plan::new(Ease::BOTH, [slit(is_upright(direction, true)), open()]),
        "box" => Plan::new(Ease::BOTH, [frame().inset(50.0, 50.0, 50.0, 50.0), open()]),
        "circle" => Plan::new(Ease::BOTH, [frame().circle(0.0), frame().circle(75.0)]),
        "diamond" => Plan::new(Ease::BOTH, [frame().polygon(&[(50.0, 50.0); 4]), frame().polygon(&[(50.0, -50.0), (150.0, 50.0), (50.0, 150.0), (-50.0, 50.0)])]),
        "plus" => Plan::new(Ease::BOTH, [plus(0.0), plus(50.0)]),
        "strips" => Plan::new(Ease::Linear, strips(direction)),
        "wedge" => Plan::new(Ease::Linear, unveiled(Veil::Wedge)),
        "wheel" => Plan::new(Ease::Linear, unveiled(Veil::Clock)),
        "blinds" => Plan::new(Ease::Linear, unveiled(Veil::Blinds { upright: is_upright(direction, false) })),
        "random-bars" => Plan::new(Ease::Linear, unveiled(Veil::Bars { upright: is_upright(direction, false) })),
        "checkerboard" => Plan::new(Ease::Linear, unveiled(Veil::Checker)),
        "dissolve" => Plan::new(Ease::Linear, unveiled(Veil::Dots(DOTS))),
        _ => return None,
    })
}

fn growing(base: &str, direction: &str) -> Option<Plan> {
    let gone = || frame().fade(0.0);
    Some(match base {
        "fade" => Plan::new(Ease::BOTH, [gone(), frame()]),
        "expand" => Plan::new(Ease::SWIFT, [gone().grow(0.7, 1.0), frame()]),
        "compress" => Plan::new(Ease::SWIFT, [gone().grow(1.6, 1.0), frame()]),
        "zoom" => Plan::new(Ease::SWIFT, [gone().grow(0.0, 0.0), frame()]),
        "basic-zoom" if direction == "out" => Plan::new(Ease::OUT, [gone().grow(3.0, 3.0), frame()]),
        "basic-zoom" => Plan::new(Ease::OUT, [frame().grow(0.0, 0.0), frame()]),
        "swivel" => Plan::new(Ease::OUT, [gone().tilt(Tilt::Across(-360.0)), frame().tilt(Tilt::Across(0.0))]),
        "basic-swivel" => {
            let tilt = |degrees: f32| if is_upright(direction, false) { Tilt::Down(degrees) } else { Tilt::Across(degrees) };
            Plan::new(Ease::OUT, [frame().tilt(tilt(90.0)), frame().tilt(tilt(0.0))])
        }
        "center-revolve" => Plan::new(Ease::SMOOTH, [gone().spin(-360.0).origin(0.5, 1.6), frame().origin(0.5, 1.6)]),
        "grow-turn" => Plan::new(Ease::SWIFT, [gone().grow(0.0, 0.0).spin(-90.0), frame()]),
        "spinner" => Plan::new(Ease::SWIFT, [gone().grow(0.0, 0.0).spin(-360.0), frame()]),
        "pinwheel" => Plan::new(Ease::OUT, [gone().grow(0.0, 0.0).spin(-720.0), frame()]),
        "flip" => Plan::new(Ease::SWIFT, [gone().tilt(Tilt::Down(-180.0)).grow(0.5, 0.5), frame().tilt(Tilt::Down(0.0))]),
        "stretch" => {
            let (across, down) = way(direction).unwrap_or((0.0, 0.0));
            let origin = (0.5 + across / 2.0, 0.5 + down / 2.0);
            let flat = if is_upright(direction, false) { (1.0, 0.0) } else { (0.0, 1.0) };
            Plan::new(Ease::SWIFT, [frame().grow(flat.0, flat.1).origin(origin.0, origin.1), frame().origin(origin.0, origin.1)])
        }
        _ => return None,
    })
}

fn travelling(base: &str, direction: &str, space: &Space) -> Option<Plan> {
    let (width, height) = (space.place.width, space.place.height);
    let (above, below) = (-(space.place.y + height), space.slide.1 - space.place.y);
    let gone = || frame().fade(0.0);
    let foot = || frame().origin(0.5, 1.0);
    Some(match base {
        "fly" => {
            let (across, down) = off_slide(direction, space);
            Plan::new(Ease::SWIFT, [frame().shift(across, down), frame()])
        }
        "float" => {
            let sign = if way_or(direction, (0.0, 1.0)).1 < 0.0 { -1.0 } else { 1.0 };
            Plan::new(Ease::SWIFT, [gone().shift(0.0, (space.slide.1 * 0.12).max(40.0) * sign), frame()])
        }
        "rise-up" => Plan::new(Ease::OUT, [gone().shift(0.0, below), frame().shift(0.0, -HIGH).at(0.75), frame()]),
        "boomerang" => Plan::new(Ease::BOTH, [gone().shift(width, -height).spin(-180.0).grow(0.4, 0.4), frame().shift(-width * 0.2, 0.0).spin(20.0).at(0.7), frame()]),
        "credits" => Plan::new(Ease::Linear, [frame().shift(0.0, below), frame()]),
        "curve-up" => Plan::new(Ease::OUT, [gone().shift(width * 0.9, height * 1.8).grow(0.4, 0.4), frame().shift(width * 0.5, -height * 0.2).grow(0.8, 0.8).at(0.6), frame()]),
        "drop" => Plan::new(Ease::Linear, [foot().shift(0.0, above).ease(Ease::IN), foot().grow(1.12, 0.82).at(0.7), foot().shift(0.0, -10.0).grow(0.96, 1.06).at(0.85), foot()]),
        "float-spin" => Plan::new(Ease::SWIFT, [gone().shift(-width * 0.5, -height).spin(-25.0).grow(0.7, 0.7), frame()]),
        "spiral" => Plan::new(Ease::Linear, spiral(space)),
        "whip" => Plan::new(Ease::OUT, [gone().shift(-width, 0.0).spin(-35.0).grow(0.6, 1.0), frame().shift(width * 0.05, 0.0).spin(8.0).grow(1.05, 1.0).at(0.7), frame()]),
        "bounce" => {
            let hop = |part: f32, at: f32, ease: Ease| frame().shift(0.0, above * part).at(at).ease(ease);
            Plan::new(Ease::Linear, [hop(1.0, 0.0, Ease::IN), hop(0.0, 0.4, Ease::OUT), hop(0.22, 0.55, Ease::IN), hop(0.0, 0.7, Ease::OUT), hop(0.08, 0.82, Ease::IN), hop(0.0, 0.92, Ease::OUT), hop(0.02, 0.96, Ease::Linear), frame()])
        }
        _ => return None,
    })
}

pub fn entrance(base: &str, direction: &str, space: &Space) -> Option<Plan> {
    covering(base, direction, space).or_else(|| growing(base, direction)).or_else(|| travelling(base, direction, space))
}
