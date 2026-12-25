use crate::js;
use std::collections::HashMap;
use std::f64::consts::{FRAC_PI_2, PI, TAU};

const RADIAN: f64 = PI / (180.0 * 60_000.0);
const FULL_TURN: f64 = 21_600_000.0;
const MAX_GUIDES: usize = 4000;
const FRACTIONS: [u32; 10] = [2, 3, 4, 5, 6, 8, 10, 12, 16, 32];
const ANGLES: [(&str, f64); 7] = [
    ("cd2", 10_800_000.0),
    ("cd4", 5_400_000.0),
    ("cd8", 2_700_000.0),
    ("3cd4", 16_200_000.0),
    ("3cd8", 8_100_000.0),
    ("5cd8", 13_500_000.0),
    ("7cd8", 18_900_000.0),
];

pub struct Guides {
    values: HashMap<String, f64>,
}

impl Guides {
    pub fn new(width: f64, height: f64) -> Self {
        let (short, long) = (width.min(height), width.max(height));
        let mut values: HashMap<String, f64> = [
            ("l", 0.0), ("t", 0.0), ("r", width), ("b", height), ("w", width), ("h", height),
            ("hc", width / 2.0), ("vc", height / 2.0), ("ss", short), ("ls", long),
        ].into_iter().chain(ANGLES).map(|(name, value)| (name.to_owned(), value)).collect();
        for part in FRACTIONS {
            for (name, size) in [("wd", width), ("hd", height), ("ssd", short)] {
                values.insert(format!("{name}{part}"), size / f64::from(part));
            }
        }
        Self { values }
    }

    pub fn value(&self, token: &str) -> f64 {
        js::to_number(token).unwrap_or_else(|| self.values.get(token).copied().unwrap_or(0.0))
    }

    pub fn define_all(&mut self, lines: &[String]) {
        for line in lines.iter().take(MAX_GUIDES) {
            self.define(line);
        }
    }

    fn define(&mut self, line: &str) {
        let mut parts = line.split(' ');
        let (name, operator) = (parts.next().unwrap_or_default(), parts.next().unwrap_or_default());
        let [x, y, z] = [(); 3].map(|()| parts.next().map_or(0.0, |token| self.value(token)));
        let result = formula(operator, [x, y, z]);
        self.set(name, if result.is_finite() { result } else { 0.0 });
    }

    pub fn set(&mut self, name: &str, value: f64) {
        self.values.insert(name.to_owned(), value);
    }
}

fn formula(operator: &str, [x, y, z]: [f64; 3]) -> f64 {
    match operator {
        "*/" if z != 0.0 => x * y / z,
        "+-" => x + y - z,
        "+/" if z != 0.0 => (x + y) / z,
        "?:" => if x > 0.0 { y } else { z },
        "abs" => x.abs(),
        "at2" => y.atan2(x) / RADIAN,
        "cat2" => x * z.atan2(y).cos(),
        "cos" => x * (y * RADIAN).cos(),
        "max" => x.max(y),
        "min" => x.min(y),
        "mod" => (x * x + y * y + z * z).sqrt(),
        "pin" => if y < x { x } else if y > z { z } else { y },
        "sat2" => x * z.atan2(y).sin(),
        "sin" => x * (y * RADIAN).sin(),
        "sqrt" => x.max(0.0).sqrt(),
        "tan" => x * (y * RADIAN).tan(),
        "val" => x,
        _ => 0.0,
    }
}

pub struct Arc {
    pub radius: [f64; 2],
    pub start: f64,
    pub sweep: f64,
}

fn ellipse_parameter(angle: f64, [rx, ry]: [f64; 2]) -> f64 {
    let turns = js::round(angle / TAU);
    let local = angle - turns * TAU;
    (rx * local.sin()).atan2(ry * local.cos()) + turns * TAU
}

pub fn arc_curves([x, y]: [f64; 2], arc: &Arc) -> Vec<[f64; 6]> {
    let [rx, ry] = arc.radius;
    let first = ellipse_parameter(arc.start * RADIAN, arc.radius);
    let span = arc.sweep.clamp(-FULL_TURN, FULL_TURN);
    let total = if span.abs() == FULL_TURN { span * RADIAN } else { ellipse_parameter((arc.start + span) * RADIAN, arc.radius) - first };
    if total == 0.0 || !total.is_finite() {
        return Vec::new();
    }
    let (cx, cy) = (x - rx * first.cos(), y - ry * first.sin());
    let pieces = (total.abs() / FRAC_PI_2 - 1e-9).ceil().max(1.0);
    let step = total / pieces;
    let k = 4.0 / 3.0 * (step / 4.0).tan();
    (0..pieces as usize).map(|index| {
        let from = first + step * index as f64;
        let to = from + step;
        [
            cx + rx * (from.cos() - k * from.sin()),
            cy + ry * (from.sin() + k * from.cos()),
            cx + rx * (to.cos() + k * to.sin()),
            cy + ry * (to.sin() - k * to.cos()),
            cx + rx * to.cos(),
            cy + ry * to.sin(),
        ]
    }).collect()
}
