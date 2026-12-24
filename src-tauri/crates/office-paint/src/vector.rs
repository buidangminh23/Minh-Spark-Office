use crate::surface::Surface;
use tiny_skia::{FillRule, Paint, Path, Stroke, Transform};

impl Surface<'_> {
    pub fn paint_path(&mut self, path: &Path, transform: Transform, paint: &Paint, rule: FillRule) {
        self.with_vector(|pixmap, scale| pixmap.fill_path(path, paint, rule, transform.post_scale(scale, scale), None));
    }

    pub fn paint_stroke(&mut self, path: &Path, transform: Transform, stroke: &Stroke, paint: &Paint) {
        self.with_vector(|pixmap, scale| pixmap.stroke_path(path, paint, stroke, transform.post_scale(scale, scale), None));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tiny_skia::{Color, GradientStop, LinearGradient, PathBuilder, Point, Rect, SpreadMode};

    #[test]
    fn a_gradient_leaves_an_even_odd_hole() {
        let mut path = PathBuilder::from_rect(Rect::from_xywh(0.0, 0.0, 20.0, 20.0).unwrap());
        path = {
            let mut builder = PathBuilder::new();
            builder.push_path(&path);
            builder.push_rect(Rect::from_xywh(5.0, 5.0, 10.0, 10.0).unwrap());
            builder.finish().unwrap()
        };
        let stops = vec![GradientStop::new(0.0, Color::BLACK), GradientStop::new(1.0, Color::from_rgba8(255, 0, 0, 255))];
        let shader = LinearGradient::new(Point::from_xy(0.0, 0.0), Point::from_xy(20.0, 0.0), stops, SpreadMode::Pad, Transform::identity()).unwrap();
        let mut pixels = vec![255; 20 * 20 * 4];
        Surface::new(&mut pixels, 20, 20, 1.0).paint_path(&path, Transform::identity(), &Paint { shader, ..Paint::default() }, FillRule::EvenOdd);
        let red = |x: usize, y: usize| pixels[(y * 20 + x) * 4];
        assert!(red(1, 1) < 30 && red(18, 1) > 220);
        assert_eq!(pixels[(10 * 20 + 10) * 4 + 1], 255);
    }
}
