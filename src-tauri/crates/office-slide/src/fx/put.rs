use super::frame::{Cut, Frame, Tilt, Tone, PLAIN_TONE};
use crate::filters::{brightness, hue, saturate, Filter};
use crate::image_paint::rounded;
use crate::layer::Layer;
use office_paint::tiny_skia::{Path, PathBuilder, Rect as SkiaRect, Stroke, Transform};
use office_paint::{Color, Rect, Surface};
use std::borrow::Cow;

const OUTLINE: (u8, u8, u8) = (220, 38, 38);
const OUTLINE_WIDTH: f32 = 3.0;
const NEAR: f32 = 1e-4;

pub struct Piece<'a> {
    pub layer: &'a Layer,
    pub place: Rect,
    pub inner: Transform,
    pub outer: Transform,
    pub fade: f32,
}

fn percent(area: Rect, (x, y): (f32, f32)) -> (f32, f32) {
    (area.x + area.width * x / 100.0, area.y + area.height * y / 100.0)
}

fn cut_path(cut: &Cut, area: Rect) -> Option<Path> {
    match cut {
        Cut::Inset([top, right, bottom, left]) => {
            let ((x, y), (far_x, far_y)) = (percent(area, (*left, *top)), percent(area, (100.0 - right, 100.0 - bottom)));
            Some(PathBuilder::from_rect(SkiaRect::from_ltrb(x, y, far_x, far_y)?))
        }
        Cut::Circle(radius) => PathBuilder::from_circle(area.x + area.width / 2.0, area.y + area.height / 2.0, radius / 100.0 * area.width.hypot(area.height) / std::f32::consts::SQRT_2),
        Cut::Polygon(points) => {
            let mut path = PathBuilder::new();
            for (index, point) in points.iter().enumerate() {
                let (x, y) = percent(area, *point);
                if index == 0 { path.move_to(x, y) } else { path.line_to(x, y) }
            }
            path.close();
            path.finish()
        }
    }
}

fn filters(tone: Tone) -> Vec<Filter> {
    let changed = |value: f32, plain: f32| (value - plain).abs() > NEAR;
    let mut filters = Vec::new();
    filters.extend(changed(tone.hue, 0.0).then(|| hue(f64::from(tone.hue))));
    filters.extend(changed(tone.saturate, 1.0).then(|| saturate(f64::from(tone.saturate))));
    filters.extend(changed(tone.brightness, 1.0).then(|| brightness(f64::from(tone.brightness))));
    filters.extend(changed(tone.gray, 0.0).then(|| saturate(f64::from(1.0 - tone.gray))));
    filters.extend(changed(tone.blur, 0.0).then_some(Filter::Blur(tone.blur)));
    filters
}

pub fn dressed<'a>(layer: &'a Layer, place: Rect, frame: &Frame) -> Cow<'a, Layer> {
    let mut layer = Cow::Borrowed(layer);
    if frame.tone != PLAIN_TONE {
        layer.to_mut().filter(&filters(frame.tone));
    }
    if let Some((veil, share)) = frame.veil {
        veil.cover(layer.to_mut(), place, share);
    }
    layer
}

fn motion_of(frame: &Frame, place: Rect) -> Transform {
    let origin = (place.x + place.width * frame.origin.0, place.y + place.height * frame.origin.1);
    let tilt = match frame.tilt {
        Some(Tilt::Down(degrees)) => (1.0, degrees.to_radians().cos()),
        Some(Tilt::Across(degrees)) => (degrees.to_radians().cos(), 1.0),
        None => (1.0, 1.0),
    };
    let sized = Transform::from_translate(-origin.0, -origin.1).post_scale(frame.grow.0 * tilt.0, frame.grow.1 * tilt.1);
    sized.post_concat(Transform::from_rotate(frame.spin)).post_translate(origin.0 + frame.shift.0, origin.1 + frame.shift.1)
}

fn is_flat(transform: Transform) -> bool {
    (transform.sx * transform.sy - transform.kx * transform.ky).abs() < NEAR * NEAR
}

impl Piece<'_> {
    pub fn put(&self, surface: &mut Surface, frame: &Frame) {
        let transform = self.inner.post_concat(motion_of(frame, self.place)).post_concat(self.outer);
        let fade = frame.fade * self.fade;
        if fade <= 0.0 || is_flat(transform) {
            return;
        }
        let layer = dressed(self.layer, self.place, frame);
        let cut = match &frame.cut {
            Some(cut) => match cut_path(cut, self.place) {
                Some(path) => Some(path),
                None => return,
            },
            None => None,
        };
        let draw = |surface: &mut Surface, transform: Transform| match &cut {
            Some(path) => layer.put_cut(surface, path, transform, fade),
            None => layer.put(surface, (0.0, 0.0), transform, fade),
        };
        if frame.marks.bold > 0.0 {
            for side in [-frame.marks.bold, frame.marks.bold] {
                draw(surface, Transform::from_translate(side, 0.0).post_concat(transform));
            }
        }
        draw(surface, transform);
        self.outline(surface, transform, frame.marks.outline);
    }

    fn outline(&self, surface: &mut Surface, transform: Transform, share: f32) {
        let Some(path) = rounded(self.place, 0.0).filter(|_| share > 0.0) else { return };
        let (red, green, blue) = OUTLINE;
        let stroke = Stroke { width: OUTLINE_WIDTH * share, ..Stroke::default() };
        surface.stroke_path(&path, transform, &stroke, Color::rgb(red, green, blue).with_alpha((share.min(1.0) * 255.0) as u8));
    }

    pub fn underline(&self, surface: &mut Surface, frame: &Frame, (lines, ink): (&[Rect], Color)) {
        if frame.marks.underline <= 0.0 {
            return;
        }
        let transform = self.inner.post_concat(motion_of(frame, self.place)).post_concat(self.outer);
        for line in lines {
            let Some(path) = rounded(Rect::new(line.x, line.bottom() - 2.0, line.width, 2.0), 0.0) else { continue };
            surface.fill_path(&path, transform, ink.with_alpha((f32::from(ink.alpha) * frame.marks.underline.min(1.0)) as u8));
        }
    }
}
