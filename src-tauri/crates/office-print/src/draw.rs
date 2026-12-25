use crate::picture::image_of;
use crate::PrintError;
use krilla::color::rgb;
use krilla::geom::{Path, PathBuilder, Point, Rect, Size, Transform};
use krilla::num::NormalizedF32;
use krilla::paint::{Fill, FillRule, LineCap, LineJoin, Stroke};
use krilla::surface::Surface;
use krilla::text::{Font, GlyphId, KrillaGlyph, Tag};
use krilla::Data;
use office_paint::tiny_skia::{self, PathSegment};
use office_paint::{Color, Mark, TapeText};
use std::collections::HashMap;
use std::sync::Arc;

type FontKey = (u64, u32, Vec<([u8; 4], u32)>);

#[derive(Default)]
pub struct Pen {
    fonts: HashMap<FontKey, Font>,
}

fn strength(value: f32) -> NormalizedF32 {
    NormalizedF32::new(value.clamp(0.0, 1.0)).unwrap_or(NormalizedF32::ONE)
}

fn fill_of(color: Color, rule: tiny_skia::FillRule) -> Fill {
    let rule = if rule == tiny_skia::FillRule::EvenOdd { FillRule::EvenOdd } else { FillRule::NonZero };
    Fill { paint: rgb::Color::new(color.red, color.green, color.blue).into(), opacity: strength(f32::from(color.alpha) / 255.0), rule }
}

fn stroke_of(stroke: &tiny_skia::Stroke, color: Color) -> Stroke {
    Stroke {
        paint: rgb::Color::new(color.red, color.green, color.blue).into(),
        width: stroke.width,
        miter_limit: stroke.miter_limit,
        line_cap: match stroke.line_cap {
            tiny_skia::LineCap::Butt => LineCap::Butt,
            tiny_skia::LineCap::Round => LineCap::Round,
            tiny_skia::LineCap::Square => LineCap::Square,
        },
        line_join: match stroke.line_join {
            tiny_skia::LineJoin::Miter | tiny_skia::LineJoin::MiterClip => LineJoin::Miter,
            tiny_skia::LineJoin::Round => LineJoin::Round,
            tiny_skia::LineJoin::Bevel => LineJoin::Bevel,
        },
        opacity: strength(f32::from(color.alpha) / 255.0),
        dash: None,
    }
}

fn path_of(path: &tiny_skia::Path) -> Option<Path> {
    let mut built = PathBuilder::new();
    for segment in path.segments() {
        match segment {
            PathSegment::MoveTo(to) => built.move_to(to.x, to.y),
            PathSegment::LineTo(to) => built.line_to(to.x, to.y),
            PathSegment::QuadTo(by, to) => built.quad_to(by.x, by.y, to.x, to.y),
            PathSegment::CubicTo(first, second, to) => built.cubic_to(first.x, first.y, second.x, second.y, to.x, to.y),
            PathSegment::Close => built.close(),
        }
    }
    built.finish()
}

fn moved(transform: tiny_skia::Transform) -> Transform {
    Transform::from_row(transform.sx, transform.ky, transform.kx, transform.sy, transform.tx, transform.ty)
}

impl Pen {
    pub fn draw(&mut self, surface: &mut Surface, marks: Vec<Mark>) -> Result<(), PrintError> {
        let mut clips = 0;
        let mut outcome = Ok(());
        for mark in marks {
            match mark {
                Mark::Clip(area) => {
                    push_clip(surface, area);
                    clips += 1;
                }
                Mark::Unclip if clips > 0 => {
                    surface.pop();
                    clips -= 1;
                }
                Mark::Unclip => {}
                Mark::Fill { path, rule, color } => {
                    surface.set_stroke(None);
                    surface.set_fill(Some(fill_of(color, rule)));
                    path_of(&path).iter().for_each(|path| surface.draw_path(path));
                }
                Mark::Stroke { path, transform, stroke, color } => outline(surface, (&path, transform), &stroke, color),
                Mark::Picture { bitmap, transform, opacity } => outcome = outcome.and(picture(surface, &bitmap, transform, opacity)),
                Mark::Text(text) => outcome = outcome.and(self.text(surface, &text)),
            }
        }
        (0..clips).for_each(|_| surface.pop());
        outcome
    }

    fn font(&mut self, text: &TapeText) -> Result<Font, PrintError> {
        let key = (text.font.id(), text.index, text.variations.iter().map(|(tag, value)| (*tag, value.to_bits())).collect());
        if let Some(font) = self.fonts.get(&key) {
            return Ok(font.clone());
        }
        let data = Data::from(Arc::new(text.font.clone()) as Arc<dyn AsRef<[u8]> + Send + Sync>);
        let variations: Vec<(Tag, f32)> = text.variations.iter().map(|(tag, value)| (Tag::new(tag), *value)).collect();
        let font = Font::new_variable(data, text.index, &variations).ok_or(PrintError::Font)?;
        self.fonts.insert(key, font.clone());
        Ok(font)
    }

    fn text(&mut self, surface: &mut Surface, text: &TapeText) -> Result<(), PrintError> {
        let (Some(first), true) = (text.glyphs.first(), text.size > 0.0) else { return Ok(()) };
        let font = self.font(text)?;
        surface.set_fill(Some(fill_of(text.color, tiny_skia::FillRule::Winding)));
        let bold = tiny_skia::Stroke { width: text.embolden, ..tiny_skia::Stroke::default() };
        surface.set_stroke((text.embolden > 0.0).then(|| stroke_of(&bold, text.color)));
        let lean = Transform::from_row(1.0, 0.0, -text.skew.to_radians().tan(), 1.0, first.x, first.y);
        surface.push_transform(&lean);
        surface.draw_glyphs(Point::from_xy(0.0, 0.0), &glyphs_of(text), font, &text.text, text.size, false);
        surface.pop();
        Ok(())
    }
}

fn glyphs_of(text: &TapeText) -> Vec<KrillaGlyph> {
    let baseline = text.glyphs[0].y;
    let next = text.glyphs.iter().skip(1).map(|glyph| Some(glyph.x)).chain([None]);
    let glyphs = text.glyphs.iter().zip(next).map(|(glyph, next)| KrillaGlyph {
        glyph_id: GlyphId::new(glyph.id),
        text_range: glyph.text.clone(),
        x_advance: next.map_or(0.0, |next| (next - glyph.x) / text.size),
        x_offset: 0.0,
        y_offset: (baseline - glyph.y) / text.size,
        y_advance: 0.0,
        location: None,
    });
    glyphs.collect()
}

fn push_clip(surface: &mut Surface, area: office_paint::Rect) {
    let mut built = PathBuilder::new();
    let (width, height) = (area.width.max(f32::EPSILON), area.height.max(f32::EPSILON));
    if let Some(rect) = Rect::from_xywh(area.x, area.y, width, height) {
        built.push_rect(rect);
    }
    match built.finish() {
        Some(path) => surface.push_clip_path(&path, &FillRule::NonZero),
        None => surface.push_transform(&Transform::identity()),
    }
}

fn outline(surface: &mut Surface, (path, transform): (&tiny_skia::Path, tiny_skia::Transform), stroke: &tiny_skia::Stroke, color: Color) {
    let dashed = stroke.dash.as_ref().and_then(|dash| path.dash(dash, 1.0));
    let Some(path) = path_of(dashed.as_ref().unwrap_or(path)) else { return };
    surface.push_transform(&moved(transform));
    surface.set_fill(None);
    surface.set_stroke(Some(stroke_of(stroke, color)));
    surface.draw_path(&path);
    surface.pop();
}

fn picture(surface: &mut Surface, bitmap: &office_paint::Bitmap, transform: tiny_skia::Transform, opacity: f32) -> Result<(), PrintError> {
    let Some(size) = Size::from_wh(bitmap.width() as f32, bitmap.height() as f32) else { return Ok(()) };
    let image = image_of(bitmap)?;
    surface.push_transform(&moved(transform));
    surface.push_opacity(strength(opacity));
    surface.draw_image(image, size);
    surface.pop();
    surface.pop();
    Ok(())
}
