use hayro::hayro_interpret::font::{Glyph, GlyphRun};
use hayro::hayro_interpret::hayro_cmap::BfString;
use hayro::hayro_interpret::{interpret_page, BlendMode, ClipPath, Context, Device, DrawMode, DrawProps, Image, ImageDrawProps, InterpreterCache, InterpreterSettings, SoftMask};
use hayro::hayro_syntax::page::Page;
use hayro::hayro_syntax::Pdf;
use hayro::kurbo::{Affine, BezPath, Point, Rect, Vec2};

const UNITS_PER_EM: f64 = 1000.0;
const NEW_LINE: f64 = 0.4;
const NEW_WORD: f64 = 0.15;
const NEW_COLUMN: f64 = 3.0;
const USUAL_ADVANCE: f64 = 500.0;

#[derive(Default)]
struct Reader {
    text: String,
    last: Option<(Point, Vec2, f64)>,
}

impl Reader {
    fn place(&mut self, start: Point) {
        let Some((end, along, em)) = self.last else { return };
        let moved = start - end;
        let (ahead, aside) = (moved.dot(along), moved.cross(along).abs());
        if aside > em * NEW_LINE || ahead < -em {
            self.text.push('\n');
        } else if ahead > em * NEW_WORD && !self.text.ends_with(char::is_whitespace) {
            self.text.push(if ahead > em * NEW_COLUMN { '\t' } else { ' ' });
        }
    }

    fn write(&mut self, letters: Option<BfString>) {
        match letters {
            Some(BfString::Char(letter)) => self.text.push(letter),
            Some(BfString::String(letters)) => self.text.push_str(&letters),
            None => {}
        }
    }
}

impl<'a> Device<'a> for Reader {
    fn draw_path(&mut self, _: &BezPath, _: DrawProps<'a>, _: &DrawMode) {}
    fn push_clip_path(&mut self, _: &ClipPath) {}
    fn push_transparency_group(&mut self, _: f32, _: Option<SoftMask<'a>>, _: BlendMode, _: bool, _: bool) {}
    fn draw_glyph_run(&mut self, run: &GlyphRun<'_, 'a>, props: DrawProps<'a>, _: &DrawMode) {
        for glyph in run.glyphs() {
            let transform = props.transform * glyph.transform();
            let advance = match &**glyph {
                Glyph::Outline(outline) => outline.advance_width(),
                Glyph::Type3(drawn) => drawn.advance_width(),
            };
            let start = transform * Point::ZERO;
            let along = transform * Point::new(UNITS_PER_EM, 0.0) - start;
            let em = along.hypot();
            if em <= f64::EPSILON {
                continue;
            }
            self.place(start);
            self.write(glyph.as_unicode());
            self.last = Some((start + along * (advance.map_or(USUAL_ADVANCE, f64::from) / UNITS_PER_EM), along / em, em));
        }
    }
    fn draw_image(&mut self, _: Image<'a, '_>, _: ImageDrawProps<'a>) {}
    fn pop_clip(&mut self) {}
    fn pop_transparency_group(&mut self) {}
}

pub(crate) fn of_page<'a>(pdf: &'a Pdf, page: &'a Page<'a>, settings: &InterpreterSettings) -> String {
    let cache = InterpreterCache::new();
    let mut context = Context::new(Affine::IDENTITY, Rect::new(0.0, 0.0, 1.0, 1.0), &cache, pdf.xref(), settings.clone());
    let mut reader = Reader::default();
    interpret_page(page, &mut context, &mut reader);
    reader.text.lines().map(str::trim_end).collect::<Vec<_>>().join("\n").trim().to_owned()
}
