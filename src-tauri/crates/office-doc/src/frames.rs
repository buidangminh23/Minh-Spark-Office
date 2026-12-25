use crate::picturebox::depth_of;
use crate::trim::{tilted, untilted, Cut, Dress, Mirror, Shade};
use crate::inline::Picture;
use crate::paint::{Ink, Shown};
use crate::painttext::round_rect;
use crate::units::Layer;
use office_paint::tiny_skia::{PathBuilder, Transform};
use office_paint::{Bitmap, Color, Rect};
use std::sync::Arc;

const SHADE_STEPS: u8 = 8;
const MIRROR_GAP: f32 = 2.0;
const SOFT_FROM: f32 = 0.62;
const ROOT_TWO: f32 = std::f32::consts::SQRT_2;

fn grown(area: Rect, by: f32) -> Rect {
    Rect::new(area.x - by, area.y - by, (area.width + 2.0 * by).max(0.0), (area.height + 2.0 * by).max(0.0))
}

fn inside(area: Rect, [top, right, bottom, left]: [f32; 4]) -> Rect {
    Rect::new(area.x + left, area.y + top, (area.width - left - right).max(1.0), (area.height - top - bottom).max(1.0))
}

fn pixels(area: Rect, scale: f32) -> (u32, u32) {
    ((area.width * scale).round().max(1.0) as u32, (area.height * scale).round().max(1.0) as u32)
}

fn edge(distance: f32) -> f32 {
    (0.5 - distance).clamp(0.0, 1.0)
}

fn corner((x, y): (f32, f32), (width, height): (f32, f32), radius: f32) -> f32 {
    let (right, down) = ((x - width / 2.0).abs() - width / 2.0 + radius, (y - height / 2.0).abs() - height / 2.0 + radius);
    if right <= 0.0 || down <= 0.0 { 1.0 } else { edge(right.hypot(down) - radius) }
}

fn covering((width, height): (f32, f32), natural: (f32, f32)) -> (f32, f32) {
    let ratio = (natural.0 / natural.1) / (width / height);
    if ratio > 1.0 { (ratio.recip(), 1.0) } else { (1.0, ratio) }
}

fn cut(bitmap: &Bitmap, (width, height): (u32, u32), shape: Cut, natural: (f32, f32), scale: f32) -> Bitmap {
    let (wide, tall) = (width as f32, height as f32);
    let shown = if shape == Cut::Oval { covering((wide, tall), natural) } else { (1.0, 1.0) };
    bitmap.remap(width, height, |x, y| {
        let from_middle = ((x / wide - 0.5) * 2.0).hypot((y / tall - 0.5) * 2.0);
        let alpha = match shape {
            Cut::Round(radius) => corner((x, y), (wide, tall), (radius * scale).min(wide / 2.0).min(tall / 2.0)),
            Cut::Oval => edge((from_middle - 1.0) * wide.min(tall) / 2.0),
            Cut::Soft => ((1.0 - from_middle / ROOT_TWO) / (1.0 - SOFT_FROM)).clamp(0.0, 1.0),
            Cut::Whole | Cut::Tilt(_) => 1.0,
        };
        Some((0.5 + (x / wide - 0.5) * shown.0, 0.5 + (y / tall - 0.5) * shown.1, alpha))
    })
}

fn tilt(bitmap: &Bitmap, area: Rect, degrees: f32, scale: f32) -> (Bitmap, Rect) {
    let (half_width, half_height) = (area.width / 2.0, area.height / 2.0);
    let corners = [(-half_width, half_height), (half_width, half_height)].map(|at| tilted(at, degrees));
    let half_tall = corners[0].1.max(corners[1].1);
    let (left, right) = (corners[0].0, corners[1].0);
    let (middle, down) = (area.x + half_width, area.y + half_height);
    let place = Rect::new(middle + left, down - half_tall, right - left, 2.0 * half_tall);
    let (width, height) = pixels(place, scale);
    let drawn = bitmap.remap(width, height, |x, y| {
        let (u, v) = untilted((left + x / scale, y / scale - half_tall), degrees);
        let alpha = edge((v.abs() - half_height) * scale) * edge((u.abs() - half_width) * scale);
        (alpha > 0.0).then_some((0.5 + u / area.width, 0.5 + v / area.height, alpha))
    });
    (drawn, place)
}

fn mirrored(bitmap: &Bitmap, mirror: Mirror) -> Bitmap {
    let (width, height) = (bitmap.width() as f32, bitmap.height() as f32);
    bitmap.remap(bitmap.width(), bitmap.height(), |x, y| {
        let v = 1.0 - y / height;
        (v > mirror.from).then_some((x / width, v, (v - mirror.from) / (1.0 - mirror.from) * mirror.strength))
    })
}

impl Ink<'_, '_> {
    pub fn shades(&mut self, shades: &[Shade], area: Rect, (radius, transform): (f32, Transform)) {
        for shade in shades {
            let steps = if shade.blur > 0.0 { SHADE_STEPS } else { 1 };
            let color = shade.color.with_alpha((f32::from(shade.color.alpha) / f32::from(steps)).ceil() as u8);
            for step in 0..steps {
                let reach = shade.spread + shade.blur * (0.5 - (f32::from(step) + 0.5) / f32::from(steps));
                let layer = grown(area, reach);
                let layer = Rect::new(layer.x + shade.shift.0, layer.y + shade.shift.1, layer.width, layer.height);
                self.rounded(layer, (radius + reach).max(0.0), |ink, path| ink.surface.fill_path(path, transform, color));
            }
        }
    }

    pub fn mitred(&mut self, area: Rect, line: f32, (colors, transform): ([Color; 4], Transform)) {
        let inner = grown(area, -line);
        let outer = [(area.x, area.y), (area.right(), area.y), (area.right(), area.bottom()), (area.x, area.bottom())];
        let inner = [(inner.x, inner.y), (inner.right(), inner.y), (inner.right(), inner.bottom()), (inner.x, inner.bottom())];
        for (side, color) in colors.into_iter().enumerate() {
            let next = (side + 1) % 4;
            let mut path = PathBuilder::new();
            path.move_to(outer[side].0, outer[side].1);
            [outer[next], inner[next], inner[side]].iter().for_each(|point| path.line_to(point.0, point.1));
            path.close();
            if let Some(path) = path.finish() {
                self.surface.fill_path(&path, transform, color);
            }
        }
    }

    pub fn picture(&mut self, picture: &Arc<Picture>, area: Rect) {
        let dress = Dress::of(&picture.attrs, self.effect);
        let transform = dress.transform(area);
        let radius = match dress.cut {
            Cut::Round(radius) => radius,
            Cut::Oval => area.width.min(area.height) / 2.0,
            _ => 0.0,
        };
        self.shades(&dress.shades, area, (radius, transform));
        if let (Some(back), Some(path)) = (dress.back, round_rect(area, 0.0)) {
            self.surface.fill_path(&path, transform, back);
        }
        if dress.line > 0.0 {
            self.mitred(area, dress.line, (dress.sides, transform));
        }
        let inner = inside(area, dress.insets());
        if transform.is_identity() && dress.cut == Cut::Whole && dress.mirror.is_none() {
            return self.image(picture, inner);
        }
        self.dressed(picture, inner, (&dress, transform));
    }

    fn dressed(&mut self, picture: &Arc<Picture>, area: Rect, (dress, transform): (&Dress, Transform)) {
        let scale = self.surface.scale();
        let natural = self.pictures.shape(picture);
        let size = pixels(area, scale);
        let Some(bitmap) = self.pictures.bitmap(picture, size) else { return self.image(picture, area) };
        let (drawn, place) = match dress.cut {
            Cut::Tilt(degrees) => tilt(bitmap, area, degrees, scale),
            shape => (cut(bitmap, size, shape, natural, scale), area),
        };
        self.surface.image(&drawn, place, transform, 1.0);
        if let Some(mirror) = dress.mirror {
            let below = Rect::new(place.x, place.bottom() + MIRROR_GAP, place.width, place.height);
            self.surface.image(&mirrored(&drawn, mirror), below, transform, 1.0);
        }
    }

    pub fn afloat(&mut self, shown: &Shown, layer: Layer) {
        let Some(text) = shown.unit.text() else { return };
        let depth = self.depth;
        for float in text.floats.iter().filter(|float| float.layer == layer && depth_of(&float.picture, layer) == depth && shown.lines.contains(&float.line)) {
            let area = Rect::new(shown.x + float.area.x, shown.y + float.area.y, float.area.width, float.area.height);
            self.picture(&float.picture, area);
        }
    }
}
