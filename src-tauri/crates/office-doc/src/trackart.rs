use crate::art::{Art, Part, Placed};
use crate::effects::LineStyle;
use crate::fields::Fields;
use crate::flow::Flow;
use crate::look::{color, BlockLook, RunLook};
use crate::marks::{MarkKind, Marks};
use crate::node::Node;
use crate::track::{GONE_BREAK, NEW_BREAK};
use crate::units::{PieceBody, TextUnit};
use office_paint::{Color, TextOptions, TextStyle};
use parley::{Affinity, Cursor};

const INSERTED: Color = Color::rgb(0x1e, 0x7b, 0x34);
const DELETED: Color = Color::rgb(0xb3, 0x26, 0x1e);
const FORMATTED: Color = Color::rgb(0x7c, 0x3a, 0xed);
const COMMENT_WASH: Color = Color::rgb(0xfa, 0xcc, 0x15).with_alpha(71);
const COMMENT_LINE: Color = Color::rgb(0xea, 0xb3, 0x08);
const INSERTED_WASH: Color = INSERTED.with_alpha(18);
const DELETED_WASH: Color = DELETED.with_alpha(15);
const SIGN: &str = "¶";
const SIGN_GAP: f32 = 2.0;

#[derive(Clone, Copy, Debug)]
pub struct Tints {
    inserted: Color,
    deleted: Color,
}

impl Tints {
    pub fn of(page: &Fields) -> Self {
        let chosen = page.json("trackColors").unwrap_or_default();
        let tint = |key: &str, usual: Color| chosen[key].as_str().and_then(color).unwrap_or(usual);
        Self { inserted: tint("insertion", INSERTED), deleted: tint("deletion", DELETED) }
    }
}

fn over(below: Option<Color>, above: Color) -> Color {
    let Some(below) = below else { return above };
    let share = f32::from(above.alpha) / 255.0;
    let mix = |below: u8, above: u8| (f32::from(below) * (1.0 - share) + f32::from(above) * share).round() as u8;
    Color { red: mix(below.red, above.red), green: mix(below.green, above.green), blue: mix(below.blue, above.blue), alpha: below.alpha.max(above.alpha) }
}

impl RunLook {
    pub fn review(&mut self, marks: &Marks, tints: &Tints) {
        if marks.has(MarkKind::Comment) {
            self.wash = Some(over(self.wash, COMMENT_WASH));
            self.underline = self.underline.or(Some((LineStyle::Thick, Some(COMMENT_LINE))));
        }
        if marks.has(MarkKind::Insertion) {
            (self.text.color, self.text.underline) = (tints.inserted, true);
            self.wash = Some(over(self.wash, INSERTED_WASH));
        }
        if marks.has(MarkKind::Deletion) {
            (self.text.color, self.text.strike) = (tints.deleted, true);
            self.wash = Some(over(self.wash, DELETED_WASH));
        }
        if marks.has(MarkKind::FormatChange) {
            self.underline = self.underline.or(Some((LineStyle::Dotted, Some(FORMATTED))));
        }
    }
}

fn is_gone(node: &Node) -> bool {
    let scope = || node.inline()?.runs.last()?.marks.attr(MarkKind::Deletion, "scope");
    node.word(GONE_BREAK).is_some() || scope().is_some_and(|scope| !scope.starts_with("block:") && scope.contains(['a', 'A']))
}

impl Flow<'_> {
    pub fn break_sign(&mut self, unit: &mut TextUnit, node: &Node, look: &BlockLook) {
        let (gone, tints) = (is_gone(node), self.tools.sheet.tints);
        if !gone && node.word(NEW_BREAK).is_none() {
            return;
        }
        let Some((piece, words)) = unit.pieces.last().and_then(|piece| match &piece.body {
            PieceBody::Text(words) => Some((piece.y, words)),
            PieceBody::Image { .. } => None,
        }) else { return };
        let layout = words.block.layout();
        let Some((base, end)) = layout.lines().last().map(|line| (line.metrics().baseline / words.block.scale(), line.text_range().end)) else { return };
        let x = words.x + words.block.caret(&Cursor::from_byte_index(layout, end, Affinity::Upstream)).x0 as f32;
        let style = TextStyle { color: if gone { tints.deleted } else { tints.inserted }, underline: !gone, strike: gone, bold: false, ..look.text.clone() };
        let block = self.tools.fonts.layout(SIGN, &style, &[], TextOptions::default(), self.tools.scale);
        let own = block.layout().get(0).map_or(0.0, |line| line.metrics().baseline / block.scale());
        let art = Art { parts: vec![Part::Text { block: Box::new(block), x: SIGN_GAP, y: -own }], ..Art::default() };
        unit.art.push(Placed { art, x, y: piece + base });
    }
}
