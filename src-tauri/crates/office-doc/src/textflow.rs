use crate::art::Placed;
use crate::trim::Dress;
use crate::flow::{Flow, Room};
use crate::format::TextAlign;
use crate::inline::{Inline, Picture};
use crate::wrap::{Wrap, IMAGE_MARGIN};
use crate::look::{block_look, BlockLook, Script};
use crate::node::{Kind, Node};
use crate::prepare::Prepared;
use crate::units::{LineSpot, PieceBody, TextPiece, TextUnit, UnitBody, Words};
use office_paint::{Alignment, Rich, Shape, Span, TextBlock, TextOptions, TextStyle};
use parley::{Affinity, Cursor};
use std::ops::Range;
use std::sync::Arc;

pub struct Frame {
    pub width: f32,
    pub first: f32,
    pub shapes: Vec<Shape>,
    pub least: f32,
}

fn alignment(align: TextAlign) -> Alignment {
    match align {
        TextAlign::Left => Alignment::Left,
        TextAlign::Center => Alignment::Center,
        TextAlign::Right => Alignment::Right,
        TextAlign::Justify => Alignment::Justify,
    }
}

fn spot_of(block: &TextBlock, at: usize) -> (f32, f32) {
    let x = block.caret(&Cursor::from_byte_index(block.layout(), at, Affinity::Downstream)).x0 as f32;
    let line = block.layout().lines().find(|line| line.text_range().contains(&at));
    (x, line.map_or(0.0, |line| line.metrics().baseline / block.scale()))
}

impl Flow<'_> {
    pub fn text(&mut self, node: &Node, room: &Room) {
        let Some(inline) = node.inline() else { return };
        let mut look = block_look(node, self.tools.sheet, &room.around);
        if let Some(prefix) = self.prefix.take() {
            look.label = Some(prefix + look.label.as_deref().unwrap_or_default());
        }
        self.margin(look.before);
        let width = (room.width - look.left - look.right).max(1.0);
        let (left, inner) = (room.x + look.left + look.pad.0, (width - 2.0 * look.pad.0).max(1.0));
        self.around = self.shapes_at(left, inner);
        self.seat = (left, inner, self.top());
        let mut unit = self.text_unit(inline, &look, width);
        self.break_sign(&mut unit, node, &look);
        let height = unit.pieces.last().map_or(0.0, |piece| piece.y + piece.height) + look.pad.1;
        let reach = unit.floats.iter().map(|float| float.area.bottom()).fold(0.0, f32::max);
        let placed = self.emit(room.x + look.left, width, height, UnitBody::Text(unit));
        placed.reach = reach;
        placed.keep_next = node.kind == Kind::Heading || node.flag("keepNext");
        placed.break_before = node.flag("pageBreakBefore");
        placed.numbered = !node.flag("noLineNumbers");
        self.margin(look.after);
    }

    fn text_unit(&mut self, inline: &Inline, look: &BlockLook, width: f32) -> TextUnit {
        let inner = (width - 2.0 * look.pad.0).max(1.0);
        let mut unit = TextUnit { pieces: Vec::new(), lines: Vec::new(), art: Vec::new(), floats: Vec::new(), pad: look.pad, fill: look.fill, border: look.border };
        let mut start = 0;
        for (range, picture) in inline.images().filter(|entry| Wrap::of(&entry.1.attrs).is_in_line()) {
            if range.start > start {
                self.lines(&mut unit, inline, look, start..range.start, inner);
            }
            self.image(&mut unit, range.clone(), picture, inner);
            start = range.end;
        }
        if start < inline.len() || start == 0 {
            self.lines(&mut unit, inline, look, start..inline.len(), inner);
        }
        unit
    }

    fn block(&mut self, ready: &Prepared, look: &BlockLook, frame: &Frame, spans: &[Span]) -> TextBlock {
        let options = TextOptions { width: Some(frame.width), align: alignment(look.align), line_height: Some(look.line) };
        let rich = Rich { options, spacing: &ready.spacing, holes: &ready.holes, indent: frame.first, shapes: &frame.shapes, ..Rich::default() };
        self.tools.fonts.layout_rich(&ready.text, &look.text, spans, rich, self.tools.scale)
    }

    fn lines(&mut self, unit: &mut TextUnit, inline: &Inline, look: &BlockLook, range: Range<usize>, width: f32) {
        let mut ready = self.prepare(inline, look, (&range, width));
        let y = unit.pieces.last().map_or(look.pad.1, |piece| piece.y + piece.height);
        let afloat = unit.floats.len();
        for (at, picture) in inline.images().filter(|entry| range.contains(&entry.0.start)) {
            let spot = if at.start == range.start { (0.0, 0.0) } else { self.spot_in_text(&ready, look, (&range, y, width), at.start) };
            self.hang(unit, (at, picture), (look.pad.0 + spot.0, y + spot.1));
        }
        let mut frame = self.frame(look, &range, y, width);
        if let Some(drop) = look.drop.as_ref().filter(|_| range.start == 0) {
            self.drop_cap(unit, &mut ready, (look, drop), &mut frame);
        }
        let block = self.block(&ready, look, &frame, &ready.spans(|run| (run.script == Script::Plain).then(|| run.text.clone())));
        let mut scripts = Vec::new();
        for (script, shift) in [(Script::Raised, -(look.text.size / 3.0 + 1.0)), (Script::Lowered, look.text.size / 5.0 + 1.0)] {
            if ready.runs.iter().any(|run| run.script == script) {
                scripts.push((self.block(&ready, look, &frame, &ready.spans(|run| (run.script == script).then(|| run.text.clone()))), shift));
            }
        }
        let shadows = ready.shadows().into_iter().map(|shadow| {
            let spans = ready.spans(|run| run.shadows.contains(&shadow).then(|| TextStyle { color: shadow.tint(), ..run.text.clone() }));
            (shadow, self.block(&ready, look, &frame, &spans))
        }).collect();
        let piece = unit.pieces.len();
        for (hole, art) in ready.holes.iter().zip(std::mem::take(&mut ready.arts)) {
            let (x, down) = spot_of(&block, hole.range.start);
            unit.art.push(Placed { art, x: look.pad.0 + x, y: y + down });
        }
        for float in &mut unit.floats[afloat..] {
            let at = ready.swaps.shown(float.range.start - range.start);
            let anchored = matches!(Wrap::of(&float.picture.attrs), Wrap::Over { column: true, .. });
            float.line = if anchored { 0 } else { unit.lines.len() + block.layout().lines().position(|line| line.text_range().contains(&at)).unwrap_or(0) };
        }
        let mut top = y;
        for (line, spot) in block.layout().lines().enumerate() {
            let bottom = top + spot.metrics().line_height / self.tools.scale;
            unit.lines.push(LineSpot { piece, line, top, bottom });
            top = bottom;
        }
        let least = top.max(y + frame.least);
        let words = Words { block, x: look.pad.0, scripts, shadows, washes: ready.washes, underlines: ready.underlines, swaps: ready.swaps };
        unit.pieces.push(TextPiece { range, y, height: least - y, body: PieceBody::Text(Box::new(words)) });
    }

    fn frame(&self, look: &BlockLook, range: &Range<usize>, y: f32, width: f32) -> Frame {
        let shapes = self.around.iter().filter(|shape| shape.until > y).map(|shape| Shape { until: shape.until - y, ..*shape }).collect();
        Frame { width, first: if range.start == 0 { look.first } else { 0.0 }, shapes, least: 0.0 }
    }

    fn spot_in_text(&mut self, ready: &Prepared, look: &BlockLook, (range, y, width): (&Range<usize>, f32, f32), at: usize) -> (f32, f32) {
        let frame = self.frame(look, range, y, width);
        let block = self.block(ready, look, &frame, &ready.spans(|run| Some(run.text.clone())));
        let at = ready.swaps.shown(at - range.start);
        let before = block.layout().lines().take_while(|line| line.text_range().end <= at && line.text_range().end < ready.text.len());
        let top = before.map(|line| line.metrics().line_height / self.tools.scale).sum();
        (spot_of(&block, at).0, top)
    }

    fn beside(&self, width: f32, room: f32, mut y: f32) -> (f32, f32, f32) {
        for shape in &self.around {
            if y < shape.until && width <= shape.width {
                return (shape.x, shape.width, y);
            }
            y = y.max(shape.until);
        }
        (0.0, room, y)
    }

    fn image(&mut self, unit: &mut TextUnit, range: Range<usize>, picture: &Arc<Picture>, room: f32) {
        let (width, height) = self.picture_size(picture, room);
        let align = picture.attrs.text("align").unwrap_or_default();
        let spare = Dress::of(&picture.attrs, self.tools.sheet.effect).spare * room;
        let y = unit.pieces.last().map_or(unit.pad.1, |piece| piece.y + piece.height);
        let (left, room, y) = self.beside(width, room, y);
        let (above, below, share, shift) = match Wrap::of(&picture.attrs) {
            Wrap::Band { above, below, left } => (above, below, if align == "left" { 0.0 } else if align == "right" { 1.0 } else { 0.5 }, left),
            _ => (IMAGE_MARGIN, IMAGE_MARGIN + spare, if align == "center" { 0.5 } else { 0.0 }, 0.0),
        };
        let x = unit.pad.0 + left + shift + (room - width) * share;
        let total = (above + height + below).max(1.0);
        unit.lines.push(LineSpot { piece: unit.pieces.len(), line: 0, top: y, bottom: y + total });
        unit.pieces.push(TextPiece { range, y, height: total, body: PieceBody::Image { picture: picture.clone(), x, top: above, width, height } });
    }
}
