use crate::surface::{Rect, Surface};
use tiny_skia::{FilterQuality, PixmapPaint, PixmapRef, Transform};

const BYTES_PER_PIXEL: usize = 4;

#[derive(Clone)]
pub struct Bitmap {
    width: u32,
    height: u32,
    pixels: Vec<u8>,
}

impl Bitmap {
    pub fn new(width: u32, height: u32) -> Self {
        Self { width, height, pixels: vec![0; width as usize * height as usize * BYTES_PER_PIXEL] }
    }

    pub fn from_premultiplied(width: u32, height: u32, pixels: Vec<u8>) -> Option<Self> {
        (width > 0 && height > 0 && pixels.len() == width as usize * height as usize * BYTES_PER_PIXEL).then_some(Self { width, height, pixels })
    }

    pub fn from_straight(width: u32, height: u32, mut pixels: Vec<u8>) -> Option<Self> {
        for pixel in pixels.as_chunks_mut::<BYTES_PER_PIXEL>().0 {
            let alpha = u16::from(pixel[3]);
            for channel in &mut pixel[..3] {
                *channel = (u16::from(*channel) * alpha / 255) as u8;
            }
        }
        Self::from_premultiplied(width, height, pixels)
    }

    pub fn width(&self) -> u32 {
        self.width
    }

    pub fn height(&self) -> u32 {
        self.height
    }

    pub fn pixels(&self) -> &[u8] {
        &self.pixels
    }

    pub fn surface(&mut self, scale: f32) -> Surface<'_> {
        Surface::new(&mut self.pixels, self.width, self.height, scale)
    }
}

impl Surface<'_> {
    pub fn image(&mut self, image: &Bitmap, target: Rect, transform: Transform, opacity: f32) {
        let Some(source) = PixmapRef::from_bytes(&image.pixels, image.width, image.height) else { return };
        if target.is_empty() || opacity <= 0.0 {
            return;
        }
        let fitted = Transform::from_scale(target.width / image.width as f32, target.height / image.height as f32).post_translate(target.x, target.y).post_concat(transform);
        if let Some(tape) = &mut self.tape {
            return tape.picture(image.clone(), fitted, opacity.min(1.0));
        }
        let paint = PixmapPaint { opacity: opacity.min(1.0), quality: FilterQuality::Bilinear, ..PixmapPaint::default() };
        self.with_vector(|pixmap, scale| {
            pixmap.draw_pixmap(0, 0, source, &paint, fitted.post_scale(scale, scale), None);
        });
    }

    pub fn copy(&mut self, left: i32, top: i32, width: u32, opaque: &[u8]) {
        self.copy_rows(left, top, width as usize, opaque);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Color;

    #[test]
    fn a_layer_is_drawn_turned_and_in_place() {
        let mut layer = Bitmap::new(20, 10);
        layer.surface(1.0).fill(Rect::new(0.0, 0.0, 10.0, 10.0), Color::BLACK);
        let mut page = vec![255; 40 * 40 * 4];
        let mut surface = Surface::new(&mut page, 40, 40, 1.0);
        surface.image(&layer, Rect::new(10.0, 15.0, 20.0, 10.0), Transform::from_rotate_at(90.0, 20.0, 20.0), 1.0);
        let at = |x: usize, y: usize| page[(y * 40 + x) * 4];
        assert_eq!((at(20, 13), at(20, 27), at(12, 20)), (0, 255, 255));
    }

    #[test]
    fn copied_rows_stay_on_the_surface() {
        let mut page = vec![255; 4 * 4 * 4];
        Surface::new(&mut page, 4, 4, 1.0).copy(-1, 2, 3, &[9; 3 * 5 * 4]);
        assert_eq!((page[2 * 16], page[2 * 16 + 4], page[2 * 16 + 8], page[16]), (9, 9, 255, 255));
    }
}
