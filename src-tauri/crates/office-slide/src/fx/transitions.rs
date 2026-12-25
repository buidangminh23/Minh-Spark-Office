use super::entrances::{closed, is_upright, open, slit, unveiled, way_or};
use super::frame::{frame, Ease, Frame, Plan, Tilt};
use super::veil::Veil;

const LOW: (f32, f32) = (0.5, 2.6);
const SQUARE: [(f32, f32); 4] = [(0.0, 0.0), (100.0, 0.0), (100.0, 100.0), (0.0, 100.0)];
const DART: [(f32, f32); 4] = [(0.0, 50.0), (100.0, 20.0), (100.0, 80.0), (0.0, 50.0)];
const FEW_DOTS: f32 = 18.0;
const GLITTER_DOTS: f32 = 28.0;
const COMB_DOTS: f32 = 90.0;

#[derive(Clone, Debug, PartialEq)]
pub struct Passage {
    pub leaving: Option<Plan>,
    pub coming: Option<Plan>,
    pub leaving_on_top: bool,
    pub ease: Ease,
}

fn coming(ease: Ease, frames: impl Into<Vec<Frame>>) -> Passage {
    Passage { leaving: None, coming: Some(Plan::new(ease, frames)), leaving_on_top: false, ease }
}

fn leaving(ease: Ease, frames: impl Into<Vec<Frame>>) -> Passage {
    Passage { leaving: Some(Plan::new(ease, frames)), coming: None, leaving_on_top: true, ease }
}

fn both(ease: Ease, out: impl Into<Vec<Frame>>, back: impl Into<Vec<Frame>>) -> Passage {
    Passage { leaving: Some(Plan::new(ease, out)), coming: Some(Plan::new(ease, back)), leaving_on_top: false, ease }
}

impl Passage {
    fn on_top(self) -> Self {
        Self { leaving_on_top: true, ..self }
    }

    fn revealing(self, frames: impl Into<Vec<Frame>>) -> Self {
        Self { coming: Some(Plan::new(self.ease, frames)), ..self }
    }

    fn sized(mut self, slide: (f32, f32)) -> Self {
        for frame in self.leaving.iter_mut().chain(self.coming.iter_mut()).flat_map(|plan| &mut plan.frames) {
            frame.shift = (frame.shift.0 / 100.0 * slide.0, frame.shift.1 / 100.0 * slide.1);
        }
        self
    }

    pub fn alone(self) -> Option<Plan> {
        self.coming.or_else(|| self.leaving.map(Plan::reversed))
    }
}

fn even(size: f32) -> Frame {
    frame().grow(size, size)
}

fn curtains(upright: bool) -> [Frame; 2] {
    let sheet = |left: f32, right: f32| {
        let flat = [(0.0, 0.0), (left, 0.0), (left, 100.0), (0.0, 100.0), (0.0, 0.0), (100.0, 0.0), (100.0, 100.0), (right, 100.0), (right, 0.0), (100.0, 0.0)];
        let tall = [(0.0, 0.0), (100.0, 0.0), (100.0, left), (0.0, left), (0.0, 0.0), (0.0, 100.0), (100.0, 100.0), (100.0, right), (0.0, right), (0.0, 0.0)];
        frame().polygon(if upright { &tall } else { &flat })
    };
    [sheet(50.0, 50.0), sheet(0.0, 100.0)]
}

fn cube(direction: &str, inward: bool, middle: Option<f32>) -> Passage {
    let (across, down) = way_or(direction, (1.0, 0.0));
    let sign = if across == 0.0 { -down } else { across } * if inward { -1.0 } else { 1.0 };
    let edge = |side: f32| (0.5 + across * side / 2.0, 0.5 + down * side / 2.0);
    let turned = |origin: (f32, f32), place: f32, degrees: f32, size: f32| {
        let tilt = if across == 0.0 { Tilt::Down(degrees * sign) } else { Tilt::Across(degrees * sign) };
        even(size).tilt(tilt).shift(across * place, down * place).origin(origin.0, origin.1)
    };
    let run = |origin: (f32, f32), from: (f32, f32), to: (f32, f32)| {
        let middle = middle.map(|size| turned(origin, (from.0 + to.0) / 2.0, (from.1 + to.1) / 2.0, size).at(0.5));
        [Some(turned(origin, from.0, from.1, 1.0)), middle, Some(turned(origin, to.0, to.1, 1.0))].into_iter().flatten().collect::<Vec<_>>()
    };
    both(Ease::SMOOTH, run(edge(1.0), (0.0, 0.0), (-100.0, -90.0)), run(edge(-1.0), (100.0, 90.0), (0.0, 0.0)))
}

fn sliding(kind: &str, direction: &str) -> Option<Passage> {
    let (across, down) = way_or(direction, (1.0, 0.0));
    let (up_across, up_down) = way_or(direction, (0.0, 1.0));
    let side = |place: f32| frame().shift(across * place, down * place);
    let rise = |place: f32| frame().shift(up_across * place, up_down * place);
    let sign = if across < 0.0 { -1.0 } else { 1.0 };
    let gone = || frame().fade(0.0);
    let ring = |place: f32, size: f32, degrees: f32, fade: f32| even(size).shift(place * sign, 0.0).tilt(Tilt::Across(degrees * sign)).fade(fade);
    Some(match kind {
        "push" => both(Ease::SMOOTH, [frame(), rise(-100.0)], [rise(100.0), frame()]),
        "reveal" => leaving(Ease::BOTH, [frame(), side(-30.0).fade(0.0)]).revealing([gone(), frame().at(0.4), frame()]),
        "uncover" => leaving(Ease::SMOOTH, [frame(), side(-100.0)]),
        "cover" => coming(Ease::SMOOTH, [side(100.0), frame()]),
        "pan" => both(Ease::BOTH, [frame(), rise(-100.0).fade(0.3)], [rise(100.0).fade(0.3), frame()]),
        "cube" => cube(direction, false, None),
        "box" => cube(direction, true, None),
        "rotate" => cube(direction, false, Some(0.8)),
        "ferris" => {
            let hung = |degrees: f32| frame().spin(degrees * sign).origin(LOW.0, LOW.1);
            both(Ease::SMOOTH, [hung(0.0), hung(-38.0)], [hung(38.0), hung(0.0)])
        }
        "conveyor" => {
            let small = |place: f32| even(0.8).shift(place * sign, 0.0);
            both(Ease::BOTH, [frame(), small(0.0).at(0.25), small(-110.0).at(0.75), small(-110.0)], [small(110.0), small(110.0).at(0.25), small(0.0).at(0.75), frame()])
        }
        "orbit" => both(Ease::SMOOTH, [ring(0.0, 1.0, 0.0, 1.0), ring(-100.0, 0.6, -50.0, 0.0)], [ring(100.0, 0.6, 50.0, 0.0), ring(0.0, 1.0, 0.0, 1.0)]),
        "carousel" => both(Ease::SMOOTH, [ring(0.0, 1.0, 0.0, 1.0), ring(-70.0, 0.75, -35.0, 0.0)], [ring(70.0, 0.75, 35.0, 0.0), ring(0.0, 1.0, 0.0, 1.0)]),
        _ => return None,
    })
}

fn covering(kind: &str, direction: &str) -> Option<Passage> {
    let upright = is_upright(direction, true);
    let dots = |size: f32| unveiled(Veil::Dots(size));
    let lit = |light: f32| frame().tone(0.0, 1.0, light, 0.0);
    Some(match kind {
        "fade" => coming(Ease::BOTH, [frame().fade(0.0), frame()]),
        "cut" => coming(Ease::Hold, [frame().fade(0.0), frame()]),
        "wipe" => coming(Ease::BOTH, [closed(way_or(direction, (1.0, 0.0))), open()]),
        "split" if direction == "in" => leaving(Ease::BOTH, [open(), slit(true)]),
        "split" => coming(Ease::BOTH, [slit(upright), open()]),
        "random-bars" => coming(Ease::Linear, unveiled(Veil::Bars { upright })),
        "shape" if direction == "in" => leaving(Ease::BOTH, [frame().circle(75.0), frame().circle(0.0)]),
        "shape" => coming(Ease::BOTH, [frame().circle(0.0), frame().circle(75.0)]),
        "flash" => coming(Ease::OUT, [lit(5.0).fade(0.0), lit(5.0).at(0.3), lit(1.0)]),
        "dissolve" => coming(Ease::Linear, dots(FEW_DOTS)),
        "checkerboard" => coming(Ease::Linear, unveiled(Veil::Checker)),
        "blinds" => coming(Ease::Linear, unveiled(Veil::Blinds { upright })),
        "clock" => coming(Ease::Linear, unveiled(if direction == "in" { Veil::Wedge } else { Veil::Clock })),
        "ripple" => coming(Ease::OUT, [even(1.12).circle(0.0), even(0.98).circle(45.0).at(0.6), frame().circle(75.0)]),
        "honeycomb" => {
            let [from, to] = dots(COMB_DOTS);
            coming(Ease::BOTH, [from.grow(1.15, 1.15), to])
        }
        "glitter" => {
            let [from, to] = dots(GLITTER_DOTS);
            coming(Ease::IN, [from.tone(0.0, 1.0, 2.2, 0.0), to])
        }
        "comb" => {
            let [from, to] = unveiled(Veil::Blinds { upright: false });
            coming(Ease::OUT, [from.shift(12.0, 0.0), to])
        }
        "zoom" if direction == "out" => leaving(Ease::IN, [frame(), even(0.2).fade(0.0)]),
        "zoom" => coming(Ease::SWIFT, [even(0.2).fade(0.0), frame()]),
        "fly-through" if direction == "out" => both(Ease::SMOOTH, [frame(), even(0.3).fade(0.0)], [even(2.6).fade(0.0), frame()]),
        "fly-through" => both(Ease::SMOOTH, [frame(), even(2.6).fade(0.0)], [even(0.3).fade(0.0), frame()]).on_top(),
        _ => return None,
    })
}

fn paper(kind: &str) -> Option<Passage> {
    let corner = || frame().origin(0.0, 1.0);
    let hinge = || frame().origin(0.0, 0.5);
    Some(match kind {
        "fall-over" => leaving(Ease::IN, [corner(), corner().spin(-14.0).shift(-12.0, 6.0).at(0.45), corner().spin(-80.0).shift(-60.0, 60.0).fade(0.0)]).revealing([even(0.92), frame()]),
        "fracture" => leaving(Ease::IN, [frame(), even(1.06).spin(0.6).at(0.25), even(1.5).spin(-3.0).blur(8.0).fade(0.0)]),
        "crush" => {
            let creased = frame().polygon(&[(8.0, 4.0), (94.0, 10.0), (88.0, 92.0), (4.0, 86.0)]).grow(0.6, 0.6).spin(8.0).at(0.55);
            let ball = frame().polygon(&[(20.0, 12.0), (80.0, 22.0), (70.0, 80.0), (14.0, 70.0)]).grow(0.08, 0.08).spin(40.0).fade(0.0);
            leaving(Ease::IN, [frame().polygon(&SQUARE), creased, ball])
        }
        "peel-off" => leaving(Ease::SMOOTH, [frame().polygon(&[(0.0, 0.0), (200.0, 0.0), (0.0, 200.0)]), frame().polygon(&[(0.0, 0.0); 3])]),
        "page-curl" => leaving(Ease::SMOOTH, [hinge().tilt(Tilt::Across(0.0)), hinge().tilt(Tilt::Across(-100.0)).tone(0.0, 1.0, 0.7, 0.0)]),
        "airplane" => leaving(Ease::IN, [frame().polygon(&SQUARE), even(0.45).spin(-8.0).polygon(&DART).at(0.45), even(0.2).spin(-18.0).shift(130.0, -70.0).polygon(&DART).fade(0.0)]),
        "origami" => {
            let folded = |across: f32, down: f32, share: f32| hinge().grow(across, down).shift(120.0 * share, -80.0 * share).at(share);
            leaving(Ease::BOTH, [hinge(), folded(0.5, 1.0, 0.4), folded(0.25, 0.5, 0.7).spin(20.0), folded(0.05, 0.1, 1.0).spin(60.0).fade(0.0)])
        }
        "vortex" => leaving(Ease::IN, [frame(), even(0.0).spin(540.0).fade(0.0)]).revealing([frame().fade(0.0), frame()]),
        "shred" => {
            let [gone, whole] = unveiled(Veil::Blinds { upright: true });
            leaving(Ease::IN, [whole, gone.grow(1.0, 1.5).fade(0.4)])
        }
        _ => return None,
    })
}

fn staged(kind: &str, direction: &str) -> Option<Passage> {
    let beside = |place: f32, size: f32| even(size).shift(place, 0.0);
    let side = |degrees: f32| frame().tilt(Tilt::Across(degrees));
    Some(match kind {
        "drape" => leaving(Ease::SMOOTH, [open(), frame().inset(0.0, 0.0, 100.0, 0.0).shift(0.0, -6.0).grow(1.04, 1.0)]),
        "curtains" => leaving(Ease::SMOOTH, curtains(false)).revealing([even(0.9), frame()]),
        "doors" => leaving(Ease::SMOOTH, curtains(false)).revealing([even(0.7).fade(0.6), frame()]),
        "window" => leaving(Ease::SMOOTH, curtains(is_upright(direction, false))),
        "wind" => leaving(Ease::IN, [frame().veil(Veil::Wind, -0.3), frame().veil(Veil::Wind, 1.0).shift(-10.0, 0.0)]),
        "prestige" => leaving(Ease::SMOOTH, [frame(), frame().shift(0.0, 4.0).at(0.2), frame().shift(0.0, -100.0)]).revealing([even(1.08), frame()]),
        "switch" => both(Ease::SMOOTH, [frame(), beside(-55.0, 0.8).at(0.5), even(0.7).fade(0.0)], [even(0.7).fade(0.0), beside(55.0, 0.8).at(0.5), frame()]),
        "flip" => both(
            Ease::Linear,
            [side(0.0), side(-90.0).at(0.5), side(-90.0).fade(0.0).at(0.51), side(-90.0).fade(0.0)],
            [side(90.0).fade(0.0), side(90.0).fade(0.0).at(0.5), side(90.0).at(0.51), side(0.0)],
        ),
        "gallery" => both(Ease::BOTH, [frame(), beside(-20.0, 0.86).at(0.3), beside(-115.0, 0.86)], [beside(115.0, 0.86), beside(20.0, 0.86).at(0.7), frame()]),
        _ => return None,
    })
}

pub fn passage(kind: &str, direction: &str, slide: (f32, f32)) -> Option<Passage> {
    let built = covering(kind, direction).or_else(|| sliding(kind, direction)).or_else(|| paper(kind)).or_else(|| staged(kind, direction))?;
    Some(built.sized(slide))
}
