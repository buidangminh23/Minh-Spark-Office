use crate::pictures::{data_url, decoded, mime_of};
use image::codecs::jpeg::JpegEncoder;
use image::codecs::webp::WebPEncoder;
use image::{DynamicImage, ExtendedColorType, ImageFormat, RgbaImage};
use std::collections::HashMap;
use std::io::Cursor;

const TOLERANCE: u32 = 48 * 3;
const PACKED: [&str; 3] = ["image/png", "image/jpeg", "image/webp"];
const QUALITY: u8 = 82;
const SAMPLE_SIDE: u32 = 96;
const SEEN_ALPHA: u8 = 128;
const PALEST: u8 = 235;
const BUCKET: u8 = 32;
const APART: u32 = 90;
const DARKEN: f32 = 0.72;
const NIGHT: [u8; 3] = [15, 23, 42];
const LIGHT: &str = "#F8FAFC";
const SHADES: [f32; 2] = [0.35, 0.6];
const DULL_SHARE: f32 = 0.08;

type Ink = [u8; 3];

fn distance(one: Ink, two: Ink) -> u32 {
    one.iter().zip(two).map(|(one, two)| u32::from(one.abs_diff(two))).sum()
}

fn ink_at(image: &RgbaImage, (x, y): (u32, u32)) -> Ink {
    let [red, green, blue, _] = image.get_pixel(x, y).0;
    [red, green, blue]
}

fn png_url(image: &RgbaImage) -> Option<String> {
    let mut bytes = Cursor::new(Vec::new());
    image.write_to(&mut bytes, ImageFormat::Png).ok()?;
    Some(data_url("image/png", bytes.get_ref()))
}

pub fn without_backdrop(url: &str) -> Option<String> {
    let mut image = decoded(url)?.into_rgba8();
    let (right, bottom) = (image.width().checked_sub(1)?, image.height().checked_sub(1)?);
    let mut seen = vec![false; image.width() as usize * image.height() as usize];
    let wide = image.width() as usize;
    for corner in [(0, 0), (right, 0), (0, bottom), (right, bottom)] {
        let paper = ink_at(&image, corner);
        let mut waiting = vec![corner];
        while let Some((x, y)) = waiting.pop() {
            let place = y as usize * wide + x as usize;
            if seen[place] || distance(ink_at(&image, (x, y)), paper) > TOLERANCE {
                continue;
            }
            seen[place] = true;
            image.get_pixel_mut(x, y).0[3] = 0;
            waiting.extend((x > 0).then(|| (x - 1, y)));
            waiting.extend((x < right).then(|| (x + 1, y)));
            waiting.extend((y > 0).then(|| (x, y - 1)));
            waiting.extend((y < bottom).then(|| (x, y + 1)));
        }
    }
    png_url(&image)
}

fn packed(image: &DynamicImage, is_photo: bool) -> Option<(&'static str, Vec<u8>)> {
    let mut bytes = Vec::new();
    let (width, height) = (image.width(), image.height());
    let is_solid = !image.color().has_alpha() || image.to_rgba8().pixels().all(|pixel| pixel.0[3] == u8::MAX);
    if is_photo || is_solid {
        JpegEncoder::new_with_quality(&mut bytes, QUALITY).encode(&image.to_rgb8(), width, height, ExtendedColorType::Rgb8).ok()?;
        return Some(("image/jpeg", bytes));
    }
    WebPEncoder::new_lossless(&mut bytes).encode(&image.to_rgba8(), width, height, ExtendedColorType::Rgba8).ok()?;
    Some(("image/webp", bytes))
}

pub fn compressed(url: &str, longest: u32) -> Option<String> {
    let kind = mime_of(url).filter(|kind| PACKED.contains(kind))?;
    let image = decoded(url)?;
    let image = if image.width().max(image.height()) > longest { image.resize(longest, longest, image::imageops::FilterType::Triangle) } else { image };
    let (packed_as, bytes) = packed(&image, kind == "image/jpeg")?;
    Some(data_url(packed_as, &bytes)).filter(|smaller| smaller.len() < url.len())
}

fn saturation(ink: Ink) -> f32 {
    let (most, least) = (ink.into_iter().max().unwrap_or(0), ink.into_iter().min().unwrap_or(0));
    if most == 0 { 0.0 } else { f32::from(most - least) / f32::from(most) }
}

fn mixed(ink: Ink, other: Ink, share: f32) -> Ink {
    std::array::from_fn(|index| (f32::from(ink[index]) * (1.0 - share) + f32::from(other[index]) * share).round() as u8)
}

fn hex([red, green, blue]: Ink) -> String {
    format!("#{red:02X}{green:02X}{blue:02X}")
}

fn ranked_inks(image: &RgbaImage) -> Vec<Ink> {
    let mut buckets: HashMap<Ink, ([u64; 3], u64)> = HashMap::new();
    for pixel in image.pixels().filter(|pixel| pixel.0[3] >= SEEN_ALPHA) {
        let [red, green, blue, _] = pixel.0;
        if red.min(green).min(blue) >= PALEST {
            continue;
        }
        let (sums, count) = buckets.entry([red / BUCKET, green / BUCKET, blue / BUCKET]).or_default();
        for (sum, value) in sums.iter_mut().zip([red, green, blue]) {
            *sum += u64::from(value);
        }
        *count += 1;
    }
    let mut inks: Vec<(Ink, f32)> = buckets.into_values().map(|(sums, count)| (sums.map(|sum| (sum / count) as u8), count as f32)).map(|(ink, count)| (ink, count * (DULL_SHARE + saturation(ink)))).collect();
    inks.sort_by(|one, two| two.1.total_cmp(&one.1).then(one.0.cmp(&two.0)));
    inks.into_iter().map(|(ink, _)| ink).collect()
}

pub fn logo_colors(url: &str) -> Option<[String; 5]> {
    let inks = ranked_inks(&decoded(url)?.thumbnail(SAMPLE_SIDE, SAMPLE_SIDE).into_rgba8());
    let mut chosen = vec![*inks.first()?];
    for ink in inks {
        if chosen.len() < 3 && chosen.iter().all(|known| distance(*known, ink) > APART) {
            chosen.push(ink);
        }
    }
    let primary = chosen[0];
    chosen.extend(SHADES.iter().map(|share| mixed(primary, NIGHT, *share)));
    Some([hex(primary), hex(chosen[1]), hex(chosen[2]), hex(mixed(primary, NIGHT, DARKEN)), LIGHT.to_owned()])
}
