use crate::background::paint_of;
use crate::color::faded;
use crate::filters::Filter;
use office_paint::tiny_skia::{BlendMode, Color as SkiaColor, FillRule, FilterQuality, Paint, Path, Pattern, PixmapRef, Shader, SpreadMode, Transform};
use office_paint::{Bitmap, Color, Rect, Surface};

const MOST_PIXELS: f32 = 9_000_000.0;
const SHARP_BLUR: f32 = 8.0;
const BYTES: usize = 4;
const SNAP: f32 = 0.01;

#[derive(Clone)]
pub struct Layer {
    bitmap: Bitmap,
    pub area: Rect,
    scale: f32,
}

impl Layer {
    pub fn new(area: Rect, scale: f32) -> Self {
        let pixels = area.width * area.height * scale * scale;
        let scale = if pixels > MOST_PIXELS { scale * (MOST_PIXELS / pixels).sqrt() } else { scale };
        let (left, top) = ((area.x * scale + SNAP).floor(), (area.y * scale + SNAP).floor());
        let width = ((area.right() * scale - SNAP).ceil() - left).max(1.0);
        let height = ((area.bottom() * scale - SNAP).ceil() - top).max(1.0);
        Self::sized(left, top, width, height, scale)
    }

    pub fn exact(area: Rect, scale: f32) -> Self {
        let (left, top) = ((area.x * scale).floor(), (area.y * scale).floor());
        Self::sized(left, top, ((area.right() * scale).ceil() - left).max(1.0), ((area.bottom() * scale).ceil() - top).max(1.0), scale)
    }

    fn sized(left: f32, top: f32, width: f32, height: f32, scale: f32) -> Self {
        Self { bitmap: Bitmap::new(width as u32, height as u32), area: Rect::new(left / scale, top / scale, width / scale, height / scale), scale }
    }

    pub fn draw(&mut self, paint: impl FnOnce(&mut Surface, (f32, f32))) {
        let origin = (-self.area.x, -self.area.y);
        paint(&mut self.bitmap.surface(self.scale), origin);
    }

    pub fn put(&self, surface: &mut Surface, at: (f32, f32), transform: Transform, opacity: f32) {
        let target = Rect::new(self.area.x + at.0, self.area.y + at.1, self.area.width, self.area.height);
        surface.image(&self.bitmap, target, transform, opacity);
    }

    pub fn part(&self, area: Rect) -> Self {
        let device = |value: f32, start: f32| ((value - start) * self.scale).round().max(0.0) as usize;
        let (width, height) = (self.bitmap.width() as usize, self.bitmap.height() as usize);
        let (left, right) = (device(area.x, self.area.x).min(width - 1), device(area.right(), self.area.x).min(width));
        let (top, bottom) = (device(area.y, self.area.y).min(height - 1), device(area.bottom(), self.area.y).min(height));
        let place = |at: usize, start: f32| start + at as f32 / self.scale;
        let (across, down) = (right.max(left + 1) - left, bottom.max(top + 1) - top);
        let rows = self.bitmap.pixels().chunks_exact(width * BYTES).skip(top).take(down);
        let pixels = rows.flat_map(|row| &row[left * BYTES..(left + across) * BYTES]).copied().collect();
        let bitmap = Bitmap::from_premultiplied(across as u32, down as u32, pixels).unwrap_or_else(|| Bitmap::new(across as u32, down as u32));
        Self { bitmap, area: Rect::new(place(left, self.area.x), place(top, self.area.y), across as f32 / self.scale, down as f32 / self.scale), scale: self.scale }
    }

    pub fn put_cut(&self, surface: &mut Surface, path: &Path, transform: Transform, opacity: f32) {
        let Some(source) = PixmapRef::from_bytes(self.bitmap.pixels(), self.bitmap.width(), self.bitmap.height()) else { return };
        let place = Transform::from_scale(1.0 / self.scale, 1.0 / self.scale).post_translate(self.area.x, self.area.y);
        let pattern = Pattern::new(source, SpreadMode::Pad, FilterQuality::Bilinear, opacity, place);
        surface.paint_path(path, transform, &paint_of(pattern), FillRule::Winding);
    }

    pub fn bitmap(&self) -> &Bitmap {
        &self.bitmap
    }

    pub fn shade(&mut self, share: impl Fn(f32, f32) -> f32) {
        let (width, area, scale) = (self.bitmap.width() as usize, self.area, self.scale);
        let mut pixels = self.bitmap.pixels().to_vec();
        for (index, pixel) in pixels.as_chunks_mut::<BYTES>().0.iter_mut().enumerate().filter(|(_, pixel)| pixel[3] > 0) {
            let share = share(area.x + ((index % width) as f32 + 0.5) / scale, area.y + ((index / width) as f32 + 0.5) / scale);
            if share < 1.0 {
                *pixel = pixel.map(|channel| (f32::from(channel) * share) as u8);
            }
        }
        self.replace(pixels);
    }

    pub fn filter(&mut self, filters: &[Filter]) {
        let mut pixels = self.bitmap.pixels().to_vec();
        for filter in filters {
            filter.apply(&mut pixels, self.bitmap.width() as usize, self.scale);
        }
        for pixel in pixels.as_chunks_mut::<BYTES>().0 {
            *pixel = pixel.map(|channel| channel.min(pixel[3]));
        }
        self.replace(pixels);
    }

    pub fn scale(&self) -> f32 {
        self.scale
    }

    pub fn erase(&mut self, path: &Path) {
        let paint = Paint { blend_mode: BlendMode::DestinationOut, ..paint_of(Shader::SolidColor(SkiaColor::BLACK)) };
        self.draw(|surface, at| surface.paint_path(path, Transform::from_translate(at.0, at.1), &paint, FillRule::Winding));
    }

    pub fn keep_inside(&mut self, other: &Self) {
        let mut pixels = self.bitmap.pixels().to_vec();
        for (own, mask) in pixels.as_chunks_mut::<BYTES>().0.iter_mut().zip(other.bitmap.pixels().as_chunks::<BYTES>().0) {
            for channel in own {
                *channel = (u16::from(*channel) * u16::from(mask[3]) / 255) as u8;
            }
        }
        self.replace(pixels);
    }

    fn replace(&mut self, pixels: Vec<u8>) {
        if let Some(bitmap) = Bitmap::from_premultiplied(self.bitmap.width(), self.bitmap.height(), pixels) {
            self.bitmap = bitmap;
        }
    }

    fn blur(&mut self, radius: f32, color: Color) {
        let (width, height) = (self.bitmap.width() as usize, self.bitmap.height() as usize);
        let mut alpha: Vec<u8> = self.bitmap.pixels().as_chunks::<BYTES>().0.iter().map(|pixel| pixel[3]).collect();
        blur_plane(&mut alpha, width, height, radius * self.scale);
        self.recolor(&alpha, color);
    }

    pub fn tint(&mut self, color: Color) {
        let alpha: Vec<u8> = self.bitmap.pixels().as_chunks::<BYTES>().0.iter().map(|pixel| pixel[3]).collect();
        self.recolor(&alpha, color);
    }

    fn recolor(&mut self, alpha: &[u8], color: Color) {
        let tint = |alpha: &u8| {
            let color = faded(color, f32::from(*alpha) / 255.0);
            let part = |channel: u8| (u16::from(channel) * u16::from(color.alpha) / 255) as u8;
            [part(color.red), part(color.green), part(color.blue), color.alpha]
        };
        self.replace(alpha.iter().flat_map(tint).collect());
    }
}

fn box_size(radius: f32) -> usize {
    let sigma = radius / 2.0;
    (sigma * 3.0 * std::f32::consts::TAU.sqrt() / 4.0 + 0.5) as usize
}

fn blur_line(line: &mut [u8], source: &mut Vec<u8>, (size, before): (usize, usize)) {
    source.clear();
    source.extend_from_slice(line);
    let after = size - before;
    let mut sum: usize = source.iter().take(after).map(|value| usize::from(*value)).sum();
    for (index, value) in line.iter_mut().enumerate() {
        *value = ((sum + size / 2) / size) as u8;
        sum += source.get(index + after).map_or(0, |value| usize::from(*value));
        sum -= index.checked_sub(before).map_or(0, |index| usize::from(source[index]));
    }
}

fn passes(size: usize) -> [(usize, usize); 3] {
    let half = size / 2;
    if size % 2 == 1 { [(size, half); 3] } else { [(size, half), (size, half - 1), (size + 1, half)] }
}

pub fn blur_plane(plane: &mut [u8], width: usize, height: usize, radius: f32) {
    let size = box_size(radius);
    if size < 2 || width == 0 || height == 0 {
        return;
    }
    let mut kept = Vec::new();
    for pass in passes(size) {
        plane.chunks_exact_mut(width).for_each(|row| blur_line(row, &mut kept, pass));
    }
    let mut turned = turn(plane, width);
    for pass in passes(size) {
        turned.chunks_exact_mut(height).for_each(|row| blur_line(row, &mut kept, pass));
    }
    plane.copy_from_slice(&turn(&turned, height));
}

fn turn(plane: &[u8], width: usize) -> Vec<u8> {
    let height = plane.len() / width;
    let mut turned = vec![0; plane.len()];
    for (y, row) in plane.chunks_exact(width).enumerate() {
        for (x, value) in row.iter().enumerate() {
            turned[x * height + y] = *value;
        }
    }
    turned
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Shadow {
    pub across: f32,
    pub down: f32,
    pub blur: f32,
    pub color: Color,
}

pub fn cast(surface: &mut Surface, at: (f32, f32), area: Rect, shadow: Shadow, cut: Option<&Path>, paint: impl FnOnce(&mut Surface, (f32, f32))) {
    let margin = shadow.blur * 1.5 + 1.0;
    let grown = Rect::new(area.x - margin, area.y - margin, area.width + margin * 2.0, area.height + margin * 2.0);
    let coarse = (shadow.blur * surface.scale() / SHARP_BLUR).max(1.0);
    let mut layer = Layer::new(grown, surface.scale() / coarse);
    layer.draw(paint);
    layer.blur(shadow.blur, shadow.color);
    let moved = (shadow.across, shadow.down);
    let Some(cut) = cut else {
        return layer.put(surface, (at.0 + moved.0, at.1 + moved.1), Transform::identity(), 1.0);
    };
    let mut outside = Layer::new(Rect::new(grown.x + moved.0, grown.y + moved.1, grown.width, grown.height), surface.scale());
    outside.draw(|surface, origin| layer.put(surface, (origin.0 + moved.0, origin.1 + moved.1), Transform::identity(), 1.0));
    outside.erase(cut);
    outside.put(surface, at, Transform::identity(), 1.0);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_blur_keeps_the_weight_and_stays_centred() {
        let mut plane = vec![0; 41 * 41];
        for y in 15..26 {
            for x in 15..26 {
                plane[y * 41 + x] = 255;
            }
        }
        blur_plane(&mut plane, 41, 41, 6.0);
        let at = |x: usize, y: usize| i32::from(plane[y * 41 + x]);
        assert!(at(20, 20) > 200 && at(15, 20) > 60 && at(15, 20) < 200);
        assert!((at(12, 20) - at(28, 20)).abs() < 3 && at(2, 20) == 0);
    }
}
