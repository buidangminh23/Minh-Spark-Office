use super::board::{track, words, Board, Side, MUTED};
use super::chart::{Area, Chart};

const GRID: &str = "#e3e7ee";
const ZERO: &str = "#b6bdca";
const NOTHING: f64 = 1e-9;
const SMALL: f64 = 0.1;
const MOST_TICKS: f64 = 24.0;
const TICKS: f64 = 5.0;
const LONGEST_SIDE_NAME: usize = 16;
const LETTER: f64 = 6.5;

#[derive(Clone, Copy)]
pub(super) struct Range {
    pub min: f64,
    pub max: f64,
    pub step: f64,
}

pub(super) const PERCENT: Range = Range { min: 0.0, max: 100.0, step: 20.0 };

pub(super) fn lowest(values: impl IntoIterator<Item = f64>) -> f64 {
    values.into_iter().fold(f64::INFINITY, f64::min)
}

pub(super) fn highest(values: impl IntoIterator<Item = f64>) -> f64 {
    values.into_iter().fold(f64::NEG_INFINITY, f64::max)
}

impl Range {
    pub fn around(min: f64, max: f64, ticks: f64) -> Self {
        let (min, max) = if min.is_finite() && max.is_finite() { (min, max) } else { (0.0, 1.0) };
        let max = if max > min { max } else { min + 1.0 };
        let raw = (max - min) / ticks;
        let power = 10_f64.powf(raw.log10().floor());
        let unit = raw / power;
        let step = power * [1.0, 2.0, 5.0].into_iter().find(|most| unit <= *most).unwrap_or(10.0);
        Self { min: (min / step).floor() * step, max: (max / step).ceil() * step, step }
    }

    pub fn from_zero(min: f64, max: f64) -> Self {
        Self::around(min.min(0.0), max.max(0.0), TICKS)
    }

    pub fn between(min: f64, max: f64) -> Self {
        Self::around(min, max, TICKS)
    }

    pub fn of(values: impl Iterator<Item = f64> + Clone) -> Self {
        Self::from_zero(lowest(values.clone()), highest(values))
    }

    fn ticks(self) -> impl Iterator<Item = f64> {
        let count = ((self.max - self.min) / self.step).round().clamp(0.0, MOST_TICKS) as u32;
        (0..=count).map(move |index| self.min + self.step * f64::from(index))
    }

    fn along(self, from: f64, to: f64) -> Scale {
        Scale { from, min: self.min, unit: (to - from) / (self.max - self.min) }
    }
}

#[derive(Clone, Copy)]
pub(super) struct Scale {
    from: f64,
    min: f64,
    unit: f64,
}

impl Scale {
    pub fn at(self, value: f64) -> f64 {
        self.from + (value - self.min) * self.unit
    }
}

#[derive(Clone, Copy)]
pub(super) struct Slots {
    from: f64,
    pub size: f64,
}

impl Slots {
    pub fn center(self, index: usize) -> f64 {
        self.from + self.size * (index as f64 + 0.5)
    }
}

pub(super) fn shown(value: f64) -> String {
    let size = value.abs();
    if size < NOTHING {
        return "0".to_owned();
    }
    let places = if size < SMALL { (1.0 - size.log10().floor()) as usize } else { 2 };
    let text = format!("{size:.places$}");
    let text = text.trim_end_matches('0').trim_end_matches('.');
    let (whole, part) = text.split_once('.').unwrap_or((text, ""));
    let mut parts = String::from(if value < 0.0 { "-" } else { "" });
    for (index, digit) in whole.chars().enumerate() {
        if index > 0 && (whole.len() - index) % 3 == 0 {
            parts.push('.');
        }
        parts.push(digit);
    }
    if part.is_empty() { parts } else { format!("{parts},{part}") }
}

impl Chart {
    pub fn value_axis(&self, board: &mut Board, range: Range, across: bool) -> Scale {
        let Area { left, top, right, bottom } = self.area;
        let scale = if across { range.along(left, right) } else { range.along(bottom, top) };
        for value in range.ticks() {
            let (at, is_zero) = (scale.at(value), value.abs() < NOTHING);
            if self.grid || is_zero {
                let line = if across { [(at, top), (at, bottom)] } else { [(left, at), (right, at)] };
                board.line(&track(&line), if is_zero { ZERO } else { GRID }, 1.0);
            }
            let label = if self.is_percent() { shown(value) + "%" } else { shown(value) };
            match across {
                true => board.write(&label, (at, bottom + 14.0), words(Side::Middle, 12.0, MUTED, 400)),
                false => board.write(&label, (left - 8.0, at), words(Side::End, 11.0, MUTED, 400)),
            }
        }
        scale
    }

    pub fn across_axis(&self, board: &mut Board, range: Range) -> Scale {
        let scale = range.along(self.area.left, self.area.right);
        for value in range.ticks() {
            board.write(&shown(value), (scale.at(value), self.area.bottom + 14.0), words(Side::Middle, 11.0, MUTED, 400));
        }
        scale
    }

    pub fn right_axis(&self, board: &mut Board, range: Range) -> Scale {
        let scale = range.along(self.area.bottom, self.area.top);
        for value in range.ticks() {
            board.write(&shown(value), (self.area.right + 6.0, scale.at(value)), words(Side::Start, 11.0, MUTED, 400));
        }
        scale
    }

    pub fn name_axis<'a>(&self, board: &mut Board, names: impl ExactSizeIterator<Item = &'a String>, across: bool) -> Slots {
        let Area { left, top, right, bottom } = self.area;
        let count = names.len().max(1) as f64;
        let slots = if across { Slots { from: top, size: (bottom - top) / count } } else { Slots { from: left, size: (right - left) / count } };
        let most = if across { LONGEST_SIDE_NAME } else { ((slots.size / LETTER) as usize).max(4) };
        for (index, name) in names.enumerate() {
            let name: String = name.chars().take(most).collect();
            match across {
                true => board.write(&name, (left - 8.0, slots.center(index)), words(Side::End, 11.0, MUTED, 400)),
                false => board.write(&name, (slots.center(index), bottom + 14.0), words(Side::Middle, 11.0, MUTED, 400)),
            }
        }
        slots
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_and_ranges_read_like_the_web_editor() {
        assert_eq!([0.0, 1234567.891, -0.5, 0.01234, 100.0].map(shown), ["0", "1.234.567,89", "-0,5", "0,012", "100"]);
        let range = Range::from_zero(12.0, 190.0);
        assert_eq!((range.min, range.max, range.step), (0.0, 200.0, 50.0));
        for (min, max) in [(f64::NAN, 1.0), (1e15, 1e15), (0.0, 0.0), (-1e15, 1e15), (f64::INFINITY, f64::NEG_INFINITY)] {
            assert!(Range::between(min, max).ticks().count() < 30);
        }
    }
}
