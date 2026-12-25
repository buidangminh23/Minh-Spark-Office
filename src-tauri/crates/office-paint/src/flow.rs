use crate::text::{Fonts, TextBlock, TextDetail, TextStyle};
use crate::{Color, Rect};
use parley::{Alignment, AlignmentBaseline, AlignmentOptions, BaselineShift, BoundingBox, BreakReason, Cursor, FontWeight, Layout, LineHeight, LineMetrics, OverflowWrap, Selection, StyleProperty, VerticalAlign, YieldData};
use std::ops::Range;

const NARROWEST: f32 = 1.0;

#[derive(Clone, Debug, PartialEq)]
pub struct Run {
    pub range: Range<usize>,
    pub style: TextStyle,
    pub weight: f32,
    pub raise: f32,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Paragraph {
    pub align: Alignment,
    pub line_height: f32,
    pub left: f32,
    pub right: f32,
    pub before: f32,
    pub after: f32,
}

pub struct Stack<'a> {
    pub starts: &'a [usize],
    pub height: f32,
    pub along: f32,
}

pub struct Flow<'a> {
    pub text: &'a str,
    pub base: &'a TextStyle,
    pub detail: TextDetail,
    pub runs: &'a [Run],
    pub paragraphs: &'a [Paragraph],
    pub width: f32,
}

#[derive(Clone, Debug, Default)]
pub(crate) struct Placement {
    shifts: Vec<(f32, f32)>,
    owners: Vec<usize>,
    columns: Vec<(usize, f32)>,
    height: f32,
}

impl Run {
    fn properties(&self, scale: f32) -> impl Iterator<Item = StyleProperty<'static, Color>> {
        let raised = VerticalAlign::new(AlignmentBaseline::Baseline, BaselineShift::Length(self.raise * scale));
        let shifted = (self.raise != 0.0).then_some([StyleProperty::VerticalAlign(raised), LineHeight::FontSizeRelative(0.0).into()]);
        let weight = StyleProperty::FontWeight(FontWeight::new(self.weight));
        self.style.properties().into_iter().chain([weight]).chain(shifted.into_iter().flatten())
    }
}

fn hard_lines(text: &str) -> impl Iterator<Item = Range<usize>> + '_ {
    let mut start = 0;
    text.split('\n').map(move |line| {
        let range = start..(start + line.len() + 1).min(text.len());
        start += line.len() + 1;
        range
    })
}

impl Flow<'_> {
    fn shared(&self) -> Option<Alignment> {
        let first = self.paragraphs.first().filter(|_| !self.text.is_empty())?;
        self.paragraphs.iter().all(|item| (item.align, item.left, item.right) == (first.align, first.left, first.right)).then_some(first.align)
    }

    fn alignment(&self) -> Alignment {
        let spread = self.paragraphs.iter().any(|item| item.align == Alignment::Justify);
        self.shared().unwrap_or(if spread { Alignment::Justify } else { Alignment::Left })
    }
}

impl Fonts {
    pub fn flow(&mut self, flow: &Flow, scale: f32) -> TextBlock {
        let mut layout = self.shaped(flow, scale);
        let owners = break_lines(&mut layout, flow, scale);
        layout.align(flow.alignment(), AlignmentOptions::default());
        let placement = Placement::of(&layout, flow, owners, scale);
        TextBlock::placed(layout, scale, placement)
    }

    fn shaped(&mut self, flow: &Flow, scale: f32) -> Layout<Color> {
        let (fonts, layouts) = self.contexts();
        let mut builder = layouts.ranged_builder(fonts, flow.text, scale, false);
        let lowest = flow.paragraphs.iter().map(|item| item.line_height).fold(f32::MAX, f32::min);
        let defaults = flow.base.properties().into_iter().chain(flow.detail.properties()).chain([LineHeight::FontSizeRelative(lowest).into(), StyleProperty::OverflowWrap(OverflowWrap::Anywhere)]);
        for property in defaults {
            builder.push_default(property);
        }
        for (range, paragraph) in hard_lines(flow.text).zip(flow.paragraphs).filter(|(range, _)| !range.is_empty()) {
            builder.push(LineHeight::FontSizeRelative(paragraph.line_height), range);
        }
        let is_whole = |run: &&Run| run.range.start < run.range.end && flow.text.is_char_boundary(run.range.start) && flow.text.is_char_boundary(run.range.end);
        for run in flow.runs.iter().filter(is_whole) {
            for property in run.properties(scale) {
                builder.push(property, run.range.clone());
            }
        }
        builder.build(flow.text)
    }
}

fn break_lines(layout: &mut Layout<Color>, flow: &Flow, scale: f32) -> Vec<usize> {
    let (mut owners, mut at, is_mixed) = (Vec::new(), 0, flow.shared().is_none());
    let mut lines = layout.break_lines();
    lines.state_mut().set_layout_max_advance(flow.width.max(NARROWEST) * scale);
    while let Some(paragraph) = flow.paragraphs.get(at.min(flow.paragraphs.len().saturating_sub(1))) {
        lines.state_mut().set_line_max_advance(room(flow, paragraph) * scale);
        let Some(YieldData::LineBreak(line)) = lines.break_next() else { break };
        if is_mixed && paragraph.align != Alignment::Justify {
            lines.set_prior_line_width(ink_width(&line.metrics));
        }
        owners.push(at);
        at += usize::from(line.reason == BreakReason::Explicit);
    }
    lines.finish();
    owners
}

fn room(flow: &Flow, paragraph: &Paragraph) -> f32 {
    (flow.width - paragraph.left - paragraph.right).max(NARROWEST)
}

fn ink_width(metrics: &LineMetrics) -> f32 {
    metrics.advance - metrics.hanging_advance
}

fn across(paragraph: &Paragraph, advance: f32, room: f32) -> f32 {
    let free = (room - advance).max(0.0);
    match paragraph.align {
        Alignment::Center => free / 2.0,
        Alignment::Right | Alignment::End => free,
        _ => 0.0,
    }
}

impl Placement {
    fn of(layout: &Layout<Color>, flow: &Flow, owners: Vec<usize>, scale: f32) -> Self {
        let (mut shifts, mut down, is_mixed) = (Vec::with_capacity(owners.len()), 0.0, flow.shared().is_none());
        for (index, line) in layout.lines().enumerate() {
            let owner = owners.get(index).copied().unwrap_or_default();
            let Some(paragraph) = flow.paragraphs.get(owner) else { continue };
            if index > 0 && owners[index - 1] != owner {
                down += (paragraph.before + flow.paragraphs[owners[index - 1]].after) * scale;
            }
            let advance = if flow.text.is_empty() { 0.0 } else { ink_width(line.metrics()) };
            let free = if is_mixed { across(paragraph, advance, room(flow, paragraph) * scale) } else { 0.0 };
            shifts.push((paragraph.left * scale + free, down));
        }
        let after = flow.paragraphs.last().map_or(0.0, |paragraph| paragraph.after * scale);
        let bottom = layout.lines().last().map_or(0.0, |line| line.metrics().block_max_coord);
        Self { shifts, owners, columns: vec![(0, 0.0)], height: bottom + down + after }
    }

    pub(crate) fn shift(&self, line: usize) -> (f32, f32) {
        self.shifts.get(line).copied().unwrap_or_default()
    }

    fn is_even(&self) -> bool {
        self.shifts.windows(2).all(|pair| (pair[0].0 - pair[1].0).abs() < 0.01)
    }

    fn spans(&self, layout: &Layout<Color>) -> Vec<(f32, f32)> {
        layout.lines().enumerate().map(|(index, line)| (line.metrics().block_min_coord + self.shift(index).1, line.metrics().block_max_coord + self.shift(index).1)).collect()
    }

    fn breaks(&self, spans: &[(f32, f32)], tallest: f32) -> Vec<usize> {
        let mut starts = vec![0];
        for index in 0..spans.len() {
            let start = starts[starts.len() - 1];
            if index == start || spans[index].1 - spans[start].0 <= tallest {
                continue;
            }
            let first = (start + 1..=index).rev().find(|line| self.owners[line - 1] != self.owners[*line]);
            let whole = first.filter(|first| self.owners[*first] == self.owners[index]);
            starts.push(whole.unwrap_or(index));
        }
        starts
    }

    fn into_columns(mut self, layout: &Layout<Color>, count: usize, step: f32, limit: f32) -> Self {
        let spans = self.spans(layout);
        let tallest = spans.iter().map(|span| span.1 - span.0).fold(0.0, f32::max);
        let mut heights: Vec<f32> = (0..spans.len()).flat_map(|from| spans[from..].iter().map(move |span| (from, span.1))).map(|(from, bottom)| bottom - spans[from].0).filter(|height| *height >= tallest).collect();
        heights.sort_unstable_by(f32::total_cmp);
        let fit = heights.partition_point(|height| self.breaks(&spans, *height + 0.01).len() > count);
        let height = heights.get(fit).copied().unwrap_or(tallest).min(limit.max(tallest));
        let starts = self.breaks(&spans, height + 0.01);
        for (column, from) in starts.iter().enumerate() {
            let to = starts.get(column + 1).copied().unwrap_or(spans.len());
            for shift in self.shifts.get_mut(*from..to).into_iter().flatten() {
                *shift = (shift.0 + column as f32 * step, shift.1 - spans[*from].0);
            }
        }
        self.columns = starts.iter().enumerate().map(|(column, from)| (*from, column as f32 * step)).collect();
        self.height = height;
        self
    }

    fn column_of(&self, line: usize) -> f32 {
        self.columns.iter().rev().find(|column| column.0 <= line).map_or(0.0, |column| column.1)
    }

    fn into_stack(mut self, layout: &Layout<Color>, stack: &Stack, scale: f32) -> Self {
        let (spans, height, cell) = (self.spans(layout), stack.height * scale, layout.layout_max_advance());
        let mut starts: Vec<usize> = Vec::new();
        for (line, span) in spans.iter().enumerate() {
            let is_full = starts.last().is_some_and(|start| *start < line && span.1 - spans[*start].0 > height);
            if is_full || line == 0 || stack.starts.contains(&self.owners[line]) {
                starts.push(line);
            }
        }
        for (column, from) in starts.iter().enumerate() {
            let to = starts.get(column + 1).copied().unwrap_or(spans.len());
            let left = (starts.len() - 1 - column) as f32 * cell;
            let down = (height - (spans[to - 1].1 - spans[*from].0)).max(0.0) * stack.along - spans[*from].0;
            for shift in self.shifts.get_mut(*from..to).into_iter().flatten() {
                *shift = (shift.0 + left, shift.1 + down);
            }
        }
        self.height = height;
        self
    }

    fn line_at(&self, layout: &Layout<Color>, x: f32, y: f32, gap: f32) -> usize {
        let column = self.columns.iter().rposition(|column| x >= column.1 - gap).unwrap_or(0);
        let from = self.columns.get(column).map_or(0, |column| column.0);
        let to = self.columns.get(column + 1).map_or(self.shifts.len(), |column| column.0);
        let spans = self.spans(layout);
        (from..to).rfind(|line| spans[*line].0 <= y).unwrap_or(from)
    }
}

impl TextBlock {
    pub fn into_columns(self, count: usize, gap: f32, height: f32) -> Self {
        if count < 2 {
            return self;
        }
        let (layout, scale, placement) = self.parts();
        let step = layout.layout_max_advance() + gap * scale;
        let placement = placement.unwrap_or_default().into_columns(&layout, count, step, height * scale);
        Self::placed(layout, scale, placement)
    }

    pub fn into_stack(self, stack: &Stack) -> Self {
        let (layout, scale, placement) = self.parts();
        let placement = placement.unwrap_or_default().into_stack(&layout, stack, scale);
        Self::placed(layout, scale, placement)
    }

    pub fn column_left(&self, line: usize) -> f32 {
        self.placement().map_or(0.0, |placement| placement.column_of(line)) / self.scale()
    }

    pub fn spots(&self, range: Range<usize>) -> Vec<Rect> {
        let cursor = |index: usize| Cursor::from_byte_index(self.layout(), index, Default::default());
        let scale = self.scale();
        let place = |(area, index): (BoundingBox, usize)| {
            let (metrics, shift) = (*self.layout().get(index)?.metrics(), self.line_shift(index));
            let (top, bottom) = (metrics.content_block_min_coord, metrics.content_block_max_coord);
            Some(Rect::new(area.x0 as f32 / scale + shift.0, top / scale + shift.1, (area.x1 - area.x0) as f32 / scale, (bottom - top) / scale))
        };
        Selection::new(cursor(range.start), cursor(range.end)).geometry(self.layout()).into_iter().filter_map(place).filter(|area| area.width > 0.0).collect()
    }

    pub fn line_shift(&self, line: usize) -> (f32, f32) {
        let (across, down) = self.placement().map_or((0.0, 0.0), |placement| placement.shift(line));
        (across / self.scale(), down / self.scale())
    }

    pub fn point(&self, x: f32, y: f32) -> (f32, f32) {
        let (x, y) = (x * self.scale(), y * self.scale());
        let Some(placement) = self.placement() else { return (x, y) };
        let index = placement.line_at(self.layout(), x, y, 0.0);
        let Some(line) = self.layout().get(index) else { return (x, y) };
        let metrics = line.metrics();
        (x - placement.shift(index).0, (metrics.block_min_coord + metrics.block_max_coord) / 2.0)
    }

    pub(crate) fn line_of(&self, area: &BoundingBox) -> usize {
        let middle = ((area.y0 + area.y1) / 2.0) as f32;
        self.layout().lines().position(|line| middle < line.metrics().block_max_coord).unwrap_or(self.layout().len().saturating_sub(1))
    }

    pub fn step_line(&self, selection: &Selection, down: bool, extend: bool) -> Selection {
        let layout = self.layout();
        let Some(placement) = self.placement().filter(|placement| !placement.is_even()) else {
            return if down { selection.next_line(layout, extend) } else { selection.previous_line(layout, extend) };
        };
        let caret = selection.focus().geometry(layout, 0.0);
        let from = self.line_of(&caret);
        let to = if down { from + 1 } else { from.wrapping_sub(1) };
        let Some(line) = layout.get(to) else {
            return if down { selection.line_end(layout, extend) } else { selection.line_start(layout, extend) };
        };
        let x = caret.x0 as f32 + placement.shift(from).0 - placement.column_of(from) + placement.column_of(to) - placement.shift(to).0;
        let y = (line.metrics().block_min_coord + line.metrics().block_max_coord) / 2.0;
        if extend { selection.extend_to_point(layout, x, y) } else { Selection::from_point(layout, x, y) }
    }
}

pub(crate) fn height_of(placement: &Placement) -> f32 {
    placement.height
}

pub(crate) fn width_of(placement: &Placement, layout: &Layout<Color>) -> f32 {
    let right = |(index, line): (usize, parley::Line<Color>)| placement.shift(index).0 + line.metrics().offset + ink_width(line.metrics());
    layout.lines().enumerate().map(right).fold(0.0, f32::max)
}

#[cfg(test)]
mod tests {
    use super::*;

    const LEFT: Paragraph = Paragraph { align: Alignment::Left, line_height: 1.0, left: 0.0, right: 0.0, before: 0.0, after: 0.0 };

    fn block(text: &str, paragraphs: &[Paragraph], runs: &[Run], width: f32) -> TextBlock {
        let base = TextStyle { size: 20.0, ..TextStyle::default() };
        Fonts::new().flow(&Flow { text, base: &base, detail: TextDetail::default(), runs, paragraphs, width }, 1.0)
    }

    #[test]
    fn each_paragraph_keeps_its_own_side_and_room() {
        let paragraphs = [LEFT, Paragraph { align: Alignment::Right, before: 12.0, line_height: 2.0, ..LEFT }, Paragraph { align: Alignment::Center, left: 20.0, ..LEFT }];
        let text = block("một\nhai\nba", &paragraphs, &[], 200.0);
        assert_eq!(text.line_shift(0), (0.0, 0.0));
        assert!(text.line_shift(1).0 > 160.0 && text.line_shift(1).1 == 12.0);
        assert!(text.line_shift(2).0 > 90.0);
        assert!((text.height() - 92.0).abs() < 1.0, "{}", text.height());
    }

    #[test]
    fn a_run_has_its_own_size_and_a_raised_run_does_not_push_lines() {
        let big = Run { range: 0..3, style: TextStyle { size: 40.0, ..TextStyle::default() }, weight: 700.0, raise: 0.0 };
        assert!((block("abc def", &[LEFT], &[big.clone()], 400.0).height() - 40.0).abs() < 1.0);
        let raised = Run { raise: 8.0, style: TextStyle { size: 13.0, ..TextStyle::default() }, ..big };
        assert!((block("abc def", &[LEFT], &[raised], 400.0).height() - 20.0).abs() < 1.0);
    }

    #[test]
    fn columns_share_the_lines_and_the_pointer_finds_them() {
        let text = block("a\nb\nc\nd", &[LEFT; 4], &[], 100.0).into_columns(2, 24.0, 300.0);
        assert_eq!((text.line_shift(1).0, text.line_shift(2)), (0.0, (124.0, -40.0)));
        assert_eq!(text.height(), 40.0);
        let (x, y) = text.point(125.0, 25.0);
        assert_eq!(Selection::from_point(text.layout(), x, y).focus().index(), 6);
    }

    #[test]
    fn the_caret_steps_between_lines_that_start_elsewhere() {
        let text = block("abcdef\nx", &[LEFT, Paragraph { align: Alignment::Right, ..LEFT }], &[], 200.0);
        let start = Selection::from_byte_index(text.layout(), 0, Default::default());
        let below = text.step_line(&start, true, false);
        assert_eq!(below.focus().index(), 7);
        assert!(text.caret(&below.focus()).x0 > 180.0);
        assert_eq!(text.step_line(&below, false, false).focus().index(), 6);
    }

    #[test]
    fn stacked_letters_fill_columns_from_the_right() {
        let text = block("a\nb\nc\nd", &[LEFT; 4], &[], 30.0).into_stack(&Stack { starts: &[0, 3], height: 50.0, along: 0.0 });
        let places: Vec<_> = (0..4).map(|line| text.line_shift(line)).collect();
        assert_eq!(places, [(60.0, 0.0), (60.0, 0.0), (30.0, -40.0), (0.0, -60.0)]);
    }

    #[test]
    fn an_empty_text_has_one_line() {
        let text = block("", &[Paragraph { align: Alignment::Center, ..LEFT }], &[], 200.0);
        let caret = text.caret(&text.cursor_at(0.0, 0.0));
        assert!((caret.x0 - 100.0).abs() < 1.0 && caret.y1 > 10.0);
    }
}
