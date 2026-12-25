use crate::tape::{Mark, Tape};
use tiny_skia::{FillRule, Paint, Path, PathBuilder, PixmapMut, Stroke, Transform};

const BYTES_PER_PIXEL: usize = 4;
const OPAQUE: u8 = 255;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub struct Color {
    pub red: u8,
    pub green: u8,
    pub blue: u8,
    pub alpha: u8,
}

impl Color {
    pub const BLACK: Self = Self::rgb(0, 0, 0);
    pub const WHITE: Self = Self::rgb(255, 255, 255);

    pub const fn rgb(red: u8, green: u8, blue: u8) -> Self {
        Self { red, green, blue, alpha: OPAQUE }
    }

    pub const fn with_alpha(self, alpha: u8) -> Self {
        Self { alpha, ..self }
    }

    pub fn parse(text: &str) -> Option<Self> {
        let text = text.trim();
        if let Some(digits) = text.strip_prefix('#') {
            return Self::from_hex(digits);
        }
        let inner = text.strip_prefix("rgba(").or_else(|| text.strip_prefix("rgb("))?.strip_suffix(')')?;
        let parts: Vec<f32> = inner.split(',').map(|part| part.trim().parse().ok()).collect::<Option<_>>()?;
        let [red, green, blue, rest @ ..] = parts.as_slice() else { return None };
        let alpha = rest.first().copied().unwrap_or(1.0).clamp(0.0, 1.0);
        Some(Self { red: *red as u8, green: *green as u8, blue: *blue as u8, alpha: (alpha * f32::from(OPAQUE)).round() as u8 })
    }

    fn from_hex(digits: &str) -> Option<Self> {
        if !digits.is_ascii() {
            return None;
        }
        let wide = if digits.len() == 3 { digits.chars().flat_map(|digit| [digit, digit]).collect() } else { digits.to_owned() };
        let byte = |index: usize| u8::from_str_radix(wide.get(index * 2..index * 2 + 2)?, 16).ok();
        match wide.len() {
            6 => Some(Self::rgb(byte(0)?, byte(1)?, byte(2)?)),
            8 => Some(Self::rgb(byte(0)?, byte(1)?, byte(2)?).with_alpha(byte(3)?)),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Rect {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
}

impl Rect {
    pub const fn new(x: f32, y: f32, width: f32, height: f32) -> Self {
        Self { x, y, width, height }
    }

    pub fn right(&self) -> f32 {
        self.x + self.width
    }

    pub fn bottom(&self) -> f32 {
        self.y + self.height
    }

    pub fn contains(&self, x: f32, y: f32) -> bool {
        x >= self.x && x < self.right() && y >= self.y && y < self.bottom()
    }

    pub fn intersect(&self, other: &Self) -> Self {
        let (x, y) = (self.x.max(other.x), self.y.max(other.y));
        Self::new(x, y, (self.right().min(other.right()) - x).max(0.0), (self.bottom().min(other.bottom()) - y).max(0.0))
    }

    pub fn is_empty(&self) -> bool {
        self.width <= 0.0 || self.height <= 0.0
    }
}

#[derive(Clone, Copy)]
struct Bounds {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

impl Bounds {
    fn intersect(self, other: Self) -> Self {
        Self { left: self.left.max(other.left), top: self.top.max(other.top), right: self.right.min(other.right), bottom: self.bottom.min(other.bottom) }
    }

    fn is_empty(self) -> bool {
        self.left >= self.right || self.top >= self.bottom
    }
}

pub struct Surface<'a> {
    pixels: &'a mut [u8],
    width: i32,
    height: i32,
    scale: f32,
    clip: Bounds,
    outer: Vec<Bounds>,
    pub(crate) tape: Option<&'a mut Tape>,
}

impl<'a> Surface<'a> {
    pub fn new(pixels: &'a mut [u8], width: u32, height: u32, scale: f32) -> Self {
        assert_eq!(pixels.len(), width as usize * height as usize * BYTES_PER_PIXEL, "pixel buffer size");
        let (width, height) = (width as i32, height as i32);
        Self { pixels, width, height, scale, clip: Bounds { left: 0, top: 0, right: width, bottom: height }, outer: Vec::new(), tape: None }
    }

    pub fn recording(tape: &'a mut Tape, width: f32, height: f32, scale: f32) -> Self {
        let (width, height) = ((width * scale).ceil() as i32, (height * scale).ceil() as i32);
        Self { pixels: &mut [], width, height, scale, clip: Bounds { left: 0, top: 0, right: width, bottom: height }, outer: Vec::new(), tape: Some(tape) }
    }

    pub fn link(&mut self, rect: Rect, address: &str) {
        if let Some(tape) = &mut self.tape {
            tape.links.push((rect, address.to_owned()));
        }
    }

    pub fn is_recording(&self) -> bool {
        self.tape.is_some()
    }

    pub fn scale(&self) -> f32 {
        self.scale
    }

    fn bounds(&self, rect: Rect) -> Bounds {
        let device = |value: f32| (value * self.scale).round() as i32;
        Bounds { left: device(rect.x), top: device(rect.y), right: device(rect.right()), bottom: device(rect.bottom()) }
    }

    pub fn push_clip(&mut self, rect: Rect) {
        self.outer.push(self.clip);
        self.clip = self.clip.intersect(self.bounds(rect));
        if let Some(tape) = &mut self.tape {
            tape.marks.push(Mark::Clip(rect));
        }
    }

    pub fn pop_clip(&mut self) {
        if let Some(outer) = self.outer.pop() {
            self.clip = outer;
            if let Some(tape) = &mut self.tape {
                tape.marks.push(Mark::Unclip);
            }
        }
    }

    pub fn fill(&mut self, rect: Rect, color: Color) {
        let area = self.bounds(rect).intersect(self.clip);
        self.fill_bounds(area, color);
    }

    fn fill_bounds(&mut self, area: Bounds, color: Color) {
        if area.is_empty() || color.alpha == 0 {
            return;
        }
        let device = |value: i32| value as f32 / self.scale;
        if let Some(tape) = &mut self.tape {
            return tape.rect(Rect::new(device(area.left), device(area.top), device(area.right - area.left), device(area.bottom - area.top)), color);
        }
        for row in area.top..area.bottom {
            let start = (row * self.width + area.left) as usize * BYTES_PER_PIXEL;
            let end = start + (area.right - area.left) as usize * BYTES_PER_PIXEL;
            for pixel in self.pixels[start..end].as_chunks_mut::<BYTES_PER_PIXEL>().0 {
                blend(pixel, color, color.alpha);
            }
        }
    }

    pub fn horizontal(&mut self, x: f32, y: f32, length: f32, thickness: i32, color: Color) {
        let line = self.bounds(Rect::new(x, y, length, 0.0));
        let top = line.top - thickness / 2;
        self.fill_bounds(Bounds { top, bottom: top + thickness.max(1), ..line }.intersect(self.clip), color);
    }

    pub fn vertical(&mut self, x: f32, y: f32, length: f32, thickness: i32, color: Color) {
        let line = self.bounds(Rect::new(x, y, 0.0, length));
        let left = line.left - thickness / 2;
        self.fill_bounds(Bounds { left, right: left + thickness.max(1), ..line }.intersect(self.clip), color);
    }

    pub fn frame(&mut self, rect: Rect, thickness: i32, color: Color) {
        self.horizontal(rect.x, rect.y, rect.width, thickness, color);
        self.horizontal(rect.x, rect.bottom(), rect.width, thickness, color);
        self.vertical(rect.x, rect.y, rect.height, thickness, color);
        self.vertical(rect.right(), rect.y, rect.height, thickness, color);
    }

    pub fn fill_path(&mut self, path: &Path, transform: Transform, color: Color) {
        if let Some(tape) = &mut self.tape {
            return tape.fill(path, transform, FillRule::Winding, color);
        }
        self.with_vector(|pixmap, scale| {
            pixmap.fill_path(path, &solid(color), FillRule::Winding, transform.post_scale(scale, scale), None);
        });
    }

    pub fn stroke_path(&mut self, path: &Path, transform: Transform, stroke: &Stroke, color: Color) {
        if let Some(tape) = &mut self.tape {
            return tape.stroke(path, transform, stroke, color);
        }
        self.with_vector(|pixmap, scale| {
            pixmap.stroke_path(path, &solid(color), stroke, transform.post_scale(scale, scale), None);
        });
    }

    pub fn line(&mut self, from: (f32, f32), to: (f32, f32), width: f32, color: Color) {
        let mut path = PathBuilder::new();
        path.move_to(from.0, from.1);
        path.line_to(to.0, to.1);
        if let Some(path) = path.finish() {
            self.stroke_path(&path, Transform::identity(), &Stroke { width, ..Stroke::default() }, color);
        }
    }

    pub(crate) fn with_vector(&mut self, draw: impl FnOnce(&mut PixmapMut, f32)) {
        let clip = self.clip;
        if clip.is_empty() {
            return;
        }
        let whole = clip.left == 0 && clip.top == 0 && clip.right == self.width && clip.bottom == self.height;
        let kept = (!whole).then(|| self.pixels.to_vec());
        if let Some(mut pixmap) = PixmapMut::from_bytes(self.pixels, self.width as u32, self.height as u32) {
            draw(&mut pixmap, self.scale);
        }
        if let Some(kept) = kept {
            self.restore_outside(&kept, clip);
        }
    }

    fn restore_outside(&mut self, kept: &[u8], clip: Bounds) {
        let stride = self.width as usize * BYTES_PER_PIXEL;
        for (row, (pixels, old)) in self.pixels.chunks_exact_mut(stride).zip(kept.chunks_exact(stride)).enumerate() {
            let inside = (clip.top..clip.bottom).contains(&(row as i32));
            let (left, right) = if inside { (clip.left as usize * BYTES_PER_PIXEL, clip.right as usize * BYTES_PER_PIXEL) } else { (stride, stride) };
            pixels[..left].copy_from_slice(&old[..left]);
            pixels[right..].copy_from_slice(&old[right..]);
        }
    }

    pub(crate) fn copy_rows(&mut self, left: i32, top: i32, width: usize, opaque: &[u8]) {
        if let Some(tape) = &mut self.tape {
            return tape.copied((left, top), width as u32, opaque, self.scale);
        }
        let height = opaque.len() / BYTES_PER_PIXEL / width.max(1);
        let area = Bounds { left, top, right: left + width as i32, bottom: top + height as i32 }.intersect(self.clip);
        if area.is_empty() {
            return;
        }
        let length = (area.right - area.left) as usize * BYTES_PER_PIXEL;
        for row in area.top..area.bottom {
            let target = (row * self.width + area.left) as usize * BYTES_PER_PIXEL;
            let source = ((row - top) as usize * width + (area.left - left) as usize) * BYTES_PER_PIXEL;
            self.pixels[target..target + length].copy_from_slice(&opaque[source..source + length]);
        }
    }

    pub(crate) fn mask(&mut self, left: i32, top: i32, width: u32, coverage: &[u8], color: Color) {
        self.each_pixel(left, top, width, coverage.len() / width.max(1) as usize, |pixel, index| {
            let covered = u16::from(coverage[index]) * u16::from(color.alpha) / u16::from(OPAQUE);
            blend(pixel, color, covered as u8);
        });
    }

    pub(crate) fn picture(&mut self, left: i32, top: i32, width: u32, rgba: &[u8]) {
        self.each_pixel(left, top, width, rgba.len() / BYTES_PER_PIXEL / width.max(1) as usize, |pixel, index| {
            let source = &rgba[index * BYTES_PER_PIXEL..][..BYTES_PER_PIXEL];
            blend(pixel, Color::rgb(source[0], source[1], source[2]), source[3]);
        });
    }

    fn each_pixel(&mut self, left: i32, top: i32, width: u32, height: usize, mut paint: impl FnMut(&mut [u8], usize)) {
        let area = Bounds { left, top, right: left + width as i32, bottom: top + height as i32 }.intersect(self.clip);
        for row in area.top..area.bottom {
            for column in area.left..area.right {
                let target = (row * self.width + column) as usize * BYTES_PER_PIXEL;
                let source = (row - top) as usize * width as usize + (column - left) as usize;
                paint(&mut self.pixels[target..target + BYTES_PER_PIXEL], source);
            }
        }
    }
}

fn solid(color: Color) -> Paint<'static> {
    let mut paint = Paint { anti_alias: true, ..Paint::default() };
    paint.set_color_rgba8(color.red, color.green, color.blue, color.alpha);
    paint
}

fn blend(pixel: &mut [u8], color: Color, alpha: u8) {
    if alpha == OPAQUE {
        pixel.copy_from_slice(&[color.red, color.green, color.blue, OPAQUE]);
        return;
    }
    if alpha == 0 {
        return;
    }
    let (alpha, rest) = (u32::from(alpha), u32::from(OPAQUE - alpha));
    let mix = |new: u8, old: u8| ((u32::from(new) * alpha + u32::from(old) * rest + 127) / u32::from(OPAQUE)) as u8;
    pixel[0] = mix(color.red, pixel[0]);
    pixel[1] = mix(color.green, pixel[1]);
    pixel[2] = mix(color.blue, pixel[2]);
    pixel[3] = mix(OPAQUE, pixel[3]);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pixel(pixels: &[u8], width: usize, x: usize, y: usize) -> [u8; 4] {
        pixels[(y * width + x) * 4..][..4].try_into().unwrap()
    }

    #[test]
    fn colors_read_like_css() {
        assert_eq!(Color::parse("#0af"), Some(Color::rgb(0, 170, 255)));
        assert_eq!(Color::parse("rgb(1, 2, 3)"), Some(Color::rgb(1, 2, 3)));
        assert_eq!(Color::parse("rgba(1,2,3,0.5)"), Some(Color::rgb(1, 2, 3).with_alpha(128)));
        assert_eq!(Color::parse("#12é456"), None);
        assert_eq!(Color::parse("red"), None);
    }

    #[test]
    fn drawing_stays_inside_the_clip() {
        let mut pixels = vec![255; 10 * 10 * 4];
        let mut surface = Surface::new(&mut pixels, 10, 10, 1.0);
        surface.push_clip(Rect::new(2.0, 2.0, 3.0, 3.0));
        surface.fill(Rect::new(-5.0, -5.0, 50.0, 50.0), Color::BLACK);
        surface.line((-5.0, 0.0), (20.0, 20.0), 3.0, Color::BLACK);
        surface.push_clip(Rect::new(20.0, 0.0, 5.0, 5.0));
        surface.fill(Rect::new(0.0, 0.0, 10.0, 10.0), Color::BLACK);
        surface.pop_clip();
        surface.pop_clip();
        assert_eq!(pixel(&pixels, 10, 2, 2), [0, 0, 0, 255]);
        assert_eq!(pixel(&pixels, 10, 1, 2), [255; 4]);
        assert_eq!(pixel(&pixels, 10, 5, 4), [255; 4]);
    }

    #[test]
    fn half_transparent_paint_mixes() {
        let mut pixels = vec![255; 4];
        Surface::new(&mut pixels, 1, 1, 1.0).fill(Rect::new(0.0, 0.0, 1.0, 1.0), Color::BLACK.with_alpha(128));
        assert_eq!(pixels, [127, 127, 127, 255]);
    }
}
