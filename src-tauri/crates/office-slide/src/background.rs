use crate::color::color;
use office_paint::tiny_skia::{self, GradientStop, LinearGradient, Paint, Point, RadialGradient, Shader, SpreadMode, Transform};
use office_paint::{Color, Rect};

#[derive(Clone, Debug, PartialEq)]
pub enum Fill {
    Solid(Color),
    Linear { direction: Direction, stops: Vec<Stop>, repeats: bool },
    Radial { center: (Length, Length), circle: bool, stops: Vec<Stop> },
    Picture(String),
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Direction {
    Degrees(f32),
    Corner { right: f32, down: f32 },
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Length {
    Percent(f32),
    Pixels(f32),
}

#[derive(Clone, Debug, PartialEq)]
pub struct Stop {
    pub color: Color,
    pub at: Option<Length>,
}

impl Length {
    fn read(text: &str) -> Option<Self> {
        match text.strip_suffix('%') {
            Some(number) => number.parse().ok().map(Self::Percent),
            None => text.strip_suffix("px").unwrap_or(text).parse().ok().map(Self::Pixels),
        }
    }

    fn of(self, whole: f32) -> f32 {
        match self {
            Self::Percent(percent) => whole * percent / 100.0,
            Self::Pixels(pixels) => pixels,
        }
    }
}

fn split(text: &str, separator: char) -> Vec<&str> {
    let (mut depth, mut start, mut parts) = (0, 0, Vec::new());
    for (index, letter) in text.char_indices() {
        match letter {
            '(' => depth += 1,
            ')' => depth -= 1,
            _ if letter == separator && depth == 0 => {
                parts.push(text[start..index].trim());
                start = index + letter.len_utf8();
            }
            _ => {}
        }
    }
    parts.push(text[start..].trim());
    parts.retain(|part| !part.is_empty());
    parts
}

fn stops(parts: &[&str]) -> Option<Vec<Stop>> {
    let mut stops = Vec::new();
    for part in parts {
        let words = split(part, ' ');
        let (first, places) = words.split_first()?;
        let color = color(first)?;
        if places.is_empty() {
            stops.push(Stop { color, at: None });
        }
        for place in places {
            stops.push(Stop { color, at: Some(Length::read(place)?) });
        }
    }
    (stops.len() > 1).then_some(stops)
}

fn direction(text: &str) -> Option<Direction> {
    if let Some(degrees) = text.strip_suffix("deg") {
        return degrees.trim().parse().ok().map(Direction::Degrees);
    }
    let sides: Vec<&str> = text.strip_prefix("to ")?.split_whitespace().collect();
    let has = |side: &str| f32::from(u8::from(sides.contains(&side)));
    let (right, down) = (has("right") - has("left"), has("bottom") - has("top"));
    match (right as i8, down as i8) {
        (0, 0) => None,
        (0, down) => Some(Direction::Degrees(if down > 0 { 180.0 } else { 0.0 })),
        (right, 0) => Some(Direction::Degrees(if right > 0 { 90.0 } else { 270.0 })),
        _ => Some(Direction::Corner { right, down }),
    }
}

fn linear(inner: &str, repeats: bool) -> Option<Fill> {
    let parts = split(inner, ',');
    let turned = direction(parts.first()?);
    let rest = if turned.is_some() { &parts[1..] } else { &parts[..] };
    Some(Fill::Linear { direction: turned.unwrap_or(Direction::Degrees(180.0)), stops: stops(rest)?, repeats })
}

fn place(word: &str) -> Option<Length> {
    match word {
        "center" => Some(Length::Percent(50.0)),
        "left" | "top" => Some(Length::Percent(0.0)),
        "right" | "bottom" => Some(Length::Percent(100.0)),
        _ => Length::read(word),
    }
}

fn radial(inner: &str) -> Option<Fill> {
    let parts = split(inner, ',');
    if let Some(stops) = stops(&parts) {
        return Some(Fill::Radial { center: (Length::Percent(50.0), Length::Percent(50.0)), circle: false, stops });
    }
    let (shape, at) = parts.first()?.split_once("at ").unwrap_or((parts.first()?, "center"));
    let places: Vec<Length> = at.split_whitespace().map(place).collect::<Option<_>>()?;
    let across = *places.first()?;
    let down = places.get(1).copied().unwrap_or(Length::Percent(50.0));
    let shape = shape.trim();
    let circle = match shape.trim_end_matches("farthest-corner").trim() {
        "circle" => true,
        "" | "ellipse" => false,
        _ => return None,
    };
    Some(Fill::Radial { center: (across, down), circle, stops: stops(&parts[1..])? })
}

pub fn read_fill(text: &str) -> Option<Fill> {
    let text = text.trim();
    if let Some(color) = color(text) {
        return Some(Fill::Solid(color));
    }
    let inner = |name: &str| text.strip_prefix(name)?.strip_suffix(')');
    if let Some(inner) = inner("linear-gradient(") {
        return linear(inner, false);
    }
    if let Some(inner) = inner("repeating-linear-gradient(") {
        return linear(inner, true);
    }
    if let Some(inner) = inner("radial-gradient(") {
        return radial(inner);
    }
    let url = text.strip_prefix("url(")?;
    let (source, rest) = url.split_once(')')?;
    matches!(rest.trim(), "center / cover no-repeat" | "center/cover no-repeat").then(|| Fill::Picture(source.trim_matches(['"', '\'']).to_owned()))
}

fn placed(stops: &[Stop], length: f32) -> Vec<(f32, Color)> {
    let mut at: Vec<Option<f32>> = stops.iter().map(|stop| stop.at.map(|at| at.of(length) / length)).collect();
    let last = at.len() - 1;
    at[0] = at[0].or(Some(0.0));
    at[last] = at[last].or(Some(1.0));
    let mut floor = f32::MIN;
    for place in at.iter_mut().flatten() {
        *place = place.max(floor);
        floor = *place;
    }
    let known: Vec<usize> = (0..at.len()).filter(|index| at[*index].is_some()).collect();
    for pair in known.windows(2) {
        let (from, to) = (at[pair[0]].unwrap_or(0.0), at[pair[1]].unwrap_or(1.0));
        let gap = (pair[1] - pair[0]) as f32;
        for (step, place) in at[pair[0]..pair[1]].iter_mut().enumerate().skip(1) {
            *place = Some(from + (to - from) * step as f32 / gap);
        }
    }
    at.into_iter().flatten().zip(stops.iter().map(|stop| stop.color)).collect()
}

fn skia_color(color: Color) -> tiny_skia::Color {
    tiny_skia::Color::from_rgba8(color.red, color.green, color.blue, color.alpha)
}

fn normalized(stops: &[(f32, Color)]) -> (f32, f32, Vec<GradientStop>) {
    let (from, to) = (stops[0].0, stops[stops.len() - 1].0);
    let span = (to - from).max(f32::EPSILON);
    (from, to, stops.iter().map(|(at, color)| GradientStop::new((at - from) / span, skia_color(*color))).collect())
}

fn axis(direction: Direction, area: Rect) -> (f32, f32, f32) {
    let radians = match direction {
        Direction::Degrees(degrees) => degrees.to_radians(),
        Direction::Corner { right, down } => (right * area.height).atan2(-down * area.width),
    };
    let (sin, cos) = radians.sin_cos();
    (sin, -cos, (area.width * sin).abs() + (area.height * cos).abs())
}

impl Fill {
    pub fn shader(&self, area: Rect) -> Option<Shader<'static>> {
        let middle = (area.x + area.width / 2.0, area.y + area.height / 2.0);
        match self {
            Self::Solid(color) => Some(Shader::SolidColor(skia_color(*color))),
            Self::Linear { direction, stops, repeats } => {
                let (across, down, length) = axis(*direction, area);
                let (from, to, stops) = normalized(&placed(stops, length));
                let point = |at: f32| Point::from_xy(middle.0 + across * length * (at - 0.5), middle.1 + down * length * (at - 0.5));
                let mode = if *repeats { SpreadMode::Repeat } else { SpreadMode::Pad };
                LinearGradient::new(point(from), point(to), stops, mode, Transform::identity())
            }
            Self::Radial { center, circle, stops } => {
                let (x, y) = (center.0.of(area.width), center.1.of(area.height));
                let (wide, high) = (x.max(area.width - x), y.max(area.height - y));
                let radius = if *circle { wide.hypot(high) } else { wide * std::f32::consts::SQRT_2 };
                let squash = if *circle { 1.0 } else { high / wide };
                let (_, to, stops) = normalized(&from_zero(placed(stops, radius)));
                let transform = Transform::from_scale(1.0, squash).post_translate(area.x + x, area.y + y);
                RadialGradient::new(Point::zero(), 0.0, Point::zero(), radius * to, stops, SpreadMode::Pad, transform)
            }
            Self::Picture(_) => None,
        }
    }
}

fn from_zero(mut stops: Vec<(f32, Color)>) -> Vec<(f32, Color)> {
    if stops[0].0 > 0.0 {
        stops.insert(0, (0.0, stops[0].1));
    }
    stops
}

pub fn paint_of(shader: Shader<'_>) -> Paint<'_> {
    Paint { shader, anti_alias: true, ..Paint::default() }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gradients_are_read_like_css() {
        let Some(Fill::Linear { direction, stops, repeats }) = read_fill("linear-gradient(135deg, #0072FF 0%, rgba(0, 198, 255, 0.5) 100%)") else { panic!() };
        assert_eq!((direction, stops.len(), repeats), (Direction::Degrees(135.0), 2, false));
        assert_eq!(stops[1].color, Color::rgb(0, 198, 255).with_alpha(128));
        let Some(Fill::Linear { stops, repeats, .. }) = read_fill("repeating-linear-gradient(45deg, #FFFFFF 0 14px, #F1F5F9 14px 28px)") else { panic!() };
        assert_eq!((stops.len(), repeats), (4, true));
        assert!(matches!(read_fill("radial-gradient(circle at 30% 20%, #FFFFFF 0%, #CBD5E1 100%)"), Some(Fill::Radial { circle: true, .. })));
        assert_eq!(read_fill("conic-gradient(red, blue)"), None);
        assert!(matches!(read_fill("url(\"data:image/png;base64,AA==\") center / cover no-repeat"), Some(Fill::Picture(_))));
    }

    #[test]
    fn stops_without_a_place_are_spread_evenly() {
        let Some(Fill::Linear { stops, .. }) = read_fill("linear-gradient(90deg,#F97316,#DB2777,#7C3AED)") else { panic!() };
        let places: Vec<f32> = placed(&stops, 100.0).into_iter().map(|(at, _)| at).collect();
        assert_eq!(places, [0.0, 0.5, 1.0]);
    }
}
