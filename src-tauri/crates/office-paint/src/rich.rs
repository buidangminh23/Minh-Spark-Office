use crate::text::{is_inside, Fonts, Span, TextBlock, TextDetail, TextOptions, TextStyle};
use crate::Color;
use parley::{AlignmentOptions, IndentOptions, InlineBox, InlineBoxKind, Layout, LineHeight, OverflowWrap, StyleProperty, TextWrapMode, VerticalAlign};
use std::ops::Range;

const HOLE_FONT_SIZE: f32 = 0.05;

#[derive(Clone, Debug, PartialEq)]
pub struct Hole {
    pub range: Range<usize>,
    pub width: f32,
    pub above: f32,
    pub below: f32,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Shape {
    pub until: f32,
    pub x: f32,
    pub width: f32,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct Rich<'a> {
    pub options: TextOptions,
    pub detail: TextDetail,
    pub spacing: &'a [(Range<usize>, f32)],
    pub holes: &'a [Hole],
    pub indent: f32,
    pub shapes: &'a [Shape],
}

fn break_around(layout: &mut Layout<Color>, width: f32, shapes: &[Shape], scale: f32) {
    let mut lines = layout.break_lines();
    lines.state_mut().set_layout_max_advance(width * scale);
    loop {
        let y = lines.state_mut().line_y() as f32 / scale;
        let shape = shapes.iter().find(|shape| y < shape.until);
        let (x, room) = shape.map_or((0.0, width), |shape| (shape.x, shape.width));
        lines.state_mut().set_line_x(x * scale);
        lines.state_mut().set_line_max_advance(room * scale);
        if lines.break_next().is_none() {
            break;
        }
    }
    lines.finish();
}

impl Fonts {
    pub fn layout_rich(&mut self, text: &str, base: &TextStyle, spans: &[Span], rich: Rich, scale: f32) -> TextBlock {
        let options = rich.options;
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
        for property in rich.detail.properties() {
            builder.push(property, ..);
        }
        for (range, spacing) in rich.spacing.iter().filter(|entry| is_inside(text, &entry.0)) {
            builder.push(StyleProperty::LetterSpacing(*spacing), range.clone());
        }
        for (id, hole) in rich.holes.iter().enumerate().filter(|entry| is_inside(text, &entry.1.range)) {
            builder.push(StyleProperty::FontSize(HOLE_FONT_SIZE), hole.range.clone());
            builder.push(StyleProperty::LetterSpacing(hole.width), hole.range.clone());
            let (above, below) = (hole.above * scale, hole.below * scale);
            builder.push_inline_box(InlineBox { id: id as u64, kind: InlineBoxKind::InFlow, index: hole.range.end, width: 0.0, height: above + below, baseline: Some(above), vertical_align: VerticalAlign::default() });
        }
        let mut layout = builder.build(text);
        if rich.indent != 0.0 {
            layout.set_text_indent(rich.indent * scale, IndentOptions::default());
        }
        match options.width.filter(|_| !rich.shapes.is_empty()) {
            Some(width) => break_around(&mut layout, width, rich.shapes, scale),
            None => layout.break_all_lines(options.width.map(|width| width * scale)),
        }
        layout.align(options.align, AlignmentOptions::default());
        TextBlock::new(layout, text, scale)
    }
}
