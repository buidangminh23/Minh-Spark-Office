use crate::flow::{height_of, width_of, Placement};
use crate::glyphs::GlyphCache;
use crate::surface::{Color, Surface};
use parley::{Alignment, AlignmentOptions, BoundingBox, Cursor, FontContext, FontFamily, FontStyle, FontWeight, GlyphRun, Layout, LayoutContext, LineHeight, OverflowWrap, PositionedLayoutItem, Selection, StyleProperty, TextWrapMode};
use parley::fontique::Blob;
use parley::FontWidth;
use std::borrow::Cow;
use std::ops::Range;

pub type FontBlob = Blob<u8>;

const DEFAULT_FAMILY: &str = "Arial, Helvetica, Liberation Sans, sans-serif";

#[derive(Clone, Debug, PartialEq)]
pub struct TextStyle {
    pub family: String,
    pub size: f32,
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    pub strike: bool,
    pub color: Color,
}

impl Default for TextStyle {
    fn default() -> Self {
        Self { family: String::new(), size: 13.0, bold: false, italic: false, underline: false, strike: false, color: Color::BLACK }
    }
}

impl TextStyle {
    fn families(&self) -> String {
        let name = self.family.trim();
        if name.is_empty() {
            return DEFAULT_FAMILY.to_owned();
        }
        let quoted = name.split(',').map(|part| format!("\"{}\"", part.trim().trim_matches(['"', '\'']).replace(['"', '\\'], "")));
        format!("{}, {DEFAULT_FAMILY}", quoted.collect::<Vec<_>>().join(", "))
    }

    pub(crate) fn properties(&self) -> [StyleProperty<'static, Color>; 7] {
        [
            FontFamily::Source(Cow::Owned(self.families())).into(),
            StyleProperty::FontSize(self.size),
            StyleProperty::FontWeight(if self.bold { FontWeight::BOLD } else { FontWeight::NORMAL }),
            StyleProperty::FontStyle(if self.italic { FontStyle::Italic } else { FontStyle::Normal }),
            StyleProperty::Underline(self.underline),
            StyleProperty::Strikethrough(self.strike),
            StyleProperty::Brush(self.color),
        ]
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Span {
    pub range: Range<usize>,
    pub style: TextStyle,
}

#[derive(Clone, Copy, Debug)]
pub struct TextOptions {
    pub width: Option<f32>,
    pub align: Alignment,
    pub line_height: Option<f32>,
}

impl Default for TextOptions {
    fn default() -> Self {
        Self { width: None, align: Alignment::Start, line_height: None }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct TextDetail {
    pub weight: Option<f32>,
    pub letter_spacing: f32,
}

impl TextDetail {
    pub(crate) fn properties(self) -> impl Iterator<Item = StyleProperty<'static, Color>> {
        let weight = self.weight.map(|weight| StyleProperty::FontWeight(FontWeight::new(weight)));
        let spacing = (self.letter_spacing != 0.0).then_some(StyleProperty::LetterSpacing(self.letter_spacing));
        weight.into_iter().chain(spacing)
    }
}

pub struct TextBlock {
    layout: Layout<Color>,
    scale: f32,
    placement: Option<Box<Placement>>,
}

pub struct Fonts {
    fonts: FontContext,
    layouts: LayoutContext<Color>,
    glyphs: GlyphCache,
}

impl Default for Fonts {
    fn default() -> Self {
        Self::new()
    }
}

impl Fonts {
    pub fn new() -> Self {
        Self { fonts: FontContext::new(), layouts: LayoutContext::new(), glyphs: GlyphCache::default() }
    }

    pub(crate) fn contexts(&mut self) -> (&mut FontContext, &mut LayoutContext<Color>) {
        (&mut self.fonts, &mut self.layouts)
    }

    pub fn file_of(&mut self, family: &str, bold: bool, italic: bool) -> Option<(FontBlob, u32)> {
        let family = self.fonts.collection.family_by_name(family)?;
        let style = if italic { FontStyle::Italic } else { FontStyle::Normal };
        let weight = if bold { FontWeight::BOLD } else { FontWeight::NORMAL };
        let font = family.match_font(FontWidth::NORMAL, style, weight, false)?;
        let data = font.load(Some(&mut self.fonts.source_cache))?;
        Some((data, font.index()))
    }

    pub fn layout(&mut self, text: &str, base: &TextStyle, spans: &[Span], options: TextOptions, scale: f32) -> TextBlock {
        self.layout_with(text, base, spans, options, TextDetail::default(), scale)
    }

    pub fn layout_with(&mut self, text: &str, base: &TextStyle, spans: &[Span], options: TextOptions, detail: TextDetail, scale: f32) -> TextBlock {
        let mut builder = self.layouts.ranged_builder(&mut self.fonts, text, scale, false);
        for property in base.properties() {
            builder.push_default(property);
        }
        if let Some(height) = options.line_height {
            builder.push_default(LineHeight::FontSizeRelative(height));
        }
        if options.width.is_some() {
            builder.push_default(StyleProperty::OverflowWrap(OverflowWrap::Anywhere));
        } else {
            builder.push_default(StyleProperty::TextWrapMode(TextWrapMode::NoWrap));
        }
        for span in spans.iter().filter(|span| is_inside(text, &span.range)) {
            for property in span.style.properties() {
                builder.push(property, span.range.clone());
            }
        }
        for property in detail.properties() {
            builder.push(property, ..);
        }
        let mut layout = builder.build(text);
        layout.break_all_lines(options.width.map(|width| width * scale));
        layout.align(options.align, AlignmentOptions::default());
        TextBlock { layout, scale, placement: None }
    }

    pub fn draw(&mut self, surface: &mut Surface, block: &TextBlock, x: f32, y: f32) {
        let (x, y) = (x * surface.scale(), y * surface.scale());
        for (index, line) in block.layout.lines().enumerate() {
            let shift = block.placement().map_or((0.0, 0.0), |placement| placement.shift(index));
            let (x, y) = (x + shift.0, y + shift.1);
            for item in line.items() {
                let PositionedLayoutItem::GlyphRun(run) = item else { continue };
                self.glyphs.draw(surface, &run, x, y);
                draw_decorations(surface, &run, x, y);
            }
        }
    }
}

fn is_inside(text: &str, range: &Range<usize>) -> bool {
    range.start < range.end && text.is_char_boundary(range.start) && text.is_char_boundary(range.end)
}

fn draw_decorations(surface: &mut Surface, run: &GlyphRun<Color>, x: f32, y: f32) {
    let metrics = run.run().font_metrics();
    let style = run.style();
    let lines = [(style.underline.is_some(), metrics.underline_offset, metrics.underline_size), (style.strikethrough.is_some(), metrics.strikethrough_offset, metrics.strikethrough_size)];
    let scale = surface.scale();
    for (_, offset, size) in lines.into_iter().filter(|line| line.0) {
        let top = y + run.baseline() - offset;
        surface.horizontal((x + run.offset()) / scale, top.round() / scale, run.advance() / scale, size.round().max(1.0) as i32, style.brush);
    }
}

impl TextBlock {
    pub(crate) fn placed(layout: Layout<Color>, scale: f32, placement: Placement) -> Self {
        Self { layout, scale, placement: Some(Box::new(placement)) }
    }

    pub(crate) fn parts(self) -> (Layout<Color>, f32, Option<Placement>) {
        (self.layout, self.scale, self.placement.map(|placement| *placement))
    }

    pub(crate) fn placement(&self) -> Option<&Placement> {
        self.placement.as_deref()
    }

    pub fn width(&self) -> f32 {
        self.placement().map_or(self.layout.width(), |placement| width_of(placement, &self.layout)) / self.scale
    }

    pub fn height(&self) -> f32 {
        self.placement().map_or(self.layout.height(), height_of) / self.scale
    }

    pub fn line_count(&self) -> usize {
        self.layout.len()
    }

    pub fn scale(&self) -> f32 {
        self.scale
    }

    pub fn layout(&self) -> &Layout<Color> {
        &self.layout
    }

    pub fn cursor_at(&self, x: f32, y: f32) -> Cursor {
        let (x, y) = self.point(x, y);
        Cursor::from_point(&self.layout, x, y)
    }

    pub fn caret(&self, cursor: &Cursor) -> BoundingBox {
        let area = cursor.geometry(&self.layout, self.scale);
        self.unscaled(area, self.line_of(&area))
    }

    pub fn selected(&self, selection: &Selection) -> Vec<BoundingBox> {
        selection.geometry(&self.layout).into_iter().map(|(area, line)| self.unscaled(area, line)).collect()
    }

    fn unscaled(&self, area: BoundingBox, line: usize) -> BoundingBox {
        let scale = f64::from(self.scale);
        let (across, down) = self.line_shift(line);
        let (across, down) = (f64::from(across), f64::from(down));
        BoundingBox { x0: area.x0 / scale + across, y0: area.y0 / scale + down, x1: area.x1 / scale + across, y1: area.y1 / scale + down }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const VIETNAMESE: &str = "Bảng lương tháng mười hai của toàn công ty";

    fn block(fonts: &mut Fonts, text: &str, width: Option<f32>) -> TextBlock {
        fonts.layout(text, &TextStyle::default(), &[], TextOptions { width, ..TextOptions::default() }, 1.0)
    }

    #[test]
    fn text_wraps_only_when_a_width_is_given() {
        let mut fonts = Fonts::new();
        assert_eq!(block(&mut fonts, VIETNAMESE, None).line_count(), 1);
        let wrapped = block(&mut fonts, VIETNAMESE, Some(90.0));
        assert!(wrapped.line_count() > 2);
        assert!(wrapped.width() <= 90.5);
    }

    #[test]
    fn vietnamese_text_leaves_ink() {
        let mut fonts = Fonts::new();
        let text = block(&mut fonts, "Ế ộ ữ", None);
        let mut pixels = vec![255; 80 * 30 * 4];
        fonts.draw(&mut Surface::new(&mut pixels, 80, 30, 1.0), &text, 2.0, 2.0);
        assert!(pixels.chunks(4).filter(|pixel| pixel[0] < 128).count() > 30);
    }

    #[test]
    fn spans_that_split_a_letter_are_ignored() {
        let mut fonts = Fonts::new();
        let bold = TextStyle { bold: true, ..TextStyle::default() };
        let spans = [Span { range: 0..2, style: bold }];
        assert_eq!(fonts.layout("ếa", &TextStyle::default(), &spans, TextOptions::default(), 1.0).line_count(), 1);
    }

    #[test]
    fn letter_spacing_widens_text() {
        let mut fonts = Fonts::new();
        let detail = TextDetail { letter_spacing: 10.0, weight: Some(600.0) };
        let wide = fonts.layout_with("abcd", &TextStyle::default(), &[], TextOptions::default(), detail, 1.0).width();
        assert!(wide > block(&mut fonts, "abcd", None).width() + 29.0);
    }

    #[test]
    fn the_caret_follows_the_pointer() {
        let mut fonts = Fonts::new();
        let text = block(&mut fonts, "abcdef", None);
        let end = text.cursor_at(500.0, 5.0);
        assert_eq!(end.index(), 6);
        assert!((text.caret(&end).x0 - f64::from(text.width())).abs() < 1.5);
        assert_eq!(text.cursor_at(-5.0, 5.0).index(), 0);
    }
}
