use crate::flow::{Flow, Room};
use crate::format::TextAlign;
use crate::inline::{Inline, Picture};
use crate::look::{block_look, run_look, BlockLook, Script};
use crate::node::{Kind, Node};
use crate::units::{LineSpot, PieceBody, TextPiece, TextUnit, UnitBody, Words};
use office_paint::{Alignment, Color, Span, TextBlock, TextOptions, TextStyle};
use std::ops::Range;
use std::sync::Arc;

pub const IMAGE_MARGIN: f32 = 4.0;
const HIDDEN: Color = Color::BLACK.with_alpha(0);

struct Styled {
    range: Range<usize>,
    text: TextStyle,
    script: Script,
}

struct Prepared {
    text: String,
    runs: Vec<Styled>,
    washes: Vec<(Range<usize>, Color)>,
}

pub fn upper(text: &str) -> String {
    let raise = |letter: char| {
        let mut upper = letter.to_uppercase();
        match (upper.next(), upper.next()) {
            (Some(only), None) if only.len_utf8() == letter.len_utf8() => only,
            _ => letter,
        }
    };
    text.chars().map(raise).collect()
}

fn alignment(align: TextAlign) -> Alignment {
    match align {
        TextAlign::Left => Alignment::Left,
        TextAlign::Center => Alignment::Center,
        TextAlign::Right => Alignment::Right,
        TextAlign::Justify => Alignment::Justify,
    }
}

fn prepare(inline: &Inline, look: &BlockLook, range: &Range<usize>) -> Prepared {
    let mut ready = Prepared { text: String::with_capacity(range.len()), runs: Vec::new(), washes: Vec::new() };
    for (at, run) in inline.ranges() {
        let (start, end) = (at.start.max(range.start), at.end.min(range.end));
        if start >= end {
            continue;
        }
        let styled = run_look(&look.text, &run.marks);
        let words = &inline.text[start..end];
        ready.text.push_str(&if styled.caps || look.caps { upper(words) } else { words.to_owned() });
        let local = start - range.start..end - range.start;
        if let Some(wash) = styled.wash {
            ready.washes.push((local.clone(), wash));
        }
        ready.runs.push(Styled { range: local, text: styled.text, script: styled.script });
    }
    ready.text = ready.text.replace('\t', " ");
    ready
}

fn spans(runs: &[Styled], shown: Script) -> Vec<Span> {
    let style = |run: &Styled| if run.script == shown { run.text.clone() } else { TextStyle { color: HIDDEN, underline: false, strike: false, ..run.text.clone() } };
    runs.iter().map(|run| Span { range: run.range.clone(), style: style(run) }).collect()
}

fn size_of(text: &str, around: f32) -> Option<f32> {
    crate::look::pixels(text, around)
}

fn length(picture: &Picture, key: &str, around: f32) -> Option<f32> {
    match picture.attrs.text(key) {
        Some(text) => size_of(&text, around),
        None => picture.attrs.number(key).map(|size| size as f32).filter(|size| *size > 0.0),
    }
}

impl Flow<'_> {
    pub fn text(&mut self, node: &Node, room: &Room) {
        let Some(inline) = node.inline() else { return };
        let look = block_look(node, self.tools.sheet, &room.around);
        self.margin(look.before);
        let width = (room.width - look.left - look.right).max(1.0);
        let unit = self.text_unit(inline, &look, width);
        let height = unit.pieces.last().map_or(0.0, |piece| piece.y + piece.height) + look.pad.1;
        let placed = self.emit(room.x + look.left, width, height, UnitBody::Text(unit));
        placed.keep_next = node.kind == Kind::Heading || node.flag("keepNext");
        placed.break_before = node.flag("pageBreakBefore");
        placed.numbered = !node.flag("noLineNumbers");
        self.margin(look.after);
    }

    fn text_unit(&mut self, inline: &Inline, look: &BlockLook, width: f32) -> TextUnit {
        let inner = (width - 2.0 * look.pad.0).max(1.0);
        let mut unit = TextUnit { pieces: Vec::new(), lines: Vec::new(), pad: look.pad, fill: look.fill, border: look.border };
        let mut start = 0;
        for (range, picture) in inline.images() {
            if range.start > start {
                self.words(&mut unit, inline, look, start..range.start, inner);
            }
            self.image(&mut unit, range.clone(), picture, inner);
            start = range.end;
        }
        if start < inline.len() || start == 0 {
            self.words(&mut unit, inline, look, start..inline.len(), inner);
        }
        unit
    }

    fn words(&mut self, unit: &mut TextUnit, inline: &Inline, look: &BlockLook, range: Range<usize>, width: f32) {
        if look.first == 0.0 || range.start > 0 {
            return self.lines(unit, inline, look, range, (0.0, width));
        }
        let narrow = (width - look.first).max(1.0);
        let ready = prepare(inline, look, &range);
        let first = self.block(&ready, look, narrow, Script::Plain);
        let end = first.layout().get(0).map_or(range.end, |line| range.start + line.text_range().end);
        if end >= range.end {
            return self.lines(unit, inline, look, range, (look.first, narrow));
        }
        self.lines(unit, inline, look, range.start..end, (look.first, narrow));
        self.lines(unit, inline, look, end..range.end, (0.0, width));
    }

    fn block(&mut self, ready: &Prepared, look: &BlockLook, width: f32, shown: Script) -> TextBlock {
        let options = TextOptions { width: Some(width), align: alignment(look.align), line_height: Some(look.line) };
        self.tools.fonts.layout(&ready.text, &look.text, &spans(&ready.runs, shown), options, self.tools.scale)
    }

    fn lines(&mut self, unit: &mut TextUnit, inline: &Inline, look: &BlockLook, range: Range<usize>, (x, width): (f32, f32)) {
        let ready = prepare(inline, look, &range);
        let block = self.block(&ready, look, width, Script::Plain);
        let mut scripts = Vec::new();
        for (script, shift) in [(Script::Raised, -(look.text.size / 3.0 + 1.0)), (Script::Lowered, look.text.size / 5.0 + 1.0)] {
            if ready.runs.iter().any(|run| run.script == script) {
                scripts.push((self.block(&ready, look, width, script), shift));
            }
        }
        let y = unit.pieces.last().map_or(look.pad.1, |piece| piece.y + piece.height);
        let piece = unit.pieces.len();
        let mut top = y;
        for (line, spot) in block.layout().lines().enumerate() {
            let bottom = top + spot.metrics().line_height / self.tools.scale;
            unit.lines.push(LineSpot { piece, line, top, bottom });
            top = bottom;
        }
        unit.pieces.push(TextPiece { range, y, height: top - y, body: PieceBody::Text(Box::new(Words { block, x: look.pad.0 + x, scripts, washes: ready.washes })) });
    }

    fn image(&mut self, unit: &mut TextUnit, range: Range<usize>, picture: &Arc<Picture>, room: f32) {
        let (natural_width, natural_height) = self.tools.pictures.natural(picture);
        let width = length(picture, "width", room);
        let height = length(picture, "height", room).filter(|_| picture.attrs.text("height").is_none_or(|text| !text.ends_with('%')));
        let ratio = match (width, height) {
            (Some(width), Some(height)) => height / width,
            _ => natural_height / natural_width,
        };
        let wanted = width.or_else(|| height.map(|height| height / ratio)).unwrap_or(natural_width);
        let width = wanted.min(room);
        let height = width * ratio;
        let centered = picture.attrs.text("align").as_deref() == Some("center");
        let x = unit.pad.0 + if centered { (room - width) / 2.0 } else { 0.0 };
        let y = unit.pieces.last().map_or(unit.pad.1, |piece| piece.y + piece.height);
        let total = height + 2.0 * IMAGE_MARGIN;
        unit.lines.push(LineSpot { piece: unit.pieces.len(), line: 0, top: y, bottom: y + total });
        unit.pieces.push(TextPiece { range, y, height: total, body: PieceBody::Image { picture: picture.clone(), x, width, height } });
    }
}
