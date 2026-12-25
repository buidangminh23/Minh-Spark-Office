use crate::board::{polyline, round_stroke};
use crate::color::css;
use crate::document::{Document, SLIDE_HEIGHT};
use crate::element::ElementId;
use crate::elements::{placed, put_frame};
use crate::error::SlideError;
use office_paint::tiny_skia::Transform;
use office_paint::{Color, Surface};

const MOST_POINTS: usize = 20_000;
const SMALLEST_SIDE: f64 = 2.0;
const TENTHS: f64 = 10.0;
const DOT: f32 = 0.05;

#[derive(Clone, Debug, PartialEq)]
pub struct Ink {
    pub points: Vec<(f32, f32)>,
    pub color: Color,
    pub width: f32,
}

fn is_near((ax, ay): (f32, f32), (bx, by): (f32, f32), radius: f32) -> bool {
    (ax - bx).hypot(ay - by) < radius
}

impl Ink {
    pub fn new(color: Color, width: f32) -> Self {
        Self { points: Vec::new(), color, width }
    }

    pub fn reach(&mut self, (x, y): (f32, f32), step: f32) {
        let (from_x, from_y) = self.points.last().copied().unwrap_or((x, y));
        let count = ((x - from_x).hypot(y - from_y) / step).ceil().max(1.0) as usize;
        for index in 1..=count.min(MOST_POINTS.saturating_sub(self.points.len())) {
            let share = index as f32 / count as f32;
            self.points.push((from_x + (x - from_x) * share, from_y + (y - from_y) * share));
        }
    }

    pub fn erased(self, at: (f32, f32), radius: f32) -> Vec<Self> {
        if !self.points.iter().any(|point| is_near(*point, at, radius)) {
            return vec![self];
        }
        let parts = self.points.split(|point| is_near(*point, at, radius)).filter(|part| !part.is_empty());
        parts.map(|part| Self { points: part.to_vec(), ..self }).collect()
    }

    pub fn paint(&self, surface: &mut Surface, (left, top): (f32, f32), zoom: f32) {
        let mut points: Vec<(f32, f32)> = self.points.iter().map(|(x, y)| (left + x * zoom, top + y * zoom)).collect();
        if let [(x, y)] = points[..] {
            points.push((x + DOT, y));
        }
        if let Some(path) = polyline(&points) {
            surface.stroke_path(&path, Transform::identity(), &round_stroke(self.width * zoom), self.color);
        }
    }
}

impl Document {
    pub fn add_ink(&mut self, slide: usize, ink: &Ink) -> Result<ElementId, SlideError> {
        let width = f64::from(self.aspect().width());
        let points: Vec<(f64, f64)> = ink.points.iter().map(|(x, y)| (f64::from(*x) / width * 100.0, f64::from(*y) / f64::from(SLIDE_HEIGHT) * 100.0)).collect();
        let span = |numbers: &mut dyn Iterator<Item = f64>| numbers.fold((f64::INFINITY, f64::NEG_INFINITY), |(low, high), number| (low.min(number), high.max(number)));
        let (left, right) = span(&mut points.iter().map(|point| point.0));
        let (top, bottom) = span(&mut points.iter().map(|point| point.1));
        if points.is_empty() {
            return Err(SlideError::NoElement);
        }
        let size = ((right - left).max(SMALLEST_SIDE), (bottom - top).max(SMALLEST_SIDE));
        let share = |at: f64, from: f64, side: f64| ((at - from) / side * 100.0 * TENTHS).round() / TENTHS;
        let numbers: Vec<f64> = points.iter().flat_map(|(x, y)| [share(*x, left, size.0), share(*y, top, size.1)]).collect();
        let mut fields = placed("el-ink", "ink")?;
        put_frame(&mut fields, [left, top, size.0, size.1])?;
        fields.set("inkPoints", &numbers)?;
        fields.set("inkColor", &css(ink.color))?;
        fields.set_number("inkWidth", f64::from(ink.width))?;
        self.add(slide, fields)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::paint_tests::slide;
    use crate::samples::{deck, open, text_of};

    #[test]
    fn a_drawn_line_is_kept_painted_and_saved() {
        let mut document = deck();
        let index = document.slide_count() - 1;
        let mut ink = Ink::new(Color::rgb(255, 0, 255), 8.0);
        [(100.0, 100.0), (300.0, 100.0), (300.0, 300.0)].into_iter().for_each(|point| ink.reach(point, f32::INFINITY));
        let id = document.add_ink(index, &ink).unwrap();
        let again = open(&text_of(&document));
        let element = again.element(index, &id).unwrap();
        assert_eq!(element.fields.get::<Vec<f64>>("inkPoints").unwrap(), [0.0, 0.0, 100.0, 0.0, 100.0, 100.0]);
        assert_eq!(slide(&again, index, 960, 540).at(200, 100), [255, 0, 255]);
        document.undo();
        assert!(document.element(index, &id).is_err());
    }

    #[test]
    fn the_eraser_cuts_a_line_in_two() {
        let mut ink = Ink::new(Color::BLACK, 3.0);
        [(0.0, 0.0), (100.0, 0.0)].into_iter().for_each(|point| ink.reach(point, 2.0));
        let parts = ink.erased((50.0, 0.0), 10.0);
        assert_eq!(parts.len(), 2);
        assert!(parts[0].points.iter().all(|(x, _)| *x <= 40.0) && parts[1].points.iter().all(|(x, _)| *x >= 60.0));
    }
}
