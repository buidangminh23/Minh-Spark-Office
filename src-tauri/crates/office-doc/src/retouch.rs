use crate::pictures::upright;
use crate::support::is_embedded;
use crate::vector;
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use image::codecs::jpeg::JpegEncoder;
use image::{DynamicImage, ImageFormat, RgbaImage};
use office_paint::Bitmap;
use std::io::Cursor;

pub const MOST_CROP: f64 = 45.0;
const WHOLE: f64 = 100.0;
const JPEG: &str = "data:image/jpeg";
pub(crate) const PLAIN_QUALITY: u8 = 92;
const SOLID: f32 = 255.0;
const MIDDLE: f32 = 127.5;
const LARGEST_DRAWING: f32 = 4096.0;

type Mix = [[f32; 3]; 3];

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Retouch {
    pub quarters: u8,
    pub flips: (bool, bool),
    pub crop: [f64; 4],
    pub brightness: f32,
    pub contrast: f32,
    pub saturation: f32,
    pub gray: f32,
    pub sepia: f32,
    pub blur: f32,
}

impl Default for Retouch {
    fn default() -> Self {
        Self { quarters: 0, flips: (false, false), crop: [0.0; 4], brightness: 1.0, contrast: 1.0, saturation: 1.0, gray: 0.0, sepia: 0.0, blur: 0.0 }
    }
}

impl Retouch {
    pub fn reshapes(&self) -> bool {
        self.quarters % 2 == 1 || self.crop.iter().any(|side| *side > 0.0)
    }

    fn mixes(&self) -> Vec<Mix> {
        let mut mixes = Vec::new();
        if self.saturation != 1.0 {
            mixes.push(saturated(self.saturation.max(0.0)));
        }
        if self.gray > 0.0 {
            mixes.push(saturated(1.0 - self.gray.min(1.0)));
        }
        if self.sepia > 0.0 {
            mixes.push(browned(1.0 - self.sepia.min(1.0)));
        }
        mixes
    }
}

fn saturated(share: f32) -> Mix {
    const WEIGHTS: [f32; 3] = [0.213, 0.715, 0.072];
    std::array::from_fn(|row| std::array::from_fn(|column| WEIGHTS[column] * (1.0 - share) + if row == column { share } else { 0.0 }))
}

fn browned(kept: f32) -> Mix {
    const BROWN: Mix = [[0.393, 0.769, 0.189], [0.349, 0.686, 0.168], [0.272, 0.534, 0.131]];
    std::array::from_fn(|row| std::array::from_fn(|column| BROWN[row][column] * (1.0 - kept) + if row == column { kept } else { 0.0 }))
}

fn recolor(image: &mut RgbaImage, retouch: &Retouch) {
    let mixes = retouch.mixes();
    if mixes.is_empty() && retouch.brightness == 1.0 && retouch.contrast == 1.0 {
        return;
    }
    for pixel in image.pixels_mut() {
        let mut color: [f32; 3] = std::array::from_fn(|at| {
            let bright = (f32::from(pixel[at]) * retouch.brightness).clamp(0.0, SOLID);
            ((bright - MIDDLE) * retouch.contrast + MIDDLE).clamp(0.0, SOLID)
        });
        for mix in &mixes {
            color = mix.map(|row| row.iter().zip(color).map(|(share, part)| share * part).sum::<f32>().clamp(0.0, SOLID));
        }
        (0..3).for_each(|at| pixel[at] = color[at].round() as u8);
    }
}

fn weigh(image: &mut RgbaImage, change: fn(f32, f32) -> f32) {
    for pixel in image.pixels_mut().filter(|pixel| pixel[3] < u8::MAX) {
        let cover = f32::from(pixel[3]) / SOLID;
        (0..3).for_each(|at| pixel[at] = change(f32::from(pixel[at]), cover).round().clamp(0.0, SOLID) as u8);
    }
}

fn lighten(part: f32, cover: f32) -> f32 {
    if cover > 0.0 { part / cover } else { 0.0 }
}

fn blurred(mut image: RgbaImage, spread: f32) -> RgbaImage {
    if spread.is_nan() || spread <= 0.0 {
        return image;
    }
    weigh(&mut image, |part, cover| part * cover);
    let mut image = image::imageops::fast_blur(&image, spread);
    weigh(&mut image, lighten);
    image
}

pub(crate) fn opened(source: &str) -> Option<DynamicImage> {
    if !source.starts_with(vector::PREFIX) {
        return upright(source).filter(|_| is_embedded(source));
    }
    let (width, height) = vector::size(source)?;
    let side = |length: f32| length.round().clamp(1.0, LARGEST_DRAWING) as u32;
    straight(&vector::draw(source, (side(width), side(height)))?).map(DynamicImage::from)
}

fn straight(bitmap: &Bitmap) -> Option<RgbaImage> {
    let mut image = RgbaImage::from_raw(bitmap.width(), bitmap.height(), bitmap.pixels().to_vec())?;
    weigh(&mut image, lighten);
    Some(image)
}

pub(crate) fn from_bitmap(bitmap: &Bitmap) -> Option<String> {
    written(straight(bitmap)?, None)
}

fn cropped(image: DynamicImage, sides: [f64; 4]) -> DynamicImage {
    let [left, right, top, bottom] = sides.map(|side| side.clamp(0.0, MOST_CROP) / WHOLE);
    let (width, height) = (f64::from(image.width()), f64::from(image.height()));
    let kept = |length: f64, cut: f64| (length * (1.0 - cut)).round().max(1.0) as u32;
    image.crop_imm((width * left).round() as u32, (height * top).round() as u32, kept(width, left + right), kept(height, top + bottom))
}

fn turned(image: DynamicImage, retouch: &Retouch) -> DynamicImage {
    let image = if retouch.flips.0 { image.fliph() } else { image };
    let image = if retouch.flips.1 { image.flipv() } else { image };
    match retouch.quarters % 4 {
        1 => image.rotate90(),
        2 => image.rotate180(),
        3 => image.rotate270(),
        _ => image,
    }
}

pub(crate) fn written(image: RgbaImage, quality: Option<u8>) -> Option<String> {
    let mut bytes = Cursor::new(Vec::new());
    let image = DynamicImage::from(image);
    if let Some(quality) = quality {
        JpegEncoder::new_with_quality(&mut bytes, quality).encode_image(&image.into_rgb8()).ok()?;
    } else {
        image.write_to(&mut bytes, ImageFormat::Png).ok()?;
    }
    let head = if quality.is_some() { JPEG } else { "data:image/png" };
    Some(format!("{head};base64,{}", STANDARD.encode(bytes.into_inner())))
}

pub fn retouched(source: &str, retouch: &Retouch) -> Option<String> {
    let mut image = turned(cropped(opened(source)?, retouch.crop), retouch).into_rgba8();
    recolor(&mut image, retouch);
    written(blurred(image, retouch.blur), source.starts_with(JPEG).then_some(PLAIN_QUALITY))
}

#[cfg(test)]
mod tests {
    use super::*;

    const RED: [u8; 4] = [255, 0, 0, 255];
    const BLUE: [u8; 4] = [0, 0, 255, 255];

    fn sample() -> String {
        let image = RgbaImage::from_fn(20, 10, |x, _| image::Rgba(if x < 10 { RED } else { BLUE }));
        written(image, None).unwrap()
    }

    fn pixels(retouch: Retouch) -> RgbaImage {
        upright(&retouched(&sample(), &retouch).unwrap()).unwrap().into_rgba8()
    }

    #[test]
    fn a_picture_is_cropped_flipped_and_turned() {
        let plain = pixels(Retouch::default());
        assert_eq!((plain.dimensions(), plain[(0, 0)].0, plain[(19, 0)].0), ((20, 10), RED, BLUE));
        let cut = pixels(Retouch { crop: [40.0, 0.0, 0.0, 20.0], ..Retouch::default() });
        assert_eq!((cut.dimensions(), cut[(1, 0)].0, cut[(2, 0)].0), ((12, 8), RED, BLUE));
        let turned = pixels(Retouch { quarters: 1, flips: (true, false), ..Retouch::default() });
        assert_eq!((turned.dimensions(), turned[(0, 0)].0, turned[(0, 19)].0), ((10, 20), BLUE, RED));
    }

    #[test]
    fn colours_change_the_way_the_web_filters_do() {
        let first = |retouch: Retouch| pixels(retouch)[(0, 0)].0;
        assert_eq!(first(Retouch { brightness: 0.5, ..Retouch::default() }), [128, 0, 0, 255]);
        assert_eq!(first(Retouch { contrast: 0.0, ..Retouch::default() }), [128, 128, 128, 255]);
        assert_eq!(first(Retouch { gray: 1.0, ..Retouch::default() }), [54, 54, 54, 255]);
        assert_eq!(first(Retouch { saturation: 0.0, ..Retouch::default() }), [54, 54, 54, 255]);
        assert_eq!(first(Retouch { sepia: 1.0, ..Retouch::default() }), [100, 89, 69, 255]);
        let soft = pixels(Retouch { blur: 2.0, ..Retouch::default() })[(10, 5)];
        assert!(soft[0] > 60 && soft[2] > 60 && soft[3] == 255, "{soft:?}");
    }

    #[test]
    fn the_file_kind_is_kept_and_bad_sources_are_refused() {
        let photo = written(RgbaImage::from_pixel(8, 8, image::Rgba(RED)), Some(PLAIN_QUALITY)).unwrap();
        assert!(retouched(&photo, &Retouch::default()).unwrap().starts_with("data:image/jpeg;base64,"));
        let drawing = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='30' height='20'%3E%3Crect width='30' height='20' fill='red'/%3E%3C/svg%3E";
        let drawn = upright(&retouched(drawing, &Retouch { quarters: 3, ..Retouch::default() }).unwrap()).unwrap().into_rgba8();
        assert_eq!((drawn.dimensions(), drawn[(10, 10)].0), ((20, 30), RED));
        for source in ["", "https://example.com/a.png", "data:image/png;base64,AAAA", "data:image/svg+xml,%3Csvg"] {
            assert_eq!(retouched(source, &Retouch::default()), None, "{source}");
        }
        let odd = Retouch { crop: [f64::NAN, 900.0, -4.0, 45.0], brightness: f32::NAN, blur: f32::NAN, quarters: 9, ..Retouch::default() };
        assert!(retouched(&sample(), &odd).is_some());
    }
}
