use crate::document::{Document, Selection};
use crate::locate::Hit;
use crate::tree::{self, Position};
use crate::typing::{step, Unit};
use crate::view::View;
use office_paint::Fonts;
use unicode_segmentation::UnicodeSegmentation;

const PAGE_OVERLAP: f64 = 0.9;
const LINE_NUDGE: f64 = 2.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Motion {
    Left,
    Right,
    WordLeft,
    WordRight,
    Up,
    Down,
    LineStart,
    LineEnd,
    ParagraphUp,
    ParagraphDown,
    PageUp,
    PageDown,
    DocumentStart,
    DocumentEnd,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Grain {
    Letter,
    Word,
    Paragraph,
}

impl Grain {
    pub fn of_clicks(clicks: u32) -> Self {
        match clicks {
            0 | 1 => Self::Letter,
            2 => Self::Word,
            _ => Self::Paragraph,
        }
    }
}

fn text_at<'a>(document: &'a Document, position: &Position) -> &'a str {
    tree::node_at(document.blocks(), &position.path).and_then(|node| node.inline()).map_or("", |inline| &inline.text)
}

fn sideways(document: &Document, from: &Position, unit: Unit, forward: bool) -> Position {
    let text = text_at(document, from);
    let next = step(text, from.offset, unit, forward);
    if next != from.offset {
        return Position::new(from.path.clone(), next);
    }
    match tree::step_leaf(document.blocks(), &from.path, forward) {
        Some(path) if forward => Position::new(path, 0),
        Some(path) => document.end_of(&path),
        None => from.clone(),
    }
}

fn paragraph(document: &Document, from: &Position, forward: bool) -> Position {
    if !forward && from.offset > 0 {
        return Position::new(from.path.clone(), 0);
    }
    match tree::step_leaf(document.blocks(), &from.path, forward) {
        Some(path) => Position::new(path, 0),
        None if forward => document.end_of(&from.path),
        None => Position::new(from.path.clone(), 0),
    }
}

fn grown(document: &Document, at: &Position, grain: Grain) -> Selection {
    let text = text_at(document, at);
    let place = |offset| Position::new(at.path.clone(), offset);
    match grain {
        Grain::Letter => Selection::caret(at.clone()),
        Grain::Paragraph => Selection { anchor: place(0), head: place(text.len()) },
        Grain::Word => {
            let mut parts = text.split_word_bound_indices().map(|(start, word)| (start, start + word.len()));
            let found = parts.clone().find(|(_, end)| at.offset < *end).or_else(|| parts.next_back());
            found.map_or_else(|| Selection::caret(at.clone()), |(start, end)| Selection { anchor: place(start), head: place(end) })
        }
    }
}

impl View {
    pub fn move_caret(&mut self, document: &mut Document, fonts: &mut Fonts, motion: Motion, extend: bool) {
        self.refresh(document, fonts);
        let selection = document.selection().clone();
        let goal = self.goal.take();
        let upstream = std::mem::take(&mut self.upstream);
        let collapse = !extend && !selection.is_empty() && matches!(motion, Motion::Left | Motion::Right);
        let head = if collapse {
            let (start, end) = selection.ordered();
            if motion == Motion::Left { start.clone() } else { end.clone() }
        } else {
            self.target(document, fonts, motion, (goal, upstream))
        };
        let anchor = if extend { selection.anchor } else { head.clone() };
        document.select(Selection { anchor, head });
        self.reveal(document, fonts);
    }

    fn target(&mut self, document: &Document, fonts: &mut Fonts, motion: Motion, (goal, upstream): (Option<f32>, bool)) -> Position {
        let head = document.selection().head.clone();
        let height = self.visible().1 * PAGE_OVERLAP;
        match motion {
            Motion::Left => sideways(document, &head, Unit::Letter, false),
            Motion::Right => sideways(document, &head, Unit::Letter, true),
            Motion::WordLeft => sideways(document, &head, Unit::Word, false),
            Motion::WordRight => sideways(document, &head, Unit::Word, true),
            Motion::ParagraphUp => paragraph(document, &head, false),
            Motion::ParagraphDown => paragraph(document, &head, true),
            Motion::DocumentStart => Position::new(tree::edge_of(document.blocks(), true).unwrap_or_default(), 0),
            Motion::DocumentEnd => document.end_of(&[document.blocks().len() - 1]),
            Motion::LineStart => self.line_edge(&head, upstream, fonts, false),
            Motion::LineEnd => self.line_edge(&head, upstream, fonts, true),
            Motion::Up => self.next_line(document, &head, fonts, (goal, upstream), false),
            Motion::Down => self.next_line(document, &head, fonts, (goal, upstream), true),
            Motion::PageUp => self.jump(&head, fonts, (goal, upstream), -height),
            Motion::PageDown => self.jump(&head, fonts, (goal, upstream), height),
        }
    }

    fn line_edge(&mut self, head: &Position, upstream: bool, fonts: &mut Fonts, end: bool) -> Position {
        let Some(slot) = head.path.first().copied() else { return head.clone() };
        self.ensure(slot..slot + 1, fonts);
        let spots = self.spots(self.places_of(slot));
        let Some(text) = spots.iter().find(|spot| spot.path == head.path).and_then(|spot| spot.unit.text()) else { return head.clone() };
        let Some(area) = text.caret(head.offset, upstream) else { return head.clone() };
        let index = text.line_at(area.y + area.height / 2.0);
        let range = text.line_range(&text.lines[index]);
        if !end {
            return Position::new(head.path.clone(), range.start);
        }
        let last = index + 1 == text.lines.len();
        let ends_hard = self.text_ends_hard(head, range.end);
        let offset = if ends_hard && !last { range.end - 1 } else { range.end };
        self.upstream = !last && !ends_hard;
        Position::new(head.path.clone(), offset)
    }

    fn text_ends_hard(&self, head: &Position, at: usize) -> bool {
        let node = if head.path.len() == 1 { Some(&self.slots[head.path[0]].node) } else { tree::node_at(self.slots[head.path[0]].node.children(), &head.path[1..]) };
        node.and_then(|node| node.inline()).is_some_and(|inline| inline.text[..at].ends_with(crate::inline::BREAK))
    }

    fn next_line(&mut self, document: &Document, head: &Position, fonts: &mut Fonts, (goal, upstream): (Option<f32>, bool), down: bool) -> Position {
        let Some((x, y, height)) = self.caret_area(head, upstream, fonts) else { return head.clone() };
        let start = x;
        let mut x = goal.map_or(x, |goal| self.beside(goal.into(), x));
        self.goal = Some(x as f32);
        let mut at = if down { y + f64::from(height) + LINE_NUDGE } else { y - LINE_NUDGE };
        let limit = self.extent().1;
        while at > 0.0 && at < limit {
            let Some((found, upstream)) = self.position_at(x, at, fonts) else { break };
            let Some((left, top, tall)) = self.caret_area(&found, upstream, fonts) else { break };
            let moved = if down { top > y + f64::from(height) / 2.0 } else { top + f64::from(tall) < y + f64::from(height) / 2.0 };
            if (moved || self.is_beside(left, start)) && found != *head {
                self.upstream = upstream;
                return found;
            }
            at += if down { f64::from(height) / 2.0 } else { -f64::from(height) / 2.0 };
            (x, at) = self.past_edge((x, at));
        }
        if down { document.end_of(&head.path) } else { Position::new(head.path.clone(), 0) }
    }

    fn jump(&mut self, head: &Position, fonts: &mut Fonts, (goal, upstream): (Option<f32>, bool), distance: f64) -> Position {
        let Some((x, y, _)) = self.caret_area(head, upstream, fonts) else { return head.clone() };
        let x = goal.map_or(x, |goal| self.beside(goal.into(), x));
        self.goal = Some(x as f32);
        self.scroll_by(0.0, distance);
        let (x, at) = self.past_edge((x, (y + distance).clamp(0.0, self.extent().1)));
        let Some((found, upstream)) = self.position_at(x, at, fonts) else { return head.clone() };
        self.upstream = upstream;
        found
    }

    pub fn press(&mut self, document: &mut Document, fonts: &mut Fonts, (x, y): (f32, f32), clicks: u32, extend: bool) -> Hit {
        let hit = self.hit(document, fonts, x, y);
        self.goal = None;
        match &hit {
            Hit::Outside => {}
            Hit::Check(item) => document.toggle_task(item),
            Hit::Text(_) => {
                let (x, y) = self.off_screen(x, y);
                let Some((at, upstream)) = self.position_at(x, y, fonts) else { return Hit::Outside };
                self.upstream = upstream;
                let anchor = extend.then(|| document.selection().anchor.clone());
                let picture = if extend || clicks > 1 { None } else { self.picture_at(x, y, fonts) };
                document.select(match anchor {
                    Some(anchor) => Selection { anchor, head: at },
                    None => picture.unwrap_or_else(|| grown(document, &at, Grain::of_clicks(clicks))),
                });
            }
        }
        hit
    }

    pub fn drag(&mut self, document: &mut Document, fonts: &mut Fonts, (x, y): (f32, f32), origin: &Selection, grain: Grain) {
        self.refresh(document, fonts);
        let (x, y) = self.off_screen(x, y);
        let Some((at, upstream)) = self.position_at(x, y, fonts) else { return };
        self.upstream = upstream;
        let there = grown(document, &at, grain);
        let (origin_start, origin_end) = origin.ordered();
        document.select(if there.anchor < *origin_start {
            Selection { anchor: origin_end.clone(), head: there.anchor }
        } else {
            Selection { anchor: origin_start.clone(), head: there.head }
        });
    }
}
