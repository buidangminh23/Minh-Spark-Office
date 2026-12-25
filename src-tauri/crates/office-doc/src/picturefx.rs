use crate::retouch::{opened, written, PLAIN_QUALITY};
use image::imageops::FilterType;
use image::{DynamicImage, RgbaImage};

const SOLID: f32 = 255.0;
const FARTHEST: f32 = 441.0;
const SAME_COLOR: f32 = 12.0;
const WHOLE: f32 = 100.0;
const SMALL_QUALITY: u8 = 85;
const JPEG: &str = "data:image/jpeg";
const POSTER_STEP: f32 = SOLID / 4.0;
const TILES: f32 = 40.0;
const LEAST_TILE: u32 = 4;
const SOFT_SHARE: f32 = 0.12;
const GLOW: f32 = 0.45;

type Ink = [f32; 3];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Effect {
    Pencil,
    Charcoal,
    Poster,
    Mosaic,
    Emboss,
    Negative,
    Glow,
    SoftEdges,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Touch {
    NoBackdrop(f32),
    Fade(f32),
    Effect(Effect),
    Shrink(u32),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TouchFault {
    Unreadable,
    NoBackdrop,
    AlreadySmall,
}

fn ink_of(image: &RgbaImage, x: u32, y: u32) -> Ink {
    let pixel = image.get_pixel(x, y).0;
    std::array::from_fn(|at| f32::from(pixel[at]))
}

fn apart(one: Ink, two: Ink) -> f32 {
    one.iter().zip(two).map(|(one, two)| (one - two).powi(2)).sum::<f32>().sqrt()
}

fn byte(value: f32) -> u8 {
    value.round().clamp(0.0, SOLID) as u8
}

fn border_inks(image: &RgbaImage) -> Vec<Ink> {
    let (right, bottom, middle) = (image.width() - 1, image.height() - 1, image.width() / 2);
    let mut inks: Vec<Ink> = Vec::new();
    for (x, y) in [(0, 0), (right, 0), (0, bottom), (right, bottom), (middle, 0), (middle, bottom)] {
        let ink = ink_of(image, x, y);
        if inks.iter().all(|known| apart(*known, ink) >= SAME_COLOR) {
            inks.push(ink);
        }
    }
    inks
}

fn clear_backdrop(image: &mut RgbaImage, tolerance: f32) -> bool {
    let (width, height) = image.dimensions();
    let (inks, limit) = (border_inks(image), tolerance.max(1.0) / WHOLE * FARTHEST);
    let mut seen = vec![false; width as usize * height as usize];
    let sides = (0..height).flat_map(|y| [(0, y), (width - 1, y)]);
    let mut waiting: Vec<(u32, u32)> = (0..width).flat_map(|x| [(x, 0), (x, height - 1)]).chain(sides).collect();
    let mut cleared = false;
    while let Some((x, y)) = waiting.pop() {
        let place = y as usize * width as usize + x as usize;
        if std::mem::replace(&mut seen[place], true) || image.get_pixel(x, y)[3] == 0 {
            continue;
        }
        let ink = ink_of(image, x, y);
        if inks.iter().all(|border| apart(*border, ink) > limit) {
            continue;
        }
        image.get_pixel_mut(x, y)[3] = 0;
        cleared = true;
        waiting.extend((x > 0).then(|| (x - 1, y)));
        waiting.extend((x + 1 < width).then(|| (x + 1, y)));
        waiting.extend((y > 0).then(|| (x, y - 1)));
        waiting.extend((y + 1 < height).then(|| (x, y + 1)));
    }
    cleared
}

struct Grays {
    width: usize,
    height: usize,
    values: Vec<f32>,
}

impl Grays {
    fn of(image: &RgbaImage) -> Self {
        let gray = |pixel: &image::Rgba<u8>| 0.299 * f32::from(pixel[0]) + 0.587 * f32::from(pixel[1]) + 0.114 * f32::from(pixel[2]);
        Self { width: image.width() as usize, height: image.height() as usize, values: image.pixels().map(gray).collect() }
    }

    fn at(&self, x: usize, y: usize) -> f32 {
        self.values[y * self.width + x]
    }

    fn edge(&self, x: usize, y: usize) -> f32 {
        if x == 0 || y == 0 || x + 1 >= self.width || y + 1 >= self.height {
            return 0.0;
        }
        let across = |x: usize| self.at(x, y - 1) + 2.0 * self.at(x, y) + self.at(x, y + 1);
        let down = |y: usize| self.at(x - 1, y) + 2.0 * self.at(x, y) + self.at(x + 1, y);
        (across(x + 1) - across(x - 1)).hypot(down(y + 1) - down(y - 1)).min(SOLID)
    }

    fn raised(&self, x: usize, y: usize) -> f32 {
        let before = if x > 0 && y > 0 { self.at(x - 1, y - 1) } else { self.at(x, y) };
        128.0 + (self.at(x, y) - before) * 2.0
    }
}

fn tiled(image: &mut RgbaImage) {
    let (width, height) = image.dimensions();
    let side = ((width.min(height) as f32 / TILES).round() as u32).max(LEAST_TILE);
    for top in (0..height).step_by(side as usize) {
        for left in (0..width).step_by(side as usize) {
            let spots = || (top..height.min(top + side)).flat_map(move |y| (left..width.min(left + side)).map(move |x| (x, y)));
            let count = spots().count() as f32;
            let sum = spots().map(|(x, y)| ink_of(image, x, y)).fold([0.0; 3], |sum: Ink, ink| std::array::from_fn(|at| sum[at] + ink[at]));
            spots().for_each(|(x, y)| (0..3).for_each(|at| image.get_pixel_mut(x, y)[at] = byte(sum[at] / count)));
        }
    }
}

fn softened(image: &mut RgbaImage) {
    let (width, height) = image.dimensions();
    let fade = ((width.min(height) as f32 * SOFT_SHARE).round() as u32).max(LEAST_TILE);
    for (x, y, pixel) in image.enumerate_pixels_mut() {
        let distance = x.min(y).min(width - 1 - x).min(height - 1 - y);
        if distance < fade {
            pixel[3] = byte(f32::from(pixel[3]) * distance as f32 / fade as f32);
        }
    }
}

fn apply(image: &mut RgbaImage, effect: Effect) {
    match effect {
        Effect::Mosaic => return tiled(image),
        Effect::SoftEdges => return softened(image),
        _ => {}
    }
    let grays = Grays::of(image);
    for (x, y, pixel) in image.enumerate_pixels_mut() {
        let (x, y) = (x as usize, y as usize);
        let gray = grays.at(x, y);
        let flat = match effect {
            Effect::Pencil => Some(SOLID - grays.edge(x, y) * 1.6),
            Effect::Charcoal => Some(gray * 0.55 - grays.edge(x, y) * 0.9 + 60.0),
            Effect::Emboss => Some(grays.raised(x, y)),
            _ => None,
        };
        for at in 0..3 {
            let own = f32::from(pixel[at]);
            pixel[at] = byte(match effect {
                Effect::Negative => SOLID - own,
                Effect::Poster => (own / POSTER_STEP).round() * POSTER_STEP,
                Effect::Glow => own + (SOLID - own) * gray / SOLID * GLOW,
                _ => flat.unwrap_or(own),
            });
        }
    }
}

fn shrunk(source: &str, image: DynamicImage, longest: u32) -> Result<String, TouchFault> {
    let image = if image.width().max(image.height()) > longest { image.resize(longest, longest, FilterType::Lanczos3) } else { image }.into_rgba8();
    let is_solid = image.pixels().all(|pixel| pixel[3] == u8::MAX);
    let smaller = written(image, is_solid.then_some(SMALL_QUALITY)).ok_or(TouchFault::Unreadable)?;
    if smaller.len() < source.len() { Ok(smaller) } else { Err(TouchFault::AlreadySmall) }
}

pub fn touched(source: &str, touch: Touch) -> Result<String, TouchFault> {
    let image = opened(source).ok_or(TouchFault::Unreadable)?;
    if let Touch::Shrink(longest) = touch {
        return shrunk(source, image, longest);
    }
    let mut image = image.into_rgba8();
    let mut as_photo = false;
    match touch {
        Touch::NoBackdrop(tolerance) if !clear_backdrop(&mut image, tolerance) => return Err(TouchFault::NoBackdrop),
        Touch::Fade(share) => image.pixels_mut().for_each(|pixel| pixel[3] = byte(f32::from(pixel[3]) * (1.0 - share.clamp(0.0, 1.0)))),
        Touch::Effect(effect) => {
            apply(&mut image, effect);
            as_photo = effect != Effect::SoftEdges && source.starts_with(JPEG);
        }
        _ => {}
    }
    written(image, as_photo.then_some(PLAIN_QUALITY)).ok_or(TouchFault::Unreadable)
}

#[cfg(test)]
mod tests {
    use super::*;

    const WHITE: [u8; 4] = [255, 255, 255, 255];
    const RED: [u8; 4] = [200, 0, 0, 255];

    fn sample() -> String {
        let inside = |side: u32| (10..30).contains(&side);
        written(RgbaImage::from_fn(40, 40, |x, y| image::Rgba(if inside(x) && inside(y) { RED } else { WHITE })), None).unwrap()
    }

    fn pixels(touch: Touch) -> RgbaImage {
        opened(&touched(&sample(), touch).unwrap()).unwrap().into_rgba8()
    }

    #[test]
    fn the_backdrop_goes_and_the_thing_stays() {
        let cleared = pixels(Touch::NoBackdrop(18.0));
        assert_eq!((cleared[(0, 0)][3], cleared[(39, 20)][3], cleared[(20, 20)].0), (0, 0, RED));
        let again = written(cleared, None).unwrap();
        assert_eq!(touched(&again, Touch::NoBackdrop(18.0)), Err(TouchFault::NoBackdrop));
        assert_eq!(touched("https://example.com/a.png", Touch::Fade(0.3)), Err(TouchFault::Unreadable));
    }

    #[test]
    fn pictures_fade_and_take_effects() {
        assert_eq!(pixels(Touch::Fade(0.6))[(20, 20)].0, [200, 0, 0, 102]);
        let at = |effect: Effect, x: u32| pixels(Touch::Effect(effect))[(x, 20)].0;
        assert_eq!(at(Effect::Negative, 20), [55, 255, 255, 255]);
        assert_eq!(at(Effect::Poster, 20), [191, 0, 0, 255]);
        assert_eq!(at(Effect::Emboss, 20), [128, 128, 128, 255]);
        assert_eq!((at(Effect::Pencil, 20), at(Effect::Pencil, 10)[0] < 40), (WHITE, true));
        assert_eq!((at(Effect::SoftEdges, 0)[3], at(Effect::SoftEdges, 20)[3]), (0, 255));
        assert_eq!(at(Effect::Mosaic, 9)[1], 128);
        assert!(at(Effect::Glow, 20)[1] > 20 && at(Effect::Charcoal, 20)[0] < 100);
    }

    #[test]
    fn a_large_picture_shrinks_and_a_small_one_is_left() {
        let noise = |x: u32, y: u32| image::Rgba([(x * 7 + y * 13) as u8, (x * y) as u8, (x ^ y) as u8, 255]);
        let large = written(RgbaImage::from_fn(300, 200, noise), None).unwrap();
        let small = touched(&large, Touch::Shrink(100)).unwrap();
        assert!(small.starts_with(JPEG) && small.len() < large.len());
        assert_eq!(opened(&small).unwrap().width(), 100);
        assert_eq!(touched(&sample(), Touch::Shrink(100)), Err(TouchFault::AlreadySmall));
    }
}
