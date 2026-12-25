use crate::document::Document;
use crate::inline::BREAK;
use crate::locate::Spot;
use crate::node::{Kind, Node};
use crate::paint::Painter;
use crate::softhyphen::SOFT_HYPHEN;
use crate::tree::node_at;
use crate::units::{PieceBody, TextUnit};
use crate::view::View;
use office_paint::{Color, Rect, TextOptions, TextStyle};
use parley::PositionedLayoutItem;
use std::ops::Range;

const SIGN: Color = Color::rgb(0x8a, 0xa4, 0xd6);
const SIGN_SHARE: f32 = 0.66;
const DOT: f32 = 2.0;
const END_GAP: f32 = 2.0;
const NO_BREAK_SPACE: char = '\u{a0}';

struct Sign {
    text: &'static str,
    x: f32,
    y: f32,
    size: f32,
    color: Color,
}

fn has_end_sign(node: &Node) -> bool {
    matches!(node.kind, Kind::Paragraph | Kind::Heading)
}

fn hyphen(unit: &TextUnit, line: usize, source: &str) -> Option<Sign> {
    let spot = &unit.lines[line];
    let end = unit.line_range(spot).end;
    if end == source.len() || !source[..end].ends_with(SOFT_HYPHEN) {
        return None;
    }
    let PieceBody::Text(words) = &unit.pieces[spot.piece].body else { return None };
    let run = words.block.layout().get(spot.line)?.items().filter_map(|item| if let PositionedLayoutItem::GlyphRun(run) = item { Some(run) } else { None }).last()?;
    let area = unit.caret(end, true)?;
    Some(Sign { text: "-", x: area.x, y: area.y, size: run.run().font_size(), color: run.style().brush })
}

fn sign_at(unit: &TextUnit, (at, letter): (usize, char)) -> Option<(Rect, &'static str)> {
    let text = match letter {
        ' ' | NO_BREAK_SPACE => "",
        '\t' => "→",
        BREAK => "↵",
        _ => return None,
    };
    let start = unit.caret(at, false)?;
    let end = unit.caret(at + letter.len_utf8(), true).filter(|end| text.is_empty() && end.y == start.y).map_or(start.x, |end| end.x);
    Some((Rect { width: (end - start.x).max(0.0), ..start }, text))
}

fn signs(unit: &TextUnit, node: &Node, lines: &Range<usize>) -> Vec<(Rect, &'static str)> {
    let Some(inline) = node.inline() else { return Vec::new() };
    let end = unit.caret(inline.len(), false).filter(|_| has_end_sign(node)).map(|area| (Rect { x: area.x + END_GAP, ..area }, "¶"));
    let shown = |area: &Rect| lines.contains(&unit.line_at(area.y + area.height / 2.0));
    inline.text.char_indices().filter_map(|spot| sign_at(unit, spot)).chain(end).filter(|(area, _)| shown(area)).collect()
}

impl View {
    pub(crate) fn paint_signs(&self, painter: &mut Painter, places: Range<usize>) {
        for spot in self.spots(places).iter().filter(|spot| spot.turn.is_none()) {
            let (Some(unit), Some(node)) = (spot.unit.text(), node_at(painter.document.blocks(), &spot.path)) else { continue };
            let at = self.on_screen(spot.x, spot.y);
            self.paint_hyphens(painter, (spot, unit), at);
            if !self.signs || self.is_plain {
                continue;
            }
            for (area, text) in signs(unit, node, &spot.lines) {
                if text.is_empty() {
                    painter.surface.fill(Rect::new(at.0 + area.x + (area.width - DOT) / 2.0, at.1 + area.y + (area.height - DOT) / 2.0, DOT, DOT), SIGN);
                    continue;
                }
                let size = area.height * SIGN_SHARE;
                paint_sign(painter, &Sign { text, x: at.0 + area.x, y: at.1 + area.y, size, color: SIGN });
            }
        }
    }

    fn paint_hyphens(&self, painter: &mut Painter, (spot, unit): (&Spot, &TextUnit), at: (f32, f32)) {
        let Some(source) = source(painter.document, spot) else { return };
        for sign in spot.lines.clone().filter_map(|line| hyphen(unit, line, &source)) {
            let size = sign.size / self.laid_scale();
            paint_sign(painter, &Sign { x: at.0 + sign.x, y: at.1 + sign.y, size, ..sign });
        }
    }
}

fn source(document: &Document, spot: &Spot) -> Option<String> {
    let inline = node_at(document.blocks(), &spot.path)?.inline()?;
    inline.text.contains(SOFT_HYPHEN).then(|| inline.text.clone())
}

fn paint_sign(painter: &mut Painter, sign: &Sign) {
    let style = TextStyle { size: sign.size, color: sign.color, ..TextStyle::default() };
    let block = painter.fonts.layout(sign.text, &style, &[], TextOptions::default(), painter.surface.scale());
    painter.fonts.draw(painter.surface, &block, sign.x, sign.y);
}
