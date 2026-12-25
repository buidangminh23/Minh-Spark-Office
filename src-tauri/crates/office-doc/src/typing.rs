use crate::cut::cut;
use crate::document::{Document, StepKind};
use crate::inline::Inline;
use crate::marks::{MarkKind, Marks};
use crate::node::{Body, Kind, Node};
use crate::fields::Fields;
use crate::format::suited;
use crate::tree::{self, Path, Position};
use serde_json::Value as Json;
use std::sync::Arc;
use unicode_segmentation::UnicodeSegmentation;

const TAB: &str = "    ";
const MOST_INDENT: f64 = 8.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Unit {
    Letter,
    Word,
}

pub(crate) fn step(text: &str, at: usize, unit: Unit, forward: bool) -> usize {
    match (unit, forward) {
        (Unit::Letter, true) => text[at..].graphemes(true).next().map_or(at, |letter| at + letter.len()),
        (Unit::Letter, false) => text[..at].graphemes(true).next_back().map_or(at, |letter| at - letter.len()),
        (Unit::Word, true) => {
            let mut parts = text[at..].split_word_bounds().peekable();
            let first = parts.next().map_or(0, str::len);
            let gap: usize = parts.take_while(|part| part.trim().is_empty()).map(str::len).sum();
            at + first + gap
        }
        (Unit::Word, false) => {
            let mut parts = text[..at].split_word_bounds().rev().peekable();
            let mut gap = 0;
            while let Some(part) = parts.next_if(|part| part.trim().is_empty()) {
                gap += part.len();
            }
            at - gap - parts.next().map_or(0, str::len)
        }
    }
}

impl Document {
    pub(crate) fn leaf(&self) -> Option<(&Path, &Arc<Node>)> {
        let path = &self.selection.head.path;
        tree::node_at(&self.blocks, path).map(|node| (path, node))
    }

    pub fn typing_marks(&self) -> Marks {
        if let Some(marks) = &self.pending {
            return marks.clone();
        }
        let (start, _) = self.selection.ordered();
        let at = if self.selection.is_empty() { start.offset } else { start.offset + 1 };
        tree::node_at(&self.blocks, &start.path).and_then(|node| node.inline()).map(|inline| inline.marks_at(at.min(inline.len()))).unwrap_or_default()
    }

    pub fn delete_selection(&mut self) -> bool {
        if self.selection.is_empty() {
            return false;
        }
        if let Some(picked) = self.picked_cells() {
            self.transact(StepKind::Deleting, |document| if document.is_tracking() { document.strike_cells(&picked) } else { document.empty_cells(&picked) });
            return true;
        }
        let (start, end) = self.selection.ordered();
        let (start, end) = (start.clone(), end.clone());
        self.transact(StepKind::Deleting, |document| {
            if document.is_tracking() {
                return document.strike_out((&start, &end));
            }
            let first = start.path[0];
            document.rework(first..end.path[0] + 1, |blocks| cut(blocks, &start.below(first), &end.below(first)));
            document.place(start.path.clone(), start.offset);
        });
        true
    }

    fn ensure_text(&mut self) -> Position {
        let head = self.selection.head.clone();
        if tree::node_at(&self.blocks, &head.path).is_some_and(|node| node.inline().is_some()) {
            return head;
        }
        let Some((last, parent)) = head.path.split_last() else { return head };
        let next = tree::joined(parent, &[last + 1]);
        self.rework_at(&head.path, |blocks, path| {
            let Some((last, parent)) = path.split_last() else { return };
            if let Some(children) = tree::children_mut(blocks, parent) {
                children.insert(last + 1, Node::paragraph());
            }
        });
        self.place(next, 0);
        self.selection.head.clone()
    }

    pub(crate) fn insert_inline(&mut self, inline: Inline) {
        let at = self.ensure_text();
        let inline = self.signed(inline, tree::node_at(&self.blocks, &at.path).and_then(|node| Some((node.inline()?, at.offset))));
        let mut end = at.offset;
        self.rework_at(&at.path, |blocks, path| {
            let Some(node) = tree::node_mut(blocks, path) else { return };
            let inline = suited(inline, node.kind);
            end += inline.len();
            if let Some(text) = node.inline_mut() {
                text.insert(at.offset, inline);
            }
        });
        self.place(at.path, end);
    }

    pub fn type_text(&mut self, text: &str) {
        let text: String = text.chars().filter(|letter| !letter.is_control() && *letter != crate::inline::OBJECT).collect();
        if text.is_empty() {
            return;
        }
        let marks = self.typing_marks();
        self.transact(StepKind::Typing, |document| {
            document.delete_selection();
            document.insert_inline(Inline::plain(&text, marks));
        });
    }

    pub fn line_break(&mut self) {
        let marks = self.typing_marks();
        self.transact(StepKind::Other, |document| {
            document.delete_selection();
            document.insert_inline(if document.in_code() { Inline::plain("\n", Marks::default()) } else { Inline::line_break(marks) });
        });
    }

    pub fn insert_image(&mut self, source: &str, name: &str, width: Option<f32>) {
        let mut attrs = Fields::from([("src", source.into()), ("alt", name.into())]);
        if let Some(width) = width {
            attrs.set("width", &Json::from(width.round() as i64));
        }
        self.insert_picture(attrs);
    }

    pub fn backspace(&mut self, unit: Unit) {
        self.transact(StepKind::Deleting, |document| {
            let start = document.selection.ordered().0.clone();
            if document.delete_selection() {
                return document.place(start.path, start.offset);
            }
            let head = document.selection.head.clone();
            let Some(text) = document.leaf().and_then(|(_, node)| node.inline()).map(|inline| inline.text.clone()) else {
                return document.drop_leaf(&head.path);
            };
            if head.offset == 0 {
                return document.join_before(&head.path);
            }
            let start = step(&text, head.offset, unit, false);
            document.remove_text(&head.path, start..head.offset);
            document.place(head.path, start);
        });
    }

    pub fn delete_forward(&mut self, unit: Unit) {
        self.transact(StepKind::Deleting, |document| {
            if document.delete_selection() {
                return;
            }
            let head = document.selection.head.clone();
            let Some(text) = document.leaf().and_then(|(_, node)| node.inline()).map(|inline| inline.text.clone()) else {
                return document.drop_leaf(&head.path);
            };
            if head.offset == text.len() {
                return document.join_after(&head);
            }
            document.remove_text(&head.path, head.offset..step(&text, head.offset, unit, true));
        });
    }

    fn remove_text(&mut self, path: &[usize], range: std::ops::Range<usize>) {
        let offset = range.start;
        if self.is_tracking() && !self.in_code() {
            let place = |offset| Position::new(path.to_vec(), offset);
            return self.strike_out((&place(range.start), &place(range.end)));
        }
        self.rework_at(path, |blocks, path| {
            if let Some(inline) = tree::inline_mut(blocks, path) {
                inline.remove(range);
            }
        });
        self.place(path.to_vec(), offset);
    }

    pub(crate) fn drop_leaf(&mut self, path: &[usize]) {
        self.rework_at(path, tree::remove);
        self.place(path.to_vec(), 0);
    }

    fn join_before(&mut self, path: &[usize]) {
        if self.lift_first(path) {
            return;
        }
        if self.drop_empty_box(path) {
            return;
        }
        let Some(before) = tree::step_leaf(&self.blocks, path, false) else {
            return self.edit_leaf(path, become_paragraph);
        };
        let end = self.end_of(&before);
        if self.join(&before, path) {
            self.place(end.path, end.offset);
        }
    }

    fn drop_empty_box(&mut self, path: &[usize]) -> bool {
        let Some((0, holder)) = path.split_last() else { return false };
        let empty = |node: &Node| node.kind == Kind::TextBox && node.word("wordShape").is_none() && node.children().len() == 1 && node.children()[0].inline().is_some_and(Inline::is_empty);
        if !tree::node_at(&self.blocks, holder).is_some_and(|node| empty(node)) {
            return false;
        }
        self.drop_leaf(holder);
        true
    }

    fn join_after(&mut self, head: &Position) {
        if let Some(next) = tree::step_leaf(&self.blocks, &head.path, true) {
            self.join(&head.path, &next);
        }
    }

    fn join(&mut self, first: &[usize], second: &[usize]) -> bool {
        let cell = |path: &[usize]| tree::enclosing(&self.blocks, path, Kind::isolates);
        if cell(first) != cell(second) {
            return false;
        }
        let end = self.end_of(first);
        let is_text = |path: &[usize]| tree::node_at(&self.blocks, path).is_some_and(|node| node.inline().is_some());
        let gone = if is_text(first) { second } else { first };
        if !is_text(first) || !is_text(second) {
            let caret = tree::node_at(&self.blocks, if is_text(first) { first } else { second }).cloned();
            let offset = if is_text(first) { end.offset } else { 0 };
            self.rework_at(gone, tree::remove);
            let path = caret.and_then(|leaf| tree::find_leaf(&self.blocks, &leaf)).unwrap_or(first.to_vec());
            self.place(path, offset);
            return false;
        }
        let start = first[0];
        if self.is_tracking() {
            self.strike_out((&end, &Position::new(second.to_vec(), 0)));
            return true;
        }
        self.rework(start..second[0] + 1, |blocks| cut(blocks, &end.below(start), &Position::new(tree::rebased(second, start), 0)));
        self.place(end.path, end.offset);
        true
    }

    pub(crate) fn edit_leaf(&mut self, path: &[usize], change: impl FnOnce(&mut Node)) {
        self.rework_at(path, |blocks, path| {
            if let Some(node) = tree::node_mut(blocks, path) {
                change(node);
            }
        });
    }

    pub fn tab(&mut self) {
        self.transact(StepKind::Other, |document| {
            if document.next_cell() || document.sink() {
                return;
            }
            if document.selection.is_empty() {
                return document.type_text(TAB);
            }
            document.indent_by(1.0);
        });
    }

    pub fn back_tab(&mut self) {
        self.transact(StepKind::Other, |document| {
            if !document.previous_cell() && !document.lift() {
                document.indent_by(-1.0);
            }
        });
    }

    pub fn indent(&mut self, more: bool) {
        self.transact(StepKind::Other, |document| {
            let moved = if more { document.sink() } else { document.lift() };
            if !moved {
                document.indent_by(if more { 1.0 } else { -1.0 });
            }
        });
    }

    fn indent_by(&mut self, change: f64) {
        self.format_blocks(|node| {
            let indent = (node.number("indent").unwrap_or(0.0) + change).clamp(0.0, MOST_INDENT);
            node.set("indent", &if indent.fract() == 0.0 { Json::from(indent as i64) } else { Json::from(indent) });
        });
    }

    pub fn remove_link(&mut self) {
        let before = self.selection.clone();
        self.pick_link();
        self.restyle(|marks| marks.without(MarkKind::Link));
        self.select(before);
    }

    pub fn pick_link(&mut self) -> bool {
        let head = self.selection.head.clone();
        let Some(inline) = tree::node_at(&self.blocks, &head.path).and_then(|node| node.inline()).filter(|_| self.selection.is_empty()) else { return false };
        let link = |run: &crate::inline::Run| run.marks.attr(MarkKind::Link, "href");
        let runs: Vec<_> = inline.ranges().map(|(range, run)| (range, link(run))).collect();
        let Some(at) = runs.iter().position(|(range, link)| link.is_some() && range.start <= head.offset && head.offset <= range.end) else { return false };
        let same = |entry: &&(std::ops::Range<usize>, Option<String>)| entry.1 == runs[at].1;
        let from = runs[..=at].iter().rev().take_while(same).last().map_or(head.offset, |entry| entry.0.start);
        let to = runs[at..].iter().take_while(same).last().map_or(head.offset, |entry| entry.0.end);
        let place = |offset| Position::new(head.path.clone(), offset);
        self.select(crate::Selection { anchor: place(from), head: place(to) });
        true
    }
}

pub(crate) fn become_paragraph(node: &mut Node) {
    if !matches!(node.body, Body::Text(_)) || node.kind == Kind::Paragraph {
        return;
    }
    node.kind = Kind::Paragraph;
    if let Some(attrs) = node.attrs.take() {
        node.attrs = Some(Arc::new(attrs.without(&["level", "language", "numberLabel", "numberSlot"])));
    }
}
