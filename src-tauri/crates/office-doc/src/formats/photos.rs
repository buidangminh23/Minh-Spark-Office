use super::Part;
use crate::inline::Picture;
use crate::pictures::{dimensions, upright};
use crate::vector;
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use image::{DynamicImage, ImageFormat, RgbaImage};
use office_paint::Bitmap;
use std::collections::HashMap;
use std::io::Cursor;

const DRAWING_SCALE: f32 = 2.0;
const LEAST_SIDE: f32 = 1.0;
const OPAQUE: u32 = 255;
pub(super) const PNG: &str = "png";
pub(super) const JPEG: &str = "jpg";
const KEPT: [(&str, &str); 3] = [("data:image/png;base64,", PNG), ("data:image/jpeg;base64,", JPEG), ("data:image/jpg;base64,", JPEG)];

#[derive(Clone)]
pub(super) struct Photo {
    pub bytes: Vec<u8>,
    pub ending: &'static str,
    pub natural: (f32, f32),
}

pub(super) fn mime(ending: &str) -> &'static str {
    if ending == JPEG { "image/jpeg" } else { "image/png" }
}

fn straight(bitmap: &Bitmap) -> Option<DynamicImage> {
    let mut pixels = bitmap.pixels().to_vec();
    for pixel in pixels.as_chunks_mut::<4>().0 {
        let alpha = u32::from(pixel[3]);
        if alpha > 0 && alpha < OPAQUE {
            pixel[..3].iter_mut().for_each(|channel| *channel = (u32::from(*channel) * OPAQUE / alpha).min(OPAQUE) as u8);
        }
    }
    RgbaImage::from_raw(bitmap.width(), bitmap.height(), pixels).map(DynamicImage::ImageRgba8)
}

impl Photo {
    pub fn of(picture: &Picture) -> Option<Self> {
        let source = picture.source()?;
        let natural = dimensions(picture)?;
        if let Some((head, ending)) = KEPT.iter().find(|(head, _)| source.starts_with(head)) {
            return Some(Self { bytes: STANDARD.decode(&source[head.len()..]).ok()?, ending, natural });
        }
        let image = if source.starts_with(vector::PREFIX) {
            let side = |side: f32| (side * DRAWING_SCALE).ceil().max(LEAST_SIDE) as u32;
            straight(&vector::draw(source, (side(natural.0), side(natural.1)))?)?
        } else {
            upright(source)?
        };
        let mut bytes = Vec::new();
        image.write_to(&mut Cursor::new(&mut bytes), ImageFormat::Png).ok()?;
        Some(Self { bytes, ending: PNG, natural })
    }

    pub fn shown(&self, picture: &Picture, room: f32) -> (f32, f32) {
        shown(picture, self.natural, room)
    }
}

pub(super) fn shown(picture: &Picture, (across, down): (f32, f32), room: f32) -> (f32, f32) {
    let share = picture.attrs.text("width").and_then(|width| width.trim().strip_suffix('%')?.trim().parse::<f32>().ok()).map(|share| room * share / 100.0);
    let positive = |key: &str| picture.attrs.number(key).filter(|side| *side > 0.0).map(|side| side as f32);
    let width = share.or_else(|| positive("width")).unwrap_or(across).max(LEAST_SIDE);
    let height = positive("height").unwrap_or(width * down / across);
    let fit = (room / width).min(1.0);
    (width * fit, height * fit)
}

pub(super) struct Gallery {
    folder: &'static str,
    stem: &'static str,
    known: HashMap<String, (String, Photo)>,
    pub parts: Vec<Part>,
}

impl Gallery {
    pub fn new(folder: &'static str, stem: &'static str) -> Self {
        Self { folder, stem, known: HashMap::new(), parts: Vec::new() }
    }

    pub fn place(&mut self, picture: &Picture) -> Option<(String, Photo)> {
        let source = picture.source()?;
        if let Some(known) = self.known.get(source) {
            return Some(known.clone());
        }
        let mut photo = Photo::of(picture)?;
        let path = format!("{}{}{}.{}", self.folder, self.stem, self.parts.len() + 1, photo.ending);
        self.parts.push((path.clone(), std::mem::take(&mut photo.bytes)));
        self.known.insert(source.to_owned(), (path.clone(), photo.clone()));
        Some((path, photo))
    }
}

pub(super) fn alt(picture: &Picture) -> String {
    picture.attrs.text("alt").unwrap_or_default()
}
