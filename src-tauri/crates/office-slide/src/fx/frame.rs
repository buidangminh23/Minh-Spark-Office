use super::veil::Veil;

const NEAR: f32 = 1e-4;
const SEARCHES: usize = 24;

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub enum Ease {
    #[default]
    Linear,
    Hold,
    Curve(f32, f32, f32, f32),
}

impl Ease {
    pub const PLAIN: Self = Self::Curve(0.25, 0.1, 0.25, 1.0);
    pub const IN: Self = Self::Curve(0.42, 0.0, 1.0, 1.0);
    pub const OUT: Self = Self::Curve(0.0, 0.0, 0.58, 1.0);
    pub const BOTH: Self = Self::Curve(0.42, 0.0, 0.58, 1.0);
    pub const SWIFT: Self = Self::Curve(0.22, 1.0, 0.36, 1.0);
    pub const SMOOTH: Self = Self::Curve(0.65, 0.0, 0.35, 1.0);
    pub const BACK: Self = Self::Curve(0.34, 1.56, 0.64, 1.0);

    pub fn at(self, time: f32) -> f32 {
        let time = time.clamp(0.0, 1.0);
        match self {
            Self::Linear => time,
            Self::Hold => f32::from(u8::from(time >= 1.0)),
            Self::Curve(x1, y1, x2, y2) => {
                let bezier = |one: f32, two: f32, at: f32| 3.0 * (1.0 - at).powi(2) * at * one + 3.0 * (1.0 - at) * at * at * two + at.powi(3);
                let (mut low, mut high) = (0.0, 1.0);
                for _ in 0..SEARCHES {
                    let middle = (low + high) / 2.0;
                    if bezier(x1, x2, middle) < time { low = middle } else { high = middle }
                }
                if time <= 0.0 || time >= 1.0 { time } else { bezier(y1, y2, (low + high) / 2.0) }
            }
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Tilt {
    Down(f32),
    Across(f32),
}

#[derive(Clone, Debug, PartialEq)]
pub enum Cut {
    Inset([f32; 4]),
    Circle(f32),
    Polygon(Vec<(f32, f32)>),
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Tone {
    pub hue: f32,
    pub saturate: f32,
    pub brightness: f32,
    pub gray: f32,
    pub blur: f32,
}

pub const PLAIN_TONE: Tone = Tone { hue: 0.0, saturate: 1.0, brightness: 1.0, gray: 0.0, blur: 0.0 };

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Marks {
    pub bold: f32,
    pub underline: f32,
    pub outline: f32,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Frame {
    pub at: Option<f32>,
    pub ease: Ease,
    pub fade: f32,
    pub shift: (f32, f32),
    pub grow: (f32, f32),
    pub spin: f32,
    pub tilt: Option<Tilt>,
    pub origin: (f32, f32),
    pub cut: Option<Cut>,
    pub veil: Option<(Veil, f32)>,
    pub tone: Tone,
    pub marks: Marks,
}

impl Default for Frame {
    fn default() -> Self {
        Self { at: None, ease: Ease::Linear, fade: 1.0, shift: (0.0, 0.0), grow: (1.0, 1.0), spin: 0.0, tilt: None, origin: (0.5, 0.5), cut: None, veil: None, tone: PLAIN_TONE, marks: Marks::default() }
    }
}

pub fn frame() -> Frame {
    Frame::default()
}

impl Frame {
    pub fn at(self, at: f32) -> Self {
        Self { at: Some(at), ..self }
    }

    pub fn ease(self, ease: Ease) -> Self {
        Self { ease, ..self }
    }

    pub fn fade(self, fade: f32) -> Self {
        Self { fade, ..self }
    }

    pub fn shift(self, across: f32, down: f32) -> Self {
        Self { shift: (across, down), ..self }
    }

    pub fn grow(self, across: f32, down: f32) -> Self {
        Self { grow: (across, down), ..self }
    }

    pub fn spin(self, spin: f32) -> Self {
        Self { spin, ..self }
    }

    pub fn tilt(self, tilt: Tilt) -> Self {
        Self { tilt: Some(tilt), ..self }
    }

    pub fn origin(self, across: f32, down: f32) -> Self {
        Self { origin: (across, down), ..self }
    }

    pub fn inset(self, top: f32, right: f32, bottom: f32, left: f32) -> Self {
        Self { cut: Some(Cut::Inset([top, right, bottom, left])), ..self }
    }

    pub fn circle(self, radius: f32) -> Self {
        Self { cut: Some(Cut::Circle(radius)), ..self }
    }

    pub fn polygon(self, points: &[(f32, f32)]) -> Self {
        Self { cut: Some(Cut::Polygon(points.to_vec())), ..self }
    }

    pub fn veil(self, veil: Veil, share: f32) -> Self {
        Self { veil: Some((veil, share)), ..self }
    }

    pub fn tone(self, hue: f32, saturate: f32, brightness: f32, gray: f32) -> Self {
        Self { tone: Tone { hue, saturate, brightness, gray, blur: self.tone.blur }, ..self }
    }

    pub fn blur(self, blur: f32) -> Self {
        Self { tone: Tone { blur, ..self.tone }, ..self }
    }

    pub fn marks(self, marks: Marks) -> Self {
        Self { marks, ..self }
    }

    pub fn over(self, below: &Self) -> Self {
        let plain = Self::default();
        let pick = |own: f32, under: f32, plain: f32| if (own - plain).abs() > NEAR { own } else { under };
        Self {
            fade: self.fade * below.fade,
            shift: if self.shift == plain.shift { below.shift } else { self.shift },
            grow: if self.grow == plain.grow { below.grow } else { self.grow },
            spin: pick(self.spin, below.spin, 0.0),
            tilt: self.tilt.or(below.tilt),
            origin: if self.origin == plain.origin { below.origin } else { self.origin },
            cut: self.cut.or_else(|| below.cut.clone()),
            veil: self.veil.or(below.veil),
            tone: if self.tone == PLAIN_TONE { below.tone } else { self.tone },
            marks: Marks { bold: pick(self.marks.bold, below.marks.bold, 0.0), underline: pick(self.marks.underline, below.marks.underline, 0.0), outline: pick(self.marks.outline, below.marks.outline, 0.0) },
            ..plain
        }
    }
}

fn mix(from: f32, to: f32, part: f32) -> f32 {
    from + (to - from) * part
}

fn mix_pair(from: (f32, f32), to: (f32, f32), part: f32) -> (f32, f32) {
    (mix(from.0, to.0, part), mix(from.1, to.1, part))
}

fn mix_cut(from: Option<&Cut>, to: Option<&Cut>, part: f32) -> Option<Cut> {
    match (from, to) {
        (Some(Cut::Inset(from)), Some(Cut::Inset(to))) => Some(Cut::Inset([0, 1, 2, 3].map(|side| mix(from[side], to[side], part)))),
        (Some(Cut::Circle(from)), Some(Cut::Circle(to))) => Some(Cut::Circle(mix(*from, *to, part).max(0.0))),
        (Some(Cut::Polygon(from)), Some(Cut::Polygon(to))) => Some(Cut::Polygon(from.iter().zip(to).map(|(from, to)| mix_pair(*from, *to, part)).collect())),
        _ => from.or(to).cloned(),
    }
}

fn mix_tilt(from: Option<Tilt>, to: Option<Tilt>, part: f32) -> Option<Tilt> {
    match (from, to) {
        (Some(Tilt::Down(from)), Some(Tilt::Down(to))) => Some(Tilt::Down(mix(from, to, part))),
        (Some(Tilt::Across(from)), Some(Tilt::Across(to))) => Some(Tilt::Across(mix(from, to, part))),
        _ => from.or(to),
    }
}

fn blend(from: &Frame, to: &Frame, part: f32) -> Frame {
    let (one, two) = (from.tone, to.tone);
    let above = |value: f32| value.max(0.0);
    Frame {
        at: None,
        ease: Ease::Linear,
        fade: mix(from.fade, to.fade, part).clamp(0.0, 1.0),
        shift: mix_pair(from.shift, to.shift, part),
        grow: mix_pair(from.grow, to.grow, part),
        spin: mix(from.spin, to.spin, part),
        tilt: mix_tilt(from.tilt, to.tilt, part),
        origin: mix_pair(from.origin, to.origin, part),
        cut: mix_cut(from.cut.as_ref(), to.cut.as_ref(), part),
        veil: from.veil.zip(to.veil).map(|((veil, from), (_, to))| (veil, mix(from, to, part))),
        tone: Tone {
            hue: mix(one.hue, two.hue, part),
            saturate: above(mix(one.saturate, two.saturate, part)),
            brightness: above(mix(one.brightness, two.brightness, part)),
            gray: mix(one.gray, two.gray, part).clamp(0.0, 1.0),
            blur: above(mix(one.blur, two.blur, part)),
        },
        marks: Marks { bold: mix(from.marks.bold, to.marks.bold, part), underline: mix(from.marks.underline, to.marks.underline, part), outline: mix(from.marks.outline, to.marks.outline, part) },
    }
}

fn places(frames: &[Frame]) -> Vec<f32> {
    let last = frames.len() - 1;
    let known = |index: usize| frames[index].at.or(if index == 0 { Some(0.0) } else { (index == last).then_some(1.0) });
    let place = |index: usize| {
        known(index).unwrap_or_else(|| {
            let before = (0..index).rev().find(|at| known(*at).is_some()).unwrap_or(0);
            let after = (index..=last).find(|at| known(*at).is_some()).unwrap_or(last);
            let (from, to) = (known(before).unwrap_or(0.0), known(after).unwrap_or(1.0));
            mix(from, to, (index - before) as f32 / (after - before) as f32)
        })
    };
    (0..frames.len()).map(place).collect()
}

#[derive(Clone, Debug, PartialEq)]
pub struct Plan {
    pub frames: Vec<Frame>,
    pub ease: Ease,
    pub stays: bool,
}

impl Plan {
    pub fn new(ease: Ease, frames: impl Into<Vec<Frame>>) -> Self {
        Self { frames: frames.into(), ease, stays: false }
    }

    pub fn staying(self) -> Self {
        Self { stays: true, ..self }
    }

    pub fn reversed(mut self) -> Self {
        self.frames.reverse();
        for frame in &mut self.frames {
            frame.at = frame.at.map(|at| 1.0 - at);
            frame.ease = Ease::Linear;
        }
        self
    }

    pub fn sample(&self, time: f32, ease: Ease) -> Frame {
        let [first, .., last] = self.frames.as_slice() else { return self.frames.first().cloned().unwrap_or_default() };
        if time <= 0.0 {
            return Frame { at: None, ease: Ease::Linear, ..first.clone() };
        }
        if time >= 1.0 {
            return Frame { at: None, ease: Ease::Linear, ..last.clone() };
        }
        let share = ease.at(time);
        let places = places(&self.frames);
        let from = places.iter().rposition(|place| *place <= share).unwrap_or(0).min(places.len() - 2);
        let length = (places[from + 1] - places[from]).max(NEAR);
        let part = (share - places[from]) / length;
        let part = if (0.0..=1.0).contains(&part) { self.frames[from].ease.at(part) } else { part };
        blend(&self.frames[from], &self.frames[from + 1], part)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn curves_match_the_browser() {
        assert!((Ease::PLAIN.at(0.5) - 0.8024).abs() < 0.002);
        assert!((Ease::BOTH.at(0.25) - 0.1292).abs() < 0.002);
        assert!(Ease::BACK.at(0.6) > 1.0);
        assert_eq!((Ease::Hold.at(0.99), Ease::Hold.at(1.0)), (0.0, 1.0));
    }

    #[test]
    fn frames_without_a_place_are_spread_evenly() {
        let plan = Plan::new(Ease::Linear, [frame().shift(0.0, 0.0), frame().shift(10.0, 0.0), frame().shift(30.0, 0.0).at(0.8), frame()]);
        assert_eq!(places(&plan.frames), [0.0, 0.4, 0.8, 1.0]);
        assert!((plan.sample(0.6, Ease::Linear).shift.0 - 20.0).abs() < 0.001);
        assert!((plan.reversed().sample(0.4, Ease::Linear).shift.0 - 20.0).abs() < 0.001);
    }
}
