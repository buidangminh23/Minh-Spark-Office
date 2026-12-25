use crate::inline::Picture;
use crate::vector;
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use image::imageops::FilterType;
use image::metadata::Orientation;
use image::{DynamicImage, ImageDecoder, ImageReader, Limits};
use office_paint::Bitmap;
use std::collections::HashMap;
use std::io::Cursor;
use std::sync::Arc;

const UNREADABLE: (f32, f32) = (120.0, 90.0);
const KEPT_BYTES: usize = 24 * 1024 * 1024;
const LARGEST_DECODE: u64 = 256 * 1024 * 1024;

struct Shown {
    picture: Arc<Picture>,
    size: (u32, u32),
    bitmap: Option<Bitmap>,
    used: u64,
}

#[derive(Default)]
pub struct Pictures {
    natural: HashMap<usize, (Arc<Picture>, (f32, f32))>,
    shown: HashMap<usize, Shown>,
    clock: u64,
}

fn key(picture: &Arc<Picture>) -> usize {
    Arc::as_ptr(picture) as usize
}

fn drawing(picture: &Picture) -> Option<&str> {
    picture.source().filter(|source| source.starts_with(vector::PREFIX))
}

fn bytes(source: &str) -> Option<Vec<u8>> {
    let (_, data) = source.split_once(',')?;
    STANDARD.decode(data).ok()
}

fn turned(bytes: &[u8]) -> Option<(impl ImageDecoder + '_, Orientation)> {
    let mut reader = ImageReader::new(Cursor::new(bytes)).with_guessed_format().ok()?;
    let mut limits = Limits::default();
    limits.max_alloc = Some(LARGEST_DECODE);
    reader.limits(limits);
    let mut decoder = reader.into_decoder().ok()?;
    let orientation = decoder.orientation().unwrap_or(Orientation::NoTransforms);
    Some((decoder, orientation))
}

pub(crate) fn dimensions(picture: &Picture) -> Option<(f32, f32)> {
    if let Some(source) = drawing(picture) {
        return vector::size(source);
    }
    let bytes = bytes(picture.source()?)?;
    let (decoder, orientation) = turned(&bytes)?;
    let (width, height) = decoder.dimensions();
    let sideways = matches!(orientation, Orientation::Rotate90 | Orientation::Rotate270 | Orientation::Rotate90FlipH | Orientation::Rotate270FlipH);
    let (width, height) = (width.max(1) as f32, height.max(1) as f32);
    Some(if sideways { (height, width) } else { (width, height) })
}

pub(crate) fn upright(source: &str) -> Option<DynamicImage> {
    let bytes = bytes(source)?;
    let (decoder, orientation) = turned(&bytes)?;
    let mut image = DynamicImage::from_decoder(decoder).ok()?;
    image.apply_orientation(orientation);
    Some(image)
}

fn decode(picture: &Picture, (width, height): (u32, u32)) -> Option<Bitmap> {
    if let Some(source) = drawing(picture) {
        return vector::draw(source, (width, height));
    }
    let mut image = upright(picture.source()?)?;
    if image.width() > width || image.height() > height {
        image = image.resize_exact(width.max(1), height.max(1), FilterType::Triangle);
    }
    let pixels = image.into_rgba8();
    Bitmap::from_straight(pixels.width(), pixels.height(), pixels.into_raw())
}

impl Pictures {
    pub fn natural(&mut self, picture: &Arc<Picture>) -> (f32, f32) {
        if picture.attrs.number("width").is_some() && picture.attrs.number("height").is_some() {
            return UNREADABLE;
        }
        self.shape(picture)
    }

    pub fn shape(&mut self, picture: &Arc<Picture>) -> (f32, f32) {
        self.natural.entry(key(picture)).or_insert_with(|| (picture.clone(), dimensions(picture).unwrap_or(UNREADABLE))).1
    }

    pub fn bitmap(&mut self, picture: &Arc<Picture>, size: (u32, u32)) -> Option<&Bitmap> {
        self.clock += 1;
        let clock = self.clock;
        let shown = self.shown.entry(key(picture)).or_insert_with(|| Shown { picture: picture.clone(), size: (0, 0), bitmap: None, used: clock });
        shown.used = clock;
        if shown.size != size {
            shown.bitmap = decode(picture, size);
            shown.size = size;
        }
        shown.bitmap.as_ref()
    }

    pub fn trim(&mut self) {
        self.natural.retain(|_, known| Arc::strong_count(&known.0) > 1);
        self.shown.retain(|_, shown| Arc::strong_count(&shown.picture) > 1);
        let weight = |shown: &Shown| shown.bitmap.as_ref().map_or(0, |bitmap| bitmap.pixels().len());
        let mut newest: Vec<(u64, usize, usize)> = self.shown.iter().map(|(key, shown)| (shown.used, *key, weight(shown))).collect();
        newest.sort_unstable_by(|left, right| right.cmp(left));
        let mut total = 0;
        for (index, (_, key, weight)) in newest.into_iter().enumerate() {
            total += weight;
            if index > 0 && total > KEPT_BYTES {
                self.shown.remove(&key);
            }
        }
    }
}
