use crate::js;
use std::f64::consts::{FRAC_PI_2, FRAC_PI_4, PI, TAU};

type Point = [f64; 2];
type Curve = fn(f64) -> Point;

const SAMPLES: usize = 48;
const SPACE: f64 = 100_000.0;
const UNIT: f64 = SPACE * 0.3;
const DIGITS: f64 = 100_000.0;

enum Path {
    Line(&'static [Point]),
    Closed(&'static [Point]),
    Polygon { sides: usize, radius: f64 },
    Star { points: usize, inner: f64, outer: f64 },
    Curve(Curve),
}

const fn star(points: usize, inner: f64, outer: f64) -> Path {
    Path::Star { points, inner, outer }
}

const PLUS: [Point; 12] = [
    [-0.15, -0.5],
    [0.15, -0.5],
    [0.15, -0.15],
    [0.5, -0.15],
    [0.5, 0.15],
    [0.15, 0.15],
    [0.15, 0.5],
    [-0.15, 0.5],
    [-0.15, 0.15],
    [-0.5, 0.15],
    [-0.5, -0.15],
    [-0.15, -0.15],
];

const PATHS: [(&str, Path); 64] = [
    ("path-line-down", Path::Line(&[[0.0, 0.0], [0.0, 1.0]])),
    ("path-line-up", Path::Line(&[[0.0, 0.0], [0.0, -1.0]])),
    ("path-line-left", Path::Line(&[[0.0, 0.0], [-1.0, 0.0]])),
    ("path-line-right", Path::Line(&[[0.0, 0.0], [1.0, 0.0]])),
    ("path-diagonal-down-right", Path::Line(&[[0.0, 0.0], [1.0, 1.0]])),
    ("path-diagonal-up-right", Path::Line(&[[0.0, 0.0], [1.0, -1.0]])),
    ("path-arc", Path::Curve(|t| [t * 1.2, -(t * PI).sin() * 0.6])),
    ("path-arc-down", Path::Curve(|t| [t * 1.2, (t * PI).sin() * 0.6])),
    ("path-arc-left", Path::Curve(|t| [-(t * PI).sin() * 0.6, t * 1.2])),
    ("path-arc-right", Path::Curve(|t| [(t * PI).sin() * 0.6, t * 1.2])),
    ("path-turn", Path::Curve(|t| [(t * FRAC_PI_2).sin() * 0.9, (1.0 - (t * FRAC_PI_2).cos()) * 0.9])),
    ("path-turn-down", Path::Curve(|t| [(1.0 - (t * FRAC_PI_2).cos()) * 0.9, (t * FRAC_PI_2).sin() * 0.9])),
    ("path-turn-up", Path::Curve(|t| [(1.0 - (t * FRAC_PI_2).cos()) * 0.9, -(t * FRAC_PI_2).sin() * 0.9])),
    ("path-turn-up-right", Path::Curve(|t| [(t * FRAC_PI_2).sin() * 0.9, -(1.0 - (t * FRAC_PI_2).cos()) * 0.9])),
    ("path-bounce-left", Path::Curve(|t| [-t * 1.6, bounce(t)])),
    ("path-bounce-right", Path::Curve(|t| [t * 1.6, bounce(t)])),
    ("path-curvy-left", Path::Curve(|t| [-t * 1.6, (t * TAU * 1.5).sin() * 0.3])),
    ("path-curvy-right", Path::Curve(|t| [t * 1.6, (t * TAU * 1.5).sin() * 0.3])),
    ("path-decaying-wave", Path::Curve(|t| [t * 1.8, (t * TAU * 3.0).sin() * 0.5 * (1.0 - t)])),
    ("path-sine-wave", Path::Curve(|t| [t * 1.8, -(t * TAU * 2.0).sin() * 0.35])),
    ("path-wave", Path::Curve(|t| [t * 1.8, -(t * TAU).sin() * 0.4])),
    ("path-s-curve-1", Path::Curve(|t| [(t * TAU).sin() * 0.4, t * 1.2])),
    ("path-s-curve-2", Path::Curve(|t| [t * 1.4, (t * TAU).sin() * 0.4])),
    ("path-zigzag", Path::Line(&[[0.0, 0.0], [0.3, -0.4], [0.6, 0.0], [0.9, -0.4], [1.2, 0.0], [1.5, -0.4], [1.8, 0.0]])),
    ("path-stairs-down", Path::Line(&[[0.0, 0.0], [0.3, 0.0], [0.3, 0.3], [0.6, 0.3], [0.6, 0.6], [0.9, 0.6], [0.9, 0.9], [1.2, 0.9]])),
    ("path-heartbeat", Path::Line(&[[0.0, 0.0], [0.4, 0.0], [0.5, -0.5], [0.65, 0.5], [0.8, -0.25], [0.9, 0.0], [1.6, 0.0]])),
    ("path-funnel", Path::Curve(|t| [(t * TAU * 3.0).sin() * 0.7 * (1.0 - t), t * 1.2])),
    ("path-spring", Path::Curve(|t| [(t * TAU * 4.0).sin() * 0.3, t * 1.2 - (1.0 - (t * TAU * 4.0).cos()) * 0.08])),
    ("path-spiral-left", Path::Curve(|t| [-(t * TAU * 2.5).sin() * 0.7 * (1.0 - t), -(t * TAU * 2.5).cos() * 0.7 * (1.0 - t)])),
    ("path-spiral-right", Path::Curve(|t| [(t * TAU * 2.5).sin() * 0.7 * (1.0 - t), -(t * TAU * 2.5).cos() * 0.7 * (1.0 - t)])),
    ("path-circle", Path::Curve(|t| [(t * TAU).sin() * 0.5, -(t * TAU).cos() * 0.5])),
    ("path-oval", Path::Curve(|t| [(t * TAU).sin() * 0.8, -(t * TAU).cos() * 0.4])),
    ("path-square", Path::Closed(&[[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]])),
    ("path-diamond", Path::Closed(&[[0.0, -0.5], [0.6, 0.0], [0.0, 0.5], [-0.6, 0.0]])),
    ("path-triangle", Path::Polygon { sides: 3, radius: 0.6 }),
    ("path-right-triangle", Path::Closed(&[[0.0, 0.0], [0.0, 1.0], [1.0, 1.0]])),
    ("path-pentagon", Path::Polygon { sides: 5, radius: 0.5 }),
    ("path-hexagon", Path::Polygon { sides: 6, radius: 0.5 }),
    ("path-octagon", Path::Polygon { sides: 8, radius: 0.5 }),
    ("path-parallelogram", Path::Closed(&[[0.3, 0.0], [1.3, 0.0], [1.0, 0.7], [0.0, 0.7]])),
    ("path-trapezoid", Path::Closed(&[[0.3, 0.0], [0.9, 0.0], [1.2, 0.7], [0.0, 0.7]])),
    ("path-star-4", star(4, 0.22, 0.5)),
    ("path-star-5", star(5, 0.22, 0.5)),
    ("path-star-6", star(6, 0.28, 0.5)),
    ("path-star-8", star(8, 0.32, 0.5)),
    ("path-heart", Path::Curve(heart)),
    ("path-crescent-moon", Path::Curve(moon)),
    ("path-teardrop", Path::Curve(|t| [(t * TAU).sin() * 0.4 * (t * PI).sin(), -(t * TAU).cos() * 0.6])),
    ("path-football", Path::Curve(|t| [(t * TAU).sin() * 0.8, -(t * TAU).sin() * (t * TAU).cos() * 0.5 - (t * TAU).cos() * 0.2])),
    ("path-loop", Path::Curve(|t| [(t * TAU).sin() * 0.8, (t * TAU * 2.0).sin() * 0.4])),
    ("path-vertical-figure-8", Path::Curve(|t| [(t * TAU * 2.0).sin() * 0.4, (t * TAU).sin() * 0.8])),
    ("path-figure-8-four", Path::Curve(|t| [(t * TAU * 2.0).sin() * 0.7, (t * TAU * 4.0).sin() * 0.35])),
    ("path-loop-de-loop", Path::Curve(|t| [t * 1.8 - (t * TAU * 2.0).sin() * 0.3, -(1.0 - (t * TAU * 2.0).cos()) * 0.3])),
    ("path-bean", Path::Curve(|t| polar(t, 0.5 + 0.18 * (t * TAU * 2.0).cos() + 0.1 * (t * TAU).sin(), [1.2, 0.8]))),
    ("path-peanut", Path::Curve(|t| polar(t, 0.45 + 0.2 * (t * TAU * 2.0).cos(), [0.9, 1.3]))),
    ("path-curved-square", Path::Curve(|t| polar(t, 0.5 / (t * TAU).sin().abs().max((t * TAU).cos().abs()).sqrt(), [1.0, 1.0]))),
    ("path-curved-x", Path::Curve(curved_x)),
    ("path-plus", Path::Closed(&PLUS)),
    ("path-pointy-star", star(4, 0.1, 0.6)),
    ("path-neutron", Path::Curve(|t| [(t * TAU * 3.0).sin() * 0.6 * (t * TAU).cos(), -(t * TAU * 3.0).sin() * 0.6 * (t * TAU).sin()])),
    ("path-buzz-saw", Path::Curve(|t| polar(t, 0.45 + 0.08 * (t * 8.0 % 1.0), [1.0, 1.0]))),
    ("path-swoosh", Path::Curve(|t| [t * 1.8, -(t * PI).sin() * 0.5 + (t * TAU).sin() * 0.2])),
    ("path-inverted-square", Path::Closed(&[[0.0, 0.0], [1.0, 0.0], [0.75, 0.5], [1.0, 1.0], [0.0, 1.0], [0.25, 0.5]])),
    ("path-inverted-triangle", Path::Closed(&[[0.0, 0.0], [1.2, 0.0], [0.6, 1.0]])),
];

pub const PRESETS: [(&str, u32); 21] = [
    ("path-circle", 1),
    ("path-right-triangle", 2),
    ("path-diamond", 3),
    ("path-hexagon", 4),
    ("path-star-5", 5),
    ("path-crescent-moon", 6),
    ("path-square", 7),
    ("path-trapezoid", 8),
    ("path-heart", 9),
    ("path-octagon", 10),
    ("path-star-6", 11),
    ("path-football", 12),
    ("path-triangle", 13),
    ("path-parallelogram", 14),
    ("path-pentagon", 15),
    ("path-star-4", 16),
    ("path-star-8", 17),
    ("path-line-left", 35),
    ("path-line-down", 42),
    ("path-line-right", 63),
    ("path-line-up", 64),
];

fn bounce(t: f64) -> f64 {
    -(t * PI * 3.0).sin().abs() * 0.7 * (1.0 - t)
}

fn polar(t: f64, radius: f64, [wide, tall]: Point) -> Point {
    [(t * TAU).sin() * radius * wide, -(t * TAU).cos() * radius * tall]
}

fn heart(t: f64) -> Point {
    let angle = t * TAU;
    [16.0 * angle.sin().powi(3) / 30.0, -(13.0 * angle.cos() - 5.0 * (2.0 * angle).cos() - 2.0 * (3.0 * angle).cos() - (4.0 * angle).cos()) / 30.0]
}

fn moon(t: f64) -> Point {
    let outer = t < 0.5;
    let progress = if outer { t / 0.5 } else { (t - 0.5) / 0.5 };
    let angle = if outer { -FRAC_PI_2 + progress * PI } else { FRAC_PI_2 - progress * PI };
    [angle.cos() * if outer { 0.5 } else { 0.22 }, angle.sin() * 0.5]
}

fn curved_x(t: f64) -> Point {
    let radius = 0.25 + 0.4 * (t * TAU * 2.0).sin().abs();
    [(t * TAU + FRAC_PI_4).sin() * radius, -(t * TAU + FRAC_PI_4).cos() * radius]
}

fn wheel(count: usize, radius: impl Fn(usize) -> f64) -> Vec<Point> {
    (0..count).map(|index| {
        let angle = -FRAC_PI_2 + index as f64 * TAU / count as f64;
        [angle.cos() * radius(index), angle.sin() * radius(index)]
    }).collect()
}

fn along(points: &[Point], t: f64) -> Point {
    let lengths: Vec<f64> = points.windows(2).map(|pair| (pair[1][0] - pair[0][0]).hypot(pair[1][1] - pair[0][1])).collect();
    let mut remaining = t * lengths.iter().sum::<f64>();
    for (index, length) in lengths.iter().enumerate() {
        if remaining <= *length || index + 1 == lengths.len() {
            let ratio = (remaining / length).min(1.0);
            let [from, to] = [points[index], points[index + 1]];
            return [from[0] + (to[0] - from[0]) * ratio, from[1] + (to[1] - from[1]) * ratio];
        }
        remaining -= length;
    }
    points[0]
}

fn sampled(path: &Path) -> Vec<Point> {
    let closed = |points: &[Point]| {
        let mut points = points.to_vec();
        points.push(points[0]);
        points
    };
    let line = |points: &[Point]| (0..=SAMPLES).map(|step| along(points, step as f64 / SAMPLES as f64)).collect::<Vec<_>>();
    let points = match path {
        Path::Line(points) => line(points),
        Path::Closed(points) => line(&closed(points)),
        Path::Polygon { sides, radius } => line(&closed(&wheel(*sides, |_| *radius))),
        Path::Star { points, inner, outer } => line(&closed(&wheel(points * 2, |index| if index % 2 == 0 { *outer } else { *inner }))),
        Path::Curve(curve) => (0..=SAMPLES).map(|step| curve(step as f64 / SAMPLES as f64)).collect(),
    };
    let start = points[0];
    points.iter().map(|point| [point[0] - start[0], point[1] - start[1]]).collect()
}

fn points(kind: &str, ratio: f64) -> Option<Vec<Point>> {
    let (_, path) = PATHS.iter().find(|(name, _)| *name == kind)?;
    let place = |value: f64, whole: f64| js::round_to(js::round_to(value * UNIT, 100.0) / whole, DIGITS);
    Some(sampled(path).iter().map(|point| [place(point[0], SPACE * ratio), place(point[1], SPACE)]).collect())
}

fn written(points: &[Point]) -> String {
    let at = |point: &Point| format!("{} {}", js::text_of(point[0]), js::text_of(point[1]));
    let lines: Vec<String> = points[1..].iter().map(|point| format!("L {}", at(point))).collect();
    format!("M {} {} E", at(&points[0]), lines.join(" "))
}

pub fn value(kind: &str, custom: Option<Point>, ratio: f64) -> Option<String> {
    if kind == "path-custom" {
        let [dx, dy] = custom.unwrap_or([20.0, 0.0]);
        return Some(written(&[[0.0, 0.0], [js::round_to(dx / 100.0, DIGITS), js::round_to(dy / 100.0, DIGITS)]]));
    }
    points(kind, ratio).map(|points| written(&points))
}

pub fn named(path: &str, ratio: f64) -> Option<&'static str> {
    const NEAR: f64 = 0.000_03;
    let body = path.strip_prefix("M ")?.strip_suffix(" E")?;
    let numbers: Vec<f64> = body.split(' ').filter(|part| *part != "L").map(|part| part.parse().ok()).collect::<Option<_>>()?;
    if numbers.len() != (SAMPLES + 1) * 2 {
        return None;
    }
    let same = |points: Vec<Point>| points.iter().flatten().zip(&numbers).all(|(own, read)| (own - read).abs() < NEAR);
    PATHS.iter().map(|(name, _)| *name).find(|name| points(name, ratio).is_some_and(same))
}

fn numbers(text: &str) -> Vec<f64> {
    let mut found = Vec::new();
    let bytes = text.as_bytes();
    let mut index = 0;
    while index < bytes.len() {
        let start = index;
        index += usize::from(bytes[index] == b'-');
        let mut dotted = false;
        while index < bytes.len() && (bytes[index].is_ascii_digit() || (bytes[index] == b'.' && !dotted)) {
            dotted |= bytes[index] == b'.';
            index += 1;
        }
        match text.get(start..index).and_then(|part| part.parse().ok()) {
            Some(number) => found.push(number),
            None => index = index.max(start + 1),
        }
    }
    found
}

pub fn end(path: &str) -> Option<Point> {
    let (mut place, mut moved) = ([0.0, 0.0], false);
    let mut rest = path;
    while let Some(at) = rest.find(|character: char| character.is_ascii_alphabetic()) {
        let command = rest.as_bytes()[at];
        rest = &rest[at + 1..];
        let until = rest.find(|character: char| character.is_ascii_alphabetic()).unwrap_or(rest.len());
        let step = match command.to_ascii_lowercase() {
            b'c' => 6,
            b'm' | b'l' => 2,
            _ => continue,
        };
        for chunk in numbers(&rest[..until]).chunks_exact(step) {
            let own = if command.is_ascii_lowercase() { place } else { [0.0, 0.0] };
            place = [chunk[step - 2] + own[0], chunk[step - 1] + own[1]];
            moved = true;
        }
    }
    moved.then_some(place)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn motion_paths_are_recognised_after_writing() {
        for (name, _) in &PATHS {
            let path = value(name, None, 16.0 / 9.0).expect("path");
            assert_eq!(named(&path, 16.0 / 9.0), Some(*name));
        }
        assert_eq!(value("path-custom", Some([25.0, -10.0]), 1.0).as_deref(), Some("M 0 0 L 0.25 -0.1 E"));
        assert_eq!(end("m 0 0 c 1 1 2 2 .5 -.25 l 1,1"), Some([1.5, 0.75]));
    }
}
