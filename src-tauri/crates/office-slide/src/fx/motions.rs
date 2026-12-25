use super::frame::{frame, Ease, Frame, Plan};
use std::f32::consts::{FRAC_PI_2, FRAC_PI_4, PI, TAU};

const SAMPLES: usize = 48;
const UNIT: f32 = 0.3;
const TURN: f32 = 0.9;
pub const CUSTOM_PATH: &str = "path-custom";
const CUSTOM_SHIFT: (f32, f32) = (20.0, 0.0);

type Point = (f32, f32);

fn along(points: &[Point], share: f32) -> Point {
    let lengths: Vec<f32> = points.windows(2).map(|pair| (pair[1].0 - pair[0].0).hypot(pair[1].1 - pair[0].1)).collect();
    let mut left = share.clamp(0.0, 1.0) * lengths.iter().sum::<f32>();
    for (pair, length) in points.windows(2).zip(&lengths) {
        if left <= *length && *length > 0.0 {
            let part = left / length;
            return (pair[0].0 + (pair[1].0 - pair[0].0) * part, pair[0].1 + (pair[1].1 - pair[0].1) * part);
        }
        left -= length;
    }
    points[points.len() - 1]
}

fn ring(count: usize, radius: impl Fn(usize) -> f32) -> Vec<Point> {
    let point = |index: usize| {
        let (sin, cos) = (index as f32 * TAU / count as f32 - FRAC_PI_2).sin_cos();
        (cos * radius(index), sin * radius(index))
    };
    (0..count).map(point).collect()
}

fn star(points: usize, inner: f32, outer: f32) -> Vec<Point> {
    ring(points * 2, |index| if index % 2 == 0 { outer } else { inner })
}

fn open_line(kind: &str) -> Option<&'static [Point]> {
    Some(match kind {
        "path-line-down" => &[(0.0, 0.0), (0.0, 1.0)],
        "path-line-up" => &[(0.0, 0.0), (0.0, -1.0)],
        "path-line-left" => &[(0.0, 0.0), (-1.0, 0.0)],
        "path-line-right" => &[(0.0, 0.0), (1.0, 0.0)],
        "path-diagonal-down-right" => &[(0.0, 0.0), (1.0, 1.0)],
        "path-diagonal-up-right" => &[(0.0, 0.0), (1.0, -1.0)],
        "path-zigzag" => &[(0.0, 0.0), (0.3, -0.4), (0.6, 0.0), (0.9, -0.4), (1.2, 0.0), (1.5, -0.4), (1.8, 0.0)],
        "path-stairs-down" => &[(0.0, 0.0), (0.3, 0.0), (0.3, 0.3), (0.6, 0.3), (0.6, 0.6), (0.9, 0.6), (0.9, 0.9), (1.2, 0.9)],
        "path-heartbeat" => &[(0.0, 0.0), (0.4, 0.0), (0.5, -0.5), (0.65, 0.5), (0.8, -0.25), (0.9, 0.0), (1.6, 0.0)],
        _ => return None,
    })
}

fn closed_line(kind: &str) -> Option<Vec<Point>> {
    Some(match kind {
        "path-square" => vec![(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)],
        "path-diamond" => vec![(0.0, -0.5), (0.6, 0.0), (0.0, 0.5), (-0.6, 0.0)],
        "path-triangle" => ring(3, |_| 0.6),
        "path-right-triangle" => vec![(0.0, 0.0), (0.0, 1.0), (1.0, 1.0)],
        "path-pentagon" => ring(5, |_| 0.5),
        "path-hexagon" => ring(6, |_| 0.5),
        "path-octagon" => ring(8, |_| 0.5),
        "path-parallelogram" => vec![(0.3, 0.0), (1.3, 0.0), (1.0, 0.7), (0.0, 0.7)],
        "path-trapezoid" => vec![(0.3, 0.0), (0.9, 0.0), (1.2, 0.7), (0.0, 0.7)],
        "path-star-4" => star(4, 0.22, 0.5),
        "path-star-5" => star(5, 0.22, 0.5),
        "path-star-6" => star(6, 0.28, 0.5),
        "path-star-8" => star(8, 0.32, 0.5),
        "path-pointy-star" => star(4, 0.1, 0.6),
        "path-plus" => {
            let (near, far) = (0.15, 0.5);
            vec![(-near, -far), (near, -far), (near, -near), (far, -near), (far, near), (near, near), (near, far), (-near, far), (-near, near), (-far, near), (-far, -near), (-near, -near)]
        }
        "path-inverted-square" => vec![(0.0, 0.0), (1.0, 0.0), (0.75, 0.5), (1.0, 1.0), (0.0, 1.0), (0.25, 0.5)],
        "path-inverted-triangle" => vec![(0.0, 0.0), (1.2, 0.0), (0.6, 1.0)],
        _ => return None,
    })
}

fn travel(kind: &str, t: f32) -> Option<Point> {
    let wave = |turns: f32| (t * TAU * turns).sin();
    let (arc, bend) = ((t * PI).sin() * 0.6, ((t * FRAC_PI_2).sin() * TURN, (1.0 - (t * FRAC_PI_2).cos()) * TURN));
    let hop = -(t * PI * 3.0).sin().abs() * 0.7 * (1.0 - t);
    Some(match kind {
        "path-arc" => (t * 1.2, -arc),
        "path-arc-down" => (t * 1.2, arc),
        "path-arc-left" => (-arc, t * 1.2),
        "path-arc-right" => (arc, t * 1.2),
        "path-turn" => bend,
        "path-turn-down" => (bend.1, bend.0),
        "path-turn-up" => (bend.1, -bend.0),
        "path-turn-up-right" => (bend.0, -bend.1),
        "path-bounce-left" => (-t * 1.6, hop),
        "path-bounce-right" => (t * 1.6, hop),
        "path-curvy-left" => (-t * 1.6, wave(1.5) * 0.3),
        "path-curvy-right" => (t * 1.6, wave(1.5) * 0.3),
        "path-decaying-wave" => (t * 1.8, wave(3.0) * 0.5 * (1.0 - t)),
        "path-sine-wave" => (t * 1.8, -wave(2.0) * 0.35),
        "path-wave" => (t * 1.8, -wave(1.0) * 0.4),
        "path-s-curve-1" => (wave(1.0) * 0.4, t * 1.2),
        "path-s-curve-2" => (t * 1.4, wave(1.0) * 0.4),
        "path-funnel" => (wave(3.0) * 0.7 * (1.0 - t), t * 1.2),
        "path-spring" => (wave(4.0) * 0.3, t * 1.2 - (1.0 - (t * TAU * 4.0).cos()) * 0.08),
        "path-loop-de-loop" => (t * 1.8 - wave(2.0) * 0.3, -(1.0 - (t * TAU * 2.0).cos()) * 0.3),
        "path-swoosh" => (t * 1.8, -(t * PI).sin() * 0.5 + wave(1.0) * 0.2),
        _ => return None,
    })
}

fn moon(t: f32) -> Point {
    let (is_outer, share) = (t < 0.5, (t / 0.5).fract());
    let share = if t >= 1.0 { 1.0 } else { share };
    let angle = if is_outer { share * PI - FRAC_PI_2 } else { FRAC_PI_2 - share * PI };
    (angle.cos() * if is_outer { 0.5 } else { 0.22 }, angle.sin() * 0.5)
}

fn round_ring(kind: &str, t: f32) -> Option<Point> {
    let a = t * TAU;
    let twice = (a * 2.0).cos();
    let (turn, radius, (across, down)) = match kind {
        "path-circle" => (0.0, 0.5, (1.0, 1.0)),
        "path-bean" => (0.0, 0.5 + 0.18 * twice + 0.1 * a.sin(), (1.2, 0.8)),
        "path-peanut" => (0.0, 0.45 + 0.2 * twice, (0.9, 1.3)),
        "path-curved-square" => (0.0, 0.5 / a.sin().abs().max(a.cos().abs()).sqrt(), (1.0, 1.0)),
        "path-curved-x" => (FRAC_PI_4, 0.25 + 0.4 * (a * 2.0).sin().abs(), (1.0, 1.0)),
        "path-buzz-saw" => (0.0, 0.45 + 0.08 * (t * 8.0).fract(), (1.0, 1.0)),
        _ => return None,
    };
    Some(((a + turn).sin() * radius * across, -(a + turn).cos() * radius * down))
}

fn round_trip(kind: &str, t: f32) -> Option<Point> {
    let a = t * TAU;
    let (sin, cos) = a.sin_cos();
    let coil = 0.7 * (1.0 - t);
    let (coil_sin, coil_cos) = (a * 2.5).sin_cos();
    Some(match kind {
        "path-spiral-left" => (-coil_sin * coil, -coil_cos * coil),
        "path-spiral-right" => (coil_sin * coil, -coil_cos * coil),
        "path-oval" => (sin * 0.8, -cos * 0.4),
        "path-heart" => (16.0 * sin.powi(3) / 30.0, -(13.0 * cos - 5.0 * (2.0 * a).cos() - 2.0 * (3.0 * a).cos() - (4.0 * a).cos()) / 30.0),
        "path-crescent-moon" => moon(t),
        "path-teardrop" => (sin * 0.4 * (a / 2.0).sin(), -cos * 0.6),
        "path-football" => (sin * 0.8, -sin * cos * 0.5 - cos * 0.2),
        "path-loop" => (sin * 0.8, (a * 2.0).sin() * 0.4),
        "path-vertical-figure-8" => ((a * 2.0).sin() * 0.4, sin * 0.8),
        "path-figure-8-four" => ((a * 2.0).sin() * 0.7, (a * 4.0).sin() * 0.35),
        "path-neutron" => ((a * 3.0).sin() * 0.6 * cos, -(a * 3.0).sin() * 0.6 * sin),
        _ => return round_ring(kind, t),
    })
}

fn point(kind: &str, share: f32) -> Option<Point> {
    if let Some(line) = open_line(kind) {
        return Some(along(line, share));
    }
    if let Some(mut line) = closed_line(kind) {
        let start = line[0];
        line.push(start);
        let (x, y) = along(&line, share);
        return Some((x - start.0, y - start.1));
    }
    travel(kind, share).or_else(|| {
        let ((x, y), start) = (round_trip(kind, share)?, round_trip(kind, 0.0)?);
        Some((x - start.0, y - start.1))
    })
}

pub fn motion(kind: &str, slide: (f32, f32), custom: Option<(f32, f32)>) -> Option<Plan> {
    if kind == CUSTOM_PATH {
        let (across, down) = custom.unwrap_or(CUSTOM_SHIFT);
        return Some(Plan::new(Ease::SMOOTH, [frame(), frame().shift(across / 100.0 * slide.0, down / 100.0 * slide.1)]).staying());
    }
    let unit = slide.1 * UNIT;
    let step = |step: usize| point(kind, step as f32 / SAMPLES as f32).map(|(x, y)| frame().shift(x * unit, y * unit));
    let frames: Vec<Frame> = (0..=SAMPLES).map(step).collect::<Option<_>>()?;
    Some(Plan::new(Ease::Linear, frames).staying())
}
