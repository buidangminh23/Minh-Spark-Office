use crate::fields::{Fields, Raw};
use crate::filters::{filters_of, Filter};
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use image::metadata::Orientation;
use image::{DynamicImage, ImageDecoder, ImageReader};
use office_paint::Bitmap;
use std::io::Cursor;
use std::rc::Rc;
use std::sync::Arc;

const MOST_BYTES: usize = 40 * 1024 * 1024;
const SMALLEST: f32 = 64.0;
const LARGEST: f32 = 2560.0;
const BYTES: usize = 4;
const MOST_HOLDERS: usize = 16;
const DATA: &str = "data:image/";

struct Kept {
    source: Raw,
    adjust: Option<Raw>,
    side: u32,
    natural: (f32, f32),
    bitmap: Rc<Bitmap>,
    used: u64,
}

#[derive(Clone)]
pub struct Picture {
    pub natural: (f32, f32),
    pub bitmap: Rc<Bitmap>,
}

#[derive(Default)]
pub struct Pictures {
    kept: Vec<Kept>,
    broken: Vec<Raw>,
    inner: Vec<(Raw, Raw)>,
    clock: u64,
}

fn bytes_of(url: &str) -> Option<Vec<u8>> {
    let (kind, data) = url.strip_prefix(DATA)?.split_once(',')?;
    if !kind.ends_with(";base64") {
        return None;
    }
    let compact = data.bytes().any(|byte| byte.is_ascii_whitespace()).then(|| data.split_ascii_whitespace().collect::<String>());
    STANDARD.decode(compact.as_deref().unwrap_or(data)).ok()
}

pub fn data_url(kind: &str, bytes: &[u8]) -> String {
    format!("data:{kind};base64,{}", STANDARD.encode(bytes))
}

pub fn is_readable(url: &str) -> bool {
    let size = || ImageReader::new(Cursor::new(bytes_of(url)?)).with_guessed_format().ok()?.into_dimensions().ok();
    size().is_some_and(|(width, height)| width > 0 && height > 0)
}

pub fn mime_of(url: &str) -> Option<&str> {
    url.strip_prefix("data:")?.split_once(';').map(|(kind, _)| kind)
}

pub fn size_of(url: &str) -> Option<(u32, u32)> {
    let mut decoder = ImageReader::new(Cursor::new(bytes_of(url)?)).with_guessed_format().ok()?.into_decoder().ok()?;
    let (width, height) = decoder.dimensions();
    let is_turned = matches!(decoder.orientation().ok(), Some(Orientation::Rotate90 | Orientation::Rotate270 | Orientation::Rotate90FlipH | Orientation::Rotate270FlipH));
    Some(if is_turned { (height, width) } else { (width, height) }).filter(|(width, height)| *width > 0 && *height > 0)
}

pub fn decoded(url: &str) -> Option<DynamicImage> {
    let mut decoder = ImageReader::new(Cursor::new(bytes_of(url)?)).with_guessed_format().ok()?.into_decoder().ok()?;
    let orientation = decoder.orientation().ok();
    let mut image = DynamicImage::from_decoder(decoder).ok()?;
    if let Some(orientation) = orientation {
        image.apply_orientation(orientation);
    }
    Some(image)
}

fn is_same(one: Option<&Raw>, two: Option<&Raw>) -> bool {
    match (one, two) {
        (Some(one), Some(two)) => Arc::ptr_eq(one, two),
        (None, None) => true,
        _ => false,
    }
}

fn read(url: &str, side: u32, drawn: f32, filters: &[Filter]) -> Option<Picture> {
    let image = decoded(url)?;
    let natural = (image.width() as f32, image.height() as f32);
    let shrink = side as f32 / natural.0.max(natural.1);
    let image = if shrink < 1.0 { image.thumbnail_exact(((natural.0 * shrink) as u32).max(1), ((natural.1 * shrink) as u32).max(1)) } else { image };
    let (width, height) = (image.width(), image.height());
    let mut pixels = image.into_rgba8().into_raw();
    for filter in filters {
        filter.apply(&mut pixels, width as usize, width.max(height) as f32 / drawn);
    }
    Some(Picture { natural, bitmap: Bitmap::from_straight(width, height, pixels)?.into() })
}

impl Pictures {
    pub fn get(&mut self, source: &Raw, adjust: Option<&Raw>, drawn: f32, scale: f32) -> Option<Picture> {
        self.clock += 1;
        let side = (drawn * scale).clamp(SMALLEST, LARGEST) as u32;
        let side = side.next_power_of_two().min(LARGEST as u32);
        let enough = |kept: &Kept| kept.side >= side || kept.natural.0.max(kept.natural.1) <= kept.side as f32;
        let known = |kept: &&mut Kept| Arc::ptr_eq(&kept.source, source) && is_same(kept.adjust.as_ref(), adjust) && enough(kept);
        if let Some(kept) = self.kept.iter_mut().find(known) {
            kept.used = self.clock;
            return Some(Picture { natural: kept.natural, bitmap: kept.bitmap.clone() });
        }
        self.load(source, adjust, drawn, side)
    }

    pub fn source_of(&mut self, holder: &Raw, read: impl FnOnce() -> Option<Raw>) -> Option<Raw> {
        if let Some((_, source)) = self.inner.iter().find(|(known, _)| Arc::ptr_eq(known, holder)) {
            return Some(source.clone());
        }
        let source = read()?;
        self.inner.push((holder.clone(), source.clone()));
        if self.inner.len() > MOST_HOLDERS {
            self.inner.remove(0);
        }
        Some(source)
    }

    fn load(&mut self, source: &Raw, adjust: Option<&Raw>, drawn: f32, side: u32) -> Option<Picture> {
        if self.broken.iter().any(|broken| Arc::ptr_eq(broken, source)) {
            return None;
        }
        let filters = adjust.and_then(|raw| Fields::parse(raw.get()).ok()).map(|adjust| filters_of(&adjust)).unwrap_or_default();
        let url: Option<String> = serde_json::from_str(source.get()).ok();
        let Some(picture) = url.and_then(|url| read(&url, side, drawn, &filters)) else {
            self.broken.push(source.clone());
            return None;
        };
        self.keep(Kept { source: source.clone(), adjust: adjust.cloned(), side, natural: picture.natural, bitmap: picture.bitmap.clone(), used: self.clock });
        Some(picture)
    }

    fn keep(&mut self, new: Kept) {
        self.kept.retain(|kept| !(Arc::ptr_eq(&kept.source, &new.source) && is_same(kept.adjust.as_ref(), new.adjust.as_ref())));
        self.kept.push(new);
        self.kept.sort_by_key(|kept| kept.used);
        while self.size() > MOST_BYTES && self.kept.len() > 1 {
            self.kept.remove(0);
        }
    }

    pub fn size(&self) -> usize {
        self.kept.iter().map(|kept| kept.bitmap.width() as usize * kept.bitmap.height() as usize * BYTES).sum()
    }

    pub fn clear(&mut self) {
        self.kept.clear();
        self.broken.clear();
        self.inner.clear();
    }
}
