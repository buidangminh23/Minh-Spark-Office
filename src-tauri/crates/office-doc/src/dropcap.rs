use crate::art::{Art, Part, Placed};
use crate::floats::overlaid;
use crate::flow::Flow;
use crate::look::BlockLook;
use crate::node::{Kind, Node};
use crate::prepare::Prepared;
use crate::shown::{Swap, Swaps};
use crate::textflow::Frame;
use crate::units::TextUnit;
use office_paint::{Color, Shape, TextOptions, TextStyle};
use unicode_segmentation::UnicodeSegmentation;

const ACCENT: Color = Color::rgb(0x2b, 0x57, 0x9a);
const PLAIN_SCALE: f32 = 3.2;
const PLAIN_LINE: f32 = 0.85;
const PLAIN_PAD: (f32, f32) = (8.0, 4.0);
const LINED_LINE: f32 = 0.8;
const DEFAULT_GAP: f32 = 4.0;
const LINE_STEP: f32 = 1.5;
const LAST_LINE: f32 = 0.7;
const CAP_HEIGHT: f32 = 0.72;
const MARGIN_SHIFT: f32 = 0.8;
const MOST_LINES: f64 = 10.0;

#[derive(Clone, Debug)]
pub struct DropCap {
    scale: f32,
    line: f32,
    gap: f32,
    above: f32,
    in_margin: bool,
}

impl DropCap {
    pub fn of(node: &Node) -> Option<Self> {
        if node.kind != Kind::Paragraph || !node.flag("dropCap") {
            return None;
        }
        let in_margin = node.word("dropCapMode").as_deref() == Some("margin");
        Some(match node.number("dropCapLines").filter(|lines| *lines >= 1.0) {
            None => Self { scale: PLAIN_SCALE, line: PLAIN_LINE, gap: PLAIN_PAD.0, above: PLAIN_PAD.1, in_margin },
            Some(lines) => {
                let scale = ((lines.min(MOST_LINES) as f32 - 1.0) * LINE_STEP + LAST_LINE) / CAP_HEIGHT;
                let gap = node.number("dropCapGap").map_or(DEFAULT_GAP, |gap| gap.max(0.0) as f32);
                Self { scale, line: LINED_LINE, gap, above: 0.0, in_margin }
            }
        })
    }
}

fn first_letter(text: &str) -> Option<&str> {
    text.graphemes(true).next().filter(|letter| !letter.trim().is_empty() && !letter.contains(crate::inline::OBJECT))
}

impl Prepared {
    fn drop_first(&mut self, len: usize) {
        self.text.drain(..len);
        let cut = |range: &mut std::ops::Range<usize>| *range = range.start.saturating_sub(len)..range.end.saturating_sub(len);
        self.runs.iter_mut().for_each(|run| cut(&mut run.range));
        self.washes.iter_mut().for_each(|wash| cut(&mut wash.0));
        self.spacing.iter_mut().for_each(|entry| cut(&mut entry.0));
        self.holes.iter_mut().for_each(|hole| cut(&mut hole.range));
        self.underlines.iter_mut().for_each(|line| cut(&mut line.range));
        let mut swaps = Swaps::default();
        swaps.add(Swap { at: 0, len, shown: 0 });
        self.swaps.append_to(&mut swaps);
        self.swaps = swaps;
    }
}

impl Flow<'_> {
    pub fn drop_cap(&mut self, unit: &mut TextUnit, ready: &mut Prepared, (look, drop): (&BlockLook, &DropCap), frame: &mut Frame) {
        let Some(letter) = first_letter(&ready.text).map(str::to_owned) else { return };
        let style = ready.runs.first().map_or(&look.text, |run| &run.text);
        let style = TextStyle { size: style.size * drop.scale, bold: true, color: ACCENT, ..style.clone() };
        let size = style.size;
        let options = TextOptions { line_height: Some(drop.line), ..TextOptions::default() };
        let block = self.tools.fonts.layout(&letter, &style, &[], options, self.tools.scale);
        let shift = if drop.in_margin { size * MARGIN_SHIFT } else { 0.0 };
        let taken = (block.width() + drop.gap - shift).max(0.0);
        let height = drop.above + size * drop.line;
        let beside = frame.shapes.first().map_or(0.0, |shape| shape.x);
        unit.art.push(Placed { x: look.pad.0 + beside - shift, y: look.pad.1 + drop.above, art: Art { parts: vec![Part::Text { block: Box::new(block), x: 0.0, y: 0.0 }], ..Art::default() } });
        if taken > 0.0 {
            frame.shapes = overlaid(&frame.shapes, Shape { until: height, x: taken, width: 0.0 }, frame.width);
            frame.least = height;
        }
        ready.drop_first(letter.len());
    }
}
