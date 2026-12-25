use crate::look::{color, pixels};
use office_paint::Color;

const MOST_SHADOWS: usize = 8;
const SOFT_TAPS: [(f32, f32); 9] = [(0.0, 0.0), (1.0, 0.0), (-1.0, 0.0), (0.0, 1.0), (0.0, -1.0), (0.7, 0.7), (-0.7, 0.7), (0.7, -0.7), (-0.7, -0.7)];
const SOFT_REACH: f32 = 0.5;
const SOFT_ALPHA: f32 = 0.28;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Shadow {
    pub x: f32,
    pub y: f32,
    pub blur: f32,
    pub color: Color,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LineStyle {
    Double,
    Dotted,
    Dashed,
    Wavy,
    Thick,
}

impl LineStyle {
    pub fn parse(name: &str) -> Option<Self> {
        match name {
            "double" => Some(Self::Double),
            "dotted" => Some(Self::Dotted),
            "dashed" => Some(Self::Dashed),
            "wavy" => Some(Self::Wavy),
            _ => None,
        }
    }
}

pub fn length(text: &str, around: f32) -> Option<f32> {
    if text.trim_start_matches(['-', '+']).trim_matches(['0', '.']).is_empty() {
        return Some(0.0);
    }
    match text.strip_prefix('-') {
        Some(size) => pixels(size, around).map(|size| -size),
        None => pixels(text, around),
    }
}

fn split(text: &str, separator: impl Fn(char) -> bool) -> Vec<&str> {
    let mut depth = 0;
    let parts = text.split(move |letter: char| {
        match letter {
            '(' => depth += 1,
            ')' => depth -= 1,
            _ => {}
        }
        depth == 0 && separator(letter)
    });
    parts.map(str::trim).filter(|part| !part.is_empty()).collect()
}

fn shadow(text: &str) -> Option<Shadow> {
    let words = split(text, char::is_whitespace);
    let sizes: Vec<f32> = words.iter().filter_map(|word| length(word, 0.0)).collect();
    let tint = words.iter().filter(|word| length(word, 0.0).is_none()).find_map(|word| color(word)).unwrap_or(Color::BLACK);
    let [x, y, rest @ ..] = &sizes[..] else { return None };
    Some(Shadow { x: *x, y: *y, blur: rest.first().map_or(0.0, |blur| blur.max(0.0)), color: tint })
}

pub fn shadows(text: &str) -> Vec<Shadow> {
    split(text, |letter| letter == ',').into_iter().filter_map(shadow).take(MOST_SHADOWS).collect()
}

impl Shadow {
    pub fn tint(&self) -> Color {
        if self.blur == 0.0 {
            return self.color;
        }
        self.color.with_alpha((f32::from(self.color.alpha) * SOFT_ALPHA).ceil() as u8)
    }

    pub fn taps(&self) -> impl Iterator<Item = (f32, f32)> + '_ {
        let count = if self.blur == 0.0 { 1 } else { SOFT_TAPS.len() };
        SOFT_TAPS[..count].iter().map(|(x, y)| (self.x + x * self.blur * SOFT_REACH, self.y + y * self.blur * SOFT_REACH))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shadows_of_the_effect_menu_are_read() {
        assert_eq!(shadows("1px 1px 2px rgba(0,0,0,0.35)").len(), 1);
        let glow = shadows("0 0 4px #60a5fa, 0 0 8px #93c5fd");
        assert_eq!((glow[0].x, glow[0].blur, glow[1].blur), (0.0, 4.0, 8.0));
        let outline = shadows("-1px -1px 0 #1f2430, 1px 1px 0 #1f2430");
        assert_eq!((outline[0].x, outline[0].y, outline[0].taps().count()), (-1.0, -1.0, 1));
        assert!(shadows("none").is_empty());
    }
}
