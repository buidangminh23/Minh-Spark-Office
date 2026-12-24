use crate::surface::{Color, Surface};
use parley::{FontData, GlyphRun};
use std::collections::HashMap;
use std::hash::{DefaultHasher, Hash, Hasher};
use swash::scale::{image::Content, Render, ScaleContext, Source, StrikeWith};
use swash::zeno::{Angle, Format, Transform, Vector};
use swash::FontRef;

const SUBPIXEL_STEPS: f32 = 4.0;
const MAX_CACHED_BYTES: usize = 4 * 1024 * 1024;
const EMBOLDEN_PER_EM: f32 = 1.0 / 48.0;

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
struct Key {
    font: (u64, u32),
    glyph: u16,
    size: u32,
    step: u8,
    embolden: bool,
    skew: u32,
    coords: u64,
}

struct Glyph {
    left: i32,
    top: i32,
    width: u32,
    colored: bool,
    data: Box<[u8]>,
}

#[derive(Default)]
pub struct GlyphCache {
    context: ScaleContext,
    glyphs: HashMap<Key, Glyph>,
    bytes: usize,
}

impl GlyphCache {
    pub fn draw(&mut self, surface: &mut Surface, run: &GlyphRun<Color>, x: f32, y: f32) {
        let color = run.style().brush;
        let font = run.run();
        let synthesis = font.synthesis();
        let coords: Vec<i16> = font.normalized_coords().iter().map(|coord| coord.to_bits()).collect();
        let shape = Key {
            font: (font.font().data.id(), font.font().index),
            glyph: 0,
            size: font.font_size().to_bits(),
            step: 0,
            embolden: synthesis.embolden(),
            skew: synthesis.skew().unwrap_or(0.0).to_bits(),
            coords: fingerprint(&coords),
        };
        for glyph in run.positioned_glyphs() {
            let Ok(id) = u16::try_from(glyph.id) else { continue };
            let left = x + glyph.x;
            let step = ((left - left.floor()) * SUBPIXEL_STEPS) as u8;
            let key = Key { glyph: id, step, ..shape };
            self.ensure(key, font.font(), &coords);
            let Some(image) = self.glyphs.get(&key) else { continue };
            if image.width == 0 {
                continue;
            }
            let (left, top) = (left.floor() as i32 + image.left, (y + glyph.y).round() as i32 - image.top);
            if image.colored {
                surface.picture(left, top, image.width, &image.data);
            } else {
                surface.mask(left, top, image.width, &image.data, color);
            }
        }
    }

    fn ensure(&mut self, key: Key, font: &FontData, coords: &[i16]) {
        if self.glyphs.contains_key(&key) {
            return;
        }
        if self.bytes > MAX_CACHED_BYTES {
            self.glyphs.clear();
            self.bytes = 0;
        }
        let glyph = render(&mut self.context, key, font, coords).unwrap_or(Glyph { left: 0, top: 0, width: 0, colored: false, data: Box::default() });
        self.bytes += glyph.data.len() + size_of::<Glyph>() + size_of::<Key>();
        self.glyphs.insert(key, glyph);
    }
}

fn fingerprint(coords: &[i16]) -> u64 {
    let mut hasher = DefaultHasher::new();
    coords.hash(&mut hasher);
    hasher.finish()
}

fn render(context: &mut ScaleContext, key: Key, font: &FontData, coords: &[i16]) -> Option<Glyph> {
    let size = f32::from_bits(key.size);
    let face = FontRef::from_index(font.data.as_ref(), font.index as usize)?;
    let mut scaler = context.builder(face).size(size).hint(false).normalized_coords(coords).build();
    let skew = f32::from_bits(key.skew);
    let image = Render::new(&[Source::ColorOutline(0), Source::ColorBitmap(StrikeWith::BestFit), Source::Outline])
        .format(Format::Alpha)
        .offset(Vector::new(f32::from(key.step) / SUBPIXEL_STEPS, 0.0))
        .embolden(if key.embolden { size * EMBOLDEN_PER_EM } else { 0.0 })
        .transform((skew != 0.0).then(|| Transform::skew(Angle::from_degrees(skew), Angle::ZERO)))
        .render(&mut scaler, key.glyph)?;
    Some(Glyph {
        left: image.placement.left,
        top: image.placement.top,
        width: image.placement.width,
        colored: image.content == Content::Color,
        data: image.data.into_boxed_slice(),
    })
}
