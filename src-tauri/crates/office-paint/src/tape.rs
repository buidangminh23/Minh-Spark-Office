use crate::bitmap::Bitmap;
use crate::surface::{Color, Rect};
use crate::text::FontBlob;
use parley::GlyphRun;
use std::ops::Range;
use tiny_skia::{FillRule, Paint, Path, Stroke, Transform};

const BYTES_PER_PIXEL: usize = 4;
const EMBOLDEN_PER_EM: f32 = 1.0 / 24.0;
const MOST_PIXELS: f32 = 12_000_000.0;

pub struct TapeGlyph {
    pub id: u32,
    pub x: f32,
    pub y: f32,
    pub text: Range<usize>,
}

pub struct TapeText {
    pub font: FontBlob,
    pub index: u32,
    pub variations: Vec<([u8; 4], f32)>,
    pub size: f32,
    pub color: Color,
    pub embolden: f32,
    pub skew: f32,
    pub text: String,
    pub glyphs: Vec<TapeGlyph>,
}

pub enum Mark {
    Clip(Rect),
    Unclip,
    Fill { path: Path, rule: FillRule, color: Color },
    Stroke { path: Path, transform: Transform, stroke: Stroke, color: Color },
    Picture { bitmap: Bitmap, transform: Transform, opacity: f32 },
    Text(TapeText),
}

#[derive(Default)]
pub struct Tape {
    pub marks: Vec<Mark>,
    pub links: Vec<(Rect, String)>,
}

impl Tape {
    pub(crate) fn rect(&mut self, rect: Rect, color: Color) {
        let area = tiny_skia::Rect::from_xywh(rect.x, rect.y, rect.width, rect.height);
        if let Some(area) = area.filter(|_| color.alpha > 0) {
            self.marks.push(Mark::Fill { path: tiny_skia::PathBuilder::from_rect(area), rule: FillRule::Winding, color });
        }
    }

    pub(crate) fn fill(&mut self, path: &Path, transform: Transform, rule: FillRule, color: Color) {
        if let Some(path) = path.clone().transform(transform).filter(|_| color.alpha > 0) {
            self.marks.push(Mark::Fill { path, rule, color });
        }
    }

    pub(crate) fn stroke(&mut self, path: &Path, transform: Transform, stroke: &Stroke, color: Color) {
        if color.alpha > 0 {
            self.marks.push(Mark::Stroke { path: path.clone(), transform, stroke: stroke.clone(), color });
        }
    }

    pub(crate) fn picture(&mut self, bitmap: Bitmap, transform: Transform, opacity: f32) {
        self.marks.push(Mark::Picture { bitmap, transform, opacity });
    }

    pub(crate) fn shaded(&mut self, path: &Path, transform: Transform, paint: &Paint, rule: FillRule, scale: f32) {
        let Some(area) = path.clone().transform(transform).map(|path| path.bounds()) else { return };
        let pixels = area.width() * area.height() * scale * scale;
        let scale = if pixels > MOST_PIXELS { scale * (MOST_PIXELS / pixels).sqrt() } else { scale };
        let (width, height) = ((area.width() * scale).ceil().max(1.0), (area.height() * scale).ceil().max(1.0));
        let mut bitmap = Bitmap::new(width as u32, height as u32);
        bitmap.surface(scale).paint_path(path, transform.post_translate(-area.x(), -area.y()), paint, rule);
        self.picture(bitmap, Transform::from_scale(1.0 / scale, 1.0 / scale).post_translate(area.x(), area.y()), 1.0);
    }

    pub(crate) fn copied(&mut self, corner: (i32, i32), width: u32, opaque: &[u8], scale: f32) {
        let height = (opaque.len() / BYTES_PER_PIXEL / width.max(1) as usize) as u32;
        if let Some(bitmap) = Bitmap::from_premultiplied(width, height, opaque.to_vec()) {
            let transform = Transform::from_translate(corner.0 as f32, corner.1 as f32).post_scale(1.0 / scale, 1.0 / scale);
            self.picture(bitmap, transform, 1.0);
        }
    }

    pub(crate) fn glyphs(&mut self, run: &GlyphRun<Color>, (source, first): (&str, usize), at: (f32, f32), scale: f32) {
        let font = run.run();
        let synthesis = font.synthesis();
        let (text, ranges) = texts_of(run, source, first);
        let placed = run.positioned_glyphs().zip(ranges);
        let glyphs = placed.map(|(glyph, text)| TapeGlyph { id: glyph.id, x: (at.0 + glyph.x) / scale, y: (at.1 + glyph.y) / scale, text }).collect();
        let size = font.font_size() / scale;
        self.marks.push(Mark::Text(TapeText {
            font: font.font().data.clone(),
            index: font.font().index,
            variations: synthesis.variation_settings().iter().map(|(tag, value)| (tag.into_bytes(), *value)).collect(),
            size,
            color: run.style().brush,
            embolden: if synthesis.embolden() { size * EMBOLDEN_PER_EM } else { 0.0 },
            skew: synthesis.skew().unwrap_or(0.0),
            text,
            glyphs,
        }));
    }
}

fn texts_of(run: &GlyphRun<Color>, source: &str, first: usize) -> (String, Vec<Range<usize>>) {
    let ranges = run.run().visual_clusters().flat_map(|cluster| std::iter::repeat_n(cluster.text_range(), cluster.glyphs().count()));
    let own: Vec<Range<usize>> = ranges.skip(first).take(run.glyphs().count()).collect();
    let low = own.iter().map(|range| range.start).min().unwrap_or(0);
    let high = own.iter().map(|range| range.end).max().unwrap_or(low);
    let text = source.get(low..high).unwrap_or_default().to_owned();
    let whole = text.len();
    (text, own.into_iter().map(|range| (range.start - low).min(whole)..(range.end - low).min(whole)).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Fonts, Span, Surface, TextOptions, TextStyle};

    fn texts(tape: &Tape) -> Vec<&TapeText> {
        tape.marks.iter().filter_map(|mark| if let Mark::Text(text) = mark { Some(text) } else { None }).collect()
    }

    #[test]
    fn styled_text_keeps_its_letters_and_places() {
        let mut fonts = Fonts::new();
        let bold = TextStyle { bold: true, ..TextStyle::default() };
        let block = fonts.layout("Báo cáo quý", &TextStyle::default(), &[Span { range: 5..10, style: bold }], TextOptions::default(), 3.0);
        let mut tape = Tape::default();
        fonts.draw(&mut Surface::recording(&mut tape, 100.0, 50.0, 3.0), &block, 10.0, 5.0);
        let texts = texts(&tape);
        assert_eq!(texts.iter().map(|text| text.text.as_str()).collect::<String>(), "Báo cáo quý");
        assert_eq!(texts.iter().flat_map(|text| text.glyphs.iter().map(|glyph| &text.text[glyph.text.clone()])).collect::<String>(), "Báo cáo quý");
        assert_eq!((texts[0].size, texts[0].glyphs[0].x), (13.0, 10.0));
        assert!(texts.windows(2).all(|pair| pair[0].glyphs[0].x < pair[1].glyphs[0].x));
    }

    #[test]
    fn rectangles_clips_and_shades_are_kept_in_page_units() {
        let mut tape = Tape::default();
        let mut surface = Surface::recording(&mut tape, 100.0, 100.0, 2.0);
        surface.push_clip(Rect::new(0.0, 0.0, 50.0, 50.0));
        surface.fill(Rect::new(10.0, 10.0, 20.0, 5.0), Color::BLACK);
        surface.fill(Rect::new(10.0, 10.0, 20.0, 5.0), Color::BLACK.with_alpha(0));
        surface.pop_clip();
        surface.copy(20, 10, 2, &[255; 2 * 4 * 4]);
        let [Mark::Clip(_), Mark::Fill { path, .. }, Mark::Unclip, Mark::Picture { bitmap, transform, .. }] = &tape.marks[..] else { panic!("marks") };
        assert_eq!((path.bounds().left(), path.bounds().right()), (10.0, 30.0));
        assert_eq!((bitmap.width(), bitmap.height(), transform.tx, transform.sx), (2, 4, 10.0, 0.5));
    }
}
