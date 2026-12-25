use crate::doc::drawing::escaped;
use std::f64::consts::PI;
use std::fmt::Write;

const FONT: &str = "Segoe UI, Arial, sans-serif";
pub(super) const DROP: f64 = 0.35;
pub(super) const TEXT: &str = "#1e2430";
pub(super) const MUTED: &str = "#6b7385";
pub(super) const WHITE: &str = "#ffffff";

pub(super) type Point = (f64, f64);

#[derive(Clone, Copy)]
pub(super) enum Side {
    Start,
    Middle,
    End,
}

#[derive(Clone, Copy)]
pub(super) struct Words<'a> {
    pub side: Side,
    pub size: f64,
    pub ink: &'a str,
    pub weight: u32,
}

pub(super) const fn words(side: Side, size: f64, ink: &str, weight: u32) -> Words<'_> {
    Words { side, size, ink, weight }
}

#[derive(Default)]
pub(super) struct Board {
    pub body: String,
}

pub(super) fn round(value: f64) -> f64 {
    if value.is_finite() { (value * 100.0).round() / 100.0 } else { 0.0 }
}

pub(super) fn polar(center: Point, radius: f64, angle: f64) -> Point {
    (center.0 + radius * angle.cos(), center.1 + radius * angle.sin())
}

pub(super) fn track(points: &[Point]) -> String {
    let mut path = String::new();
    for (index, (x, y)) in points.iter().enumerate() {
        write!(path, "{}{} {} ", if index == 0 { 'M' } else { 'L' }, round(*x), round(*y)).unwrap_or_default();
    }
    path
}

pub(super) fn closed(points: &[Point]) -> String {
    track(points) + "Z"
}

pub(super) fn smooth(points: &[Point]) -> String {
    let mut path = track(&points[..points.len().min(1)]);
    for index in 1..points.len() {
        let (before, from, to, after) = (points[index.saturating_sub(2)], points[index - 1], points[index], points[(index + 1).min(points.len() - 1)]);
        let near = (from.0 + (to.0 - before.0) / 6.0, from.1 + (to.1 - before.1) / 6.0);
        let far = (to.0 - (after.0 - from.0) / 6.0, to.1 - (after.1 - from.1) / 6.0);
        write!(path, "C{} {} {} {} {} {} ", round(near.0), round(near.1), round(far.0), round(far.1), round(to.0), round(to.1)).unwrap_or_default();
    }
    path
}

pub(super) fn sector(center: Point, (inner, outer): (f64, f64), (start, sweep): (f64, f64)) -> String {
    let sweep = sweep.clamp(0.0, PI * 2.0);
    let mut path = track(&[polar(center, outer, start)]);
    let mut arc = |radius: f64, angle: f64, turn: u8| {
        let (x, y) = polar(center, radius, angle);
        write!(path, "A{0} {0} 0 0 {turn} {1} {2} ", round(radius), round(x), round(y)).unwrap_or_default();
    };
    arc(outer, start + sweep / 2.0, 1);
    arc(outer, start + sweep, 1);
    let (x, y) = polar(center, inner, start + sweep);
    write!(path, "L{} {} ", round(x), round(y)).unwrap_or_default();
    if inner > 0.0 {
        for (angle, radius) in [(start + sweep / 2.0, inner), (start, inner)] {
            let (x, y) = polar(center, radius, angle);
            write!(path, "A{0} {0} 0 0 0 {1} {2} ", round(radius), round(x), round(y)).unwrap_or_default();
        }
    }
    path + "Z"
}

impl Board {
    fn put(&mut self, tag: &str) {
        self.body.push_str(tag);
    }

    pub fn fill(&mut self, path: &str, color: &str, alpha: f64) {
        self.put(&format!(r#"<path d="{path}" fill="{color}" fill-opacity="{alpha}"/>"#));
    }

    pub fn line(&mut self, path: &str, color: &str, width: f64) {
        self.put(&format!(r#"<path d="{path}" fill="none" stroke="{color}" stroke-width="{width}"/>"#));
    }

    pub fn dashes(&mut self, path: &str, color: &str) {
        self.put(&format!(r#"<path d="{path}" fill="none" stroke="{color}" stroke-dasharray="3 3"/>"#));
    }

    pub fn piece(&mut self, path: &str, color: &str) {
        self.put(&format!(r#"<path d="{path}" fill="{color}" stroke="{WHITE}" stroke-width="2"/>"#));
    }

    pub fn block(&mut self, [x, y, width, height]: [f64; 4], color: &str) {
        self.put(&format!(r#"<rect x="{}" y="{}" width="{}" height="{}" fill="{color}"/>"#, round(x), round(y), round(width.max(0.0)), round(height.max(0.0))));
    }

    pub fn dot(&mut self, (x, y): Point, radius: f64, color: &str) {
        self.put(&format!(r#"<circle cx="{}" cy="{}" r="{}" fill="{color}"/>"#, round(x), round(y), round(radius)));
    }

    pub fn ring(&mut self, (x, y): Point, radius: f64, (fill, stroke, width): (&str, &str, f64)) {
        self.put(&format!(r#"<circle cx="{}" cy="{}" r="{}" fill="{fill}" stroke="{stroke}" stroke-width="{width}"/>"#, round(x), round(y), round(radius)));
    }

    pub fn write(&mut self, text: &str, (x, y): Point, look: Words) {
        let side = match look.side {
            Side::Start => "start",
            Side::Middle => "middle",
            Side::End => "end",
        };
        let Words { size, ink, weight, .. } = look;
        self.put(&format!(r#"<text x="{}" y="{}" text-anchor="{side}" font-family="{FONT}" font-size="{size}" font-weight="{weight}" fill="{ink}">{}</text>"#, round(x), round(y + size * DROP), escaped(text)));
    }
}
