use crate::background::paint_of;
use crate::element::Element;
use crate::fields::Fields;
use crate::layer::{cast, Layer, Shadow};
use crate::pictures::Picture;
use office_paint::tiny_skia::{FillRule, FilterQuality, GradientStop, LinearGradient, Path, PathBuilder, Pattern, PixmapRef, Point, Rect as SkiaRect, SpreadMode, Transform};
use office_paint::{Color, Rect, Surface};

const RADIUS: f32 = 6.0;
const MASK_RADIUS: f32 = 16.0;
const CURVE: f32 = 0.552_284_8;
const SHADOW: Shadow = Shadow { across: 0.0, down: 4.0, blur: 12.0, color: Color::BLACK.with_alpha(26) };
const REFLECTION_GAP: f32 = 2.0;
const REFLECTION_START: f32 = 0.65;
const REFLECTION_OPACITY: f32 = 0.4;
const HEXAGON: [(f32, f32); 6] = [(25.0, 0.0), (75.0, 0.0), (100.0, 50.0), (75.0, 100.0), (25.0, 100.0), (0.0, 50.0)];
const STAR: [(f32, f32); 10] = [(50.0, 0.0), (61.0, 35.0), (98.0, 35.0), (68.0, 57.0), (79.0, 91.0), (50.0, 70.0), (21.0, 91.0), (32.0, 57.0), (2.0, 35.0), (39.0, 35.0)];
const DIAMOND: [(f32, f32); 4] = [(50.0, 0.0), (100.0, 50.0), (50.0, 100.0), (0.0, 50.0)];

pub fn rounded(area: Rect, radius: f32) -> Option<Path> {
    let radius = radius.min(area.width / 2.0).min(area.height / 2.0);
    if radius <= 0.0 {
        return SkiaRect::from_xywh(area.x, area.y, area.width, area.height).map(PathBuilder::from_rect);
    }
    let (left, top, right, bottom) = (area.x, area.y, area.right(), area.bottom());
    let near = radius * (1.0 - CURVE);
    let mut path = PathBuilder::new();
    path.move_to(left + radius, top);
    path.line_to(right - radius, top);
    path.cubic_to(right - near, top, right, top + near, right, top + radius);
    path.line_to(right, bottom - radius);
    path.cubic_to(right, bottom - near, right - near, bottom, right - radius, bottom);
    path.line_to(left + radius, bottom);
    path.cubic_to(left + near, bottom, left, bottom - near, left, bottom - radius);
    path.line_to(left, top + radius);
    path.cubic_to(left, top + near, left + near, top, left + radius, top);
    path.close();
    path.finish()
}

fn polygon(points: &[(f32, f32)], width: f32, height: f32) -> Option<Path> {
    let mut path = PathBuilder::new();
    for (index, (x, y)) in points.iter().enumerate() {
        let (x, y) = (x / 100.0 * width, y / 100.0 * height);
        if index == 0 { path.move_to(x, y) } else { path.line_to(x, y) }
    }
    path.close();
    path.finish()
}

fn mask(element: &Element, width: f32, height: f32) -> Option<Path> {
    match element.fields.text("imageMask").as_deref()? {
        "circle" => PathBuilder::from_circle(width / 2.0, height / 2.0, width.hypot(height) / std::f32::consts::SQRT_2 / 2.0),
        "hexagon" => polygon(&HEXAGON, width, height),
        "star" => polygon(&STAR, width, height),
        "diamond" => polygon(&DIAMOND, width, height),
        "rounded" => rounded(Rect::new(0.0, 0.0, width, height), MASK_RADIUS),
        _ => None,
    }
}

fn fitted(fit: Option<&str>, natural: (f32, f32), width: f32, height: f32) -> Rect {
    let (across, down) = (width / natural.0, height / natural.1);
    let scale = match fit {
        Some("contain") => across.min(down),
        Some("fill") => return Rect::new(0.0, 0.0, width, height),
        Some("none") => 1.0,
        Some("scale-down") => across.min(down).min(1.0),
        _ => across.max(down),
    };
    let (shown_width, shown_height) = (natural.0 * scale, natural.1 * scale);
    Rect::new((width - shown_width) / 2.0, (height - shown_height) / 2.0, shown_width, shown_height)
}

pub fn drawn_side(element: &Element, natural: (f32, f32), width: f32, height: f32) -> f32 {
    let shown = fitted(element.fields.text("objectFit").as_deref(), natural, width, height);
    shown.width.max(shown.height)
}

struct Photo<'a> {
    picture: &'a Picture,
    shown: Rect,
    path: Path,
    plain: Path,
    masked: bool,
    flip: Transform,
}

impl Photo<'_> {
    fn paint(&self, surface: &mut Surface, at: (f32, f32)) {
        let bitmap = &self.picture.bitmap;
        let Some(source) = PixmapRef::from_bytes(bitmap.pixels(), bitmap.width(), bitmap.height()) else { return };
        let (across, down) = (self.shown.width / bitmap.width() as f32, self.shown.height / bitmap.height() as f32);
        let place = Transform::from_scale(across, down).post_translate(self.shown.x, self.shown.y);
        let pattern = Pattern::new(source, SpreadMode::Pad, FilterQuality::Bilinear, 1.0, place);
        surface.paint_path(&self.path, self.flip.post_translate(at.0, at.1), &paint_of(pattern), FillRule::Winding);
    }

    fn paint_shadow(&self, surface: &mut Surface, at: (f32, f32), area: Rect) {
        let fill = |surface: &mut Surface, origin: (f32, f32)| surface.fill_path(&self.plain, Transform::from_translate(origin.0, origin.1), Color::BLACK);
        cast(surface, at, area, SHADOW, Some(&self.plain), fill);
    }
}

fn flip(element: &Element, width: f32, height: f32) -> Transform {
    let mut flip = Transform::identity();
    if element.fields.flag("flipH") {
        flip = flip.post_scale(-1.0, 1.0).post_translate(width, 0.0);
    }
    if element.fields.flag("flipV") {
        flip = flip.post_scale(1.0, -1.0).post_translate(0.0, height);
    }
    flip
}

fn crop(element: &Element, width: f32, height: f32) -> Option<Rect> {
    let crop: Fields = element.fields.get("crop")?;
    let side = |key: &str| crop.number(key).unwrap_or(0.0) as f32 / 100.0;
    let (top, right, bottom, left) = (side("top"), side("right"), side("bottom"), side("left"));
    (top != 0.0 || right != 0.0 || bottom != 0.0 || left != 0.0).then(|| Rect::new(left * width, top * height, (1.0 - left - right) * width, (1.0 - top - bottom) * height))
}

fn photo<'a>(element: &Element, picture: &'a Picture, width: f32, height: f32) -> Option<Photo<'a>> {
    let area = Rect::new(0.0, 0.0, width, height);
    let shown = fitted(element.fields.text("objectFit").as_deref(), picture.natural, width, height);
    let radius = element.fields.number("borderRadius").map_or(RADIUS, |radius| radius as f32);
    let plain = rounded(area, radius)?;
    let masked = mask(element, width, height);
    let is_masked = masked.is_some();
    let path = if let Some(path) = masked { path } else if shown.width < width || shown.height < height { rounded(shown.intersect(&area), 0.0)? } else { plain.clone() };
    Some(Photo { picture, shown, path, plain, masked: is_masked, flip: flip(element, width, height) })
}

pub fn paint_image(surface: &mut Surface, at: (f32, f32), element: &Element, picture: &Picture, width: f32, height: f32) {
    let Some(photo) = photo(element, picture, width, height) else { return };
    let area = Rect::new(0.0, 0.0, width, height);
    let reflected = element.fields.flag("reflection");
    let shaded = !reflected && !photo.masked && element.fields.raw("shapeShadow").is_none_or(|raw| raw.get() != "false");
    let crop = crop(element, width, height);
    if crop.is_none() && !reflected {
        if shaded {
            photo.paint_shadow(surface, at, area);
        }
        return photo.paint(surface, at);
    }
    let visible = crop.unwrap_or(area);
    if visible.is_empty() {
        return;
    }
    let mut layer = Layer::new(visible, surface.scale());
    layer.draw(|surface, origin| {
        if shaded {
            photo.paint_shadow(surface, origin, area);
        }
        photo.paint(surface, origin);
    });
    layer.put(surface, at, Transform::identity(), 1.0);
    if reflected {
        reflect(surface, at, layer, height);
    }
}

fn reflect(surface: &mut Surface, at: (f32, f32), mut layer: Layer, height: f32) {
    let mut fade = Layer::new(layer.area, surface.scale());
    let area = fade.area;
    let color = |opacity: f32| office_paint::tiny_skia::Color::from_rgba(0.0, 0.0, 0.0, opacity).unwrap_or(office_paint::tiny_skia::Color::TRANSPARENT);
    let stops = vec![GradientStop::new(REFLECTION_START, color(0.0)), GradientStop::new(1.0, color(REFLECTION_OPACITY))];
    let shader = LinearGradient::new(Point::from_xy(0.0, 0.0), Point::from_xy(0.0, height), stops, SpreadMode::Pad, Transform::identity());
    let (Some(shader), Some(path)) = (shader, rounded(area, 0.0)) else { return };
    fade.draw(|surface, origin| surface.paint_path(&path, Transform::from_translate(origin.0, origin.1), &paint_of(shader), FillRule::Winding));
    layer.keep_inside(&fade);
    let mirror = Transform::from_scale(1.0, -1.0).post_translate(0.0, 2.0 * at.1 + 2.0 * height + REFLECTION_GAP);
    layer.put(surface, at, mirror, 1.0);
}
