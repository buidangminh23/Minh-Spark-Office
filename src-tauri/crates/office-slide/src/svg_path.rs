use office_paint::tiny_skia::{Path, PathBuilder};
use std::f32::consts::{FRAC_PI_2, TAU};

struct Reader<'a> {
    text: &'a [u8],
    at: usize,
}

impl Reader<'_> {
    fn skip(&mut self) {
        while self.text.get(self.at).is_some_and(|byte| byte.is_ascii_whitespace() || *byte == b',') {
            self.at += 1;
        }
    }

    fn command(&mut self) -> Option<u8> {
        self.skip();
        let byte = *self.text.get(self.at)?;
        byte.is_ascii_alphabetic().then(|| self.at += 1).map(|()| byte)
    }

    fn has_number(&mut self) -> bool {
        self.skip();
        self.text.get(self.at).is_some_and(|byte| byte.is_ascii_digit() || b"+-.".contains(byte))
    }

    fn digits(&mut self) {
        while self.text.get(self.at).is_some_and(u8::is_ascii_digit) {
            self.at += 1;
        }
    }

    fn sign(&mut self) {
        if self.text.get(self.at).is_some_and(|byte| b"+-".contains(byte)) {
            self.at += 1;
        }
    }

    fn number(&mut self) -> Option<f32> {
        self.skip();
        let start = self.at;
        self.sign();
        self.digits();
        if self.text.get(self.at) == Some(&b'.') {
            self.at += 1;
            self.digits();
        }
        let exponent = self.text.get(self.at).is_some_and(|byte| b"eE".contains(byte)) && self.text.get(self.at + 1).is_some_and(|byte| byte.is_ascii_digit() || b"+-".contains(byte));
        if exponent {
            self.at += 1;
            self.sign();
            self.digits();
        }
        std::str::from_utf8(&self.text[start..self.at]).ok()?.parse().ok()
    }

    fn numbers<const COUNT: usize>(&mut self) -> Option<[f32; COUNT]> {
        let mut numbers = [0.0; COUNT];
        for number in &mut numbers {
            *number = self.number()?;
        }
        Some(numbers)
    }

    fn bit(&mut self) -> Option<bool> {
        self.skip();
        let bit = match self.text.get(self.at)? {
            b'0' => false,
            b'1' => true,
            _ => return None,
        };
        self.at += 1;
        Some(bit)
    }
}

#[derive(Default)]
struct Pen {
    path: PathBuilder,
    at: (f32, f32),
    start: (f32, f32),
    control: Option<(f32, f32)>,
    last: u8,
}

impl Pen {
    fn point(&self, relative: bool, x: f32, y: f32) -> (f32, f32) {
        if relative { (self.at.0 + x, self.at.1 + y) } else { (x, y) }
    }

    fn go(&mut self, lifted: bool, to: (f32, f32)) {
        if !lifted {
            return self.line(to);
        }
        self.path.move_to(to.0, to.1);
        (self.at, self.start) = (to, to);
    }

    fn line(&mut self, to: (f32, f32)) {
        self.path.line_to(to.0, to.1);
        self.at = to;
    }

    fn cubic(&mut self, one: (f32, f32), two: (f32, f32), to: (f32, f32)) {
        self.path.cubic_to(one.0, one.1, two.0, two.1, to.0, to.1);
        (self.control, self.at) = (Some(two), to);
    }

    fn quad(&mut self, one: (f32, f32), to: (f32, f32)) {
        self.path.quad_to(one.0, one.1, to.0, to.1);
        (self.control, self.at) = (Some(one), to);
    }

    fn mirrored(&self, after: &[u8]) -> (f32, f32) {
        match self.control.filter(|_| after.contains(&self.last)) {
            Some((x, y)) => (2.0 * self.at.0 - x, 2.0 * self.at.1 - y),
            None => self.at,
        }
    }

    fn step(&mut self, command: u8, reader: &mut Reader) -> Option<()> {
        let relative = command.is_ascii_lowercase();
        let kind = command.to_ascii_uppercase();
        match kind {
            b'M' | b'L' => {
                let [x, y] = reader.numbers()?;
                let to = self.point(relative, x, y);
                self.go(kind == b'M', to);
            }
            b'H' => {
                let x = reader.number()?;
                self.line((self.point(relative, x, 0.0).0, self.at.1));
            }
            b'V' => {
                let y = reader.number()?;
                self.line((self.at.0, self.point(relative, 0.0, y).1));
            }
            b'Z' => {
                self.path.close();
                self.at = self.start;
            }
            _ => self.curve(kind, relative, reader)?,
        }
        self.last = kind;
        Some(())
    }

    fn curve(&mut self, kind: u8, relative: bool, reader: &mut Reader) -> Option<()> {
        match kind {
            b'C' => {
                let [a, b, c, d, x, y] = reader.numbers()?;
                self.cubic(self.point(relative, a, b), self.point(relative, c, d), self.point(relative, x, y));
            }
            b'S' => {
                let [c, d, x, y] = reader.numbers()?;
                self.cubic(self.mirrored(b"CS"), self.point(relative, c, d), self.point(relative, x, y));
            }
            b'Q' => {
                let [a, b, x, y] = reader.numbers()?;
                self.quad(self.point(relative, a, b), self.point(relative, x, y));
            }
            b'T' => {
                let [x, y] = reader.numbers()?;
                self.quad(self.mirrored(b"QT"), self.point(relative, x, y));
            }
            b'A' => {
                let [wide, high, turn] = reader.numbers()?;
                let (large, sweep) = (reader.bit()?, reader.bit()?);
                let [x, y] = reader.numbers()?;
                self.arc((wide.abs(), high.abs()), turn.to_radians(), large, sweep, self.point(relative, x, y));
            }
            _ => return None,
        }
        Some(())
    }

    fn arc(&mut self, radii: (f32, f32), turn: f32, large: bool, sweep: bool, to: (f32, f32)) {
        if radii.0 == 0.0 || radii.1 == 0.0 || self.at == to {
            return self.line(to);
        }
        let (sin, cos) = turn.sin_cos();
        let half = ((self.at.0 - to.0) / 2.0, (self.at.1 - to.1) / 2.0);
        let (x, y) = (cos * half.0 + sin * half.1, cos * half.1 - sin * half.0);
        let grown = ((x / radii.0).powi(2) + (y / radii.1).powi(2)).sqrt().max(1.0);
        let (wide, high) = (radii.0 * grown, radii.1 * grown);
        let below = (wide * y).powi(2) + (high * x).powi(2);
        let reach = (((wide * high).powi(2) - below) / below).max(0.0).sqrt() * if large == sweep { -1.0 } else { 1.0 };
        let (inner_x, inner_y) = (reach * wide * y / high, -reach * high * x / wide);
        let center = (cos * inner_x - sin * inner_y + (self.at.0 + to.0) / 2.0, sin * inner_x + cos * inner_y + (self.at.1 + to.1) / 2.0);
        let from = ((y - inner_y) / high).atan2((x - inner_x) / wide);
        let turned = (((-y - inner_y) / high).atan2((-x - inner_x) / wide) - from).rem_euclid(TAU);
        let span = if sweep { turned } else { turned - TAU };
        self.round(&Ellipse { center, radii: (wide, high), sin, cos }, from, span);
        self.at = to;
    }

    fn round(&mut self, ellipse: &Ellipse, from: f32, span: f32) {
        let pieces = (span.abs() / FRAC_PI_2).ceil().max(1.0);
        let step = span / pieces;
        let bend = 4.0 / 3.0 * (step / 4.0).tan();
        for piece in 0..pieces as usize {
            let (a, b) = (from + step * piece as f32, from + step * (piece + 1) as f32);
            let one = ellipse.place(a.cos() - bend * a.sin(), a.sin() + bend * a.cos());
            let two = ellipse.place(b.cos() + bend * b.sin(), b.sin() - bend * b.cos());
            self.cubic(one, two, ellipse.place(b.cos(), b.sin()));
        }
    }
}

struct Ellipse {
    center: (f32, f32),
    radii: (f32, f32),
    sin: f32,
    cos: f32,
}

impl Ellipse {
    fn place(&self, across: f32, down: f32) -> (f32, f32) {
        let (x, y) = (self.radii.0 * across, self.radii.1 * down);
        (self.center.0 + self.cos * x - self.sin * y, self.center.1 + self.sin * x + self.cos * y)
    }
}

pub fn read_path(text: &str) -> Option<Path> {
    let mut reader = Reader { text: text.as_bytes(), at: 0 };
    let mut pen = Pen::default();
    while let Some(command) = reader.command() {
        let mut command = command;
        loop {
            pen.step(command, &mut reader)?;
            if command.eq_ignore_ascii_case(&b'Z') || !reader.has_number() {
                break;
            }
            command = match command {
                b'M' => b'L',
                b'm' => b'l',
                other => other,
            };
        }
    }
    pen.path.finish()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shapes::SHAPES;

    #[test]
    fn every_shape_of_the_gallery_has_a_drawable_outline() {
        for shape in SHAPES.iter().filter(|shape| shape.line.is_none()) {
            let bounds = read_path(shape.outline).unwrap_or_else(|| panic!("{}", shape.id)).bounds();
            assert!(bounds.left() > -60.0 && bounds.right() < 160.0 && bounds.width() > 10.0, "{} {bounds:?}", shape.id);
            assert!(shape.detail.is_none_or(|detail| read_path(detail).is_some()), "{}", shape.id);
        }
    }

    #[test]
    fn arcs_make_a_round_circle() {
        let bounds = read_path("M100 50A50 50 0 1 1 0 50A50 50 0 11100 50Z").unwrap().compute_tight_bounds().unwrap();
        for (found, wanted) in [(bounds.left(), 0.0), (bounds.top(), 0.0), (bounds.right(), 100.0), (bounds.bottom(), 100.0)] {
            assert!((found - wanted).abs() < 0.2, "{bounds:?}");
        }
    }

    #[test]
    fn a_broken_outline_is_refused() {
        assert!(read_path("M0 0L10").is_none());
        assert!(read_path("X").is_none());
    }
}
