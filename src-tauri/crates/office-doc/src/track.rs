use crate::cells::Picked;
use crate::cut::cut;
use crate::document::{Document, Selection};
use crate::fields::Fields;
use crate::inline::Inline;
use crate::marks::{Mark, MarkKind, Marks};
use crate::node::{Attrs, Blocks, Body, Kind, Node};
use crate::tree::{self, children_at, node_at, step_leaf, Path, Position};
use chrono::Utc;
use serde_json::{json, Value as Json};
use std::ops::Range;
use std::sync::Arc;

pub(crate) const NEW_BREAK: &str = "insertedBreak";
pub(crate) const GONE_BREAK: &str = "deletedBreak";
const REVIEW: [MarkKind; 4] = [MarkKind::Comment, MarkKind::Insertion, MarkKind::Deletion, MarkKind::FormatChange];

pub(crate) fn now() -> i64 {
    Utc::now().timestamp_millis()
}

fn stamp(name: &str) -> Attrs {
    Some(Arc::new(Fields::from([("author", name.into()), ("date", now().into())])))
}

fn break_stamp(name: &str) -> Json {
    json!({"author": name, "date": now()}).to_string().into()
}

pub(crate) fn author_of(raw: &str) -> Option<(String, f64)> {
    let stamp = Fields::parse(raw).ok()?;
    Some((stamp.text("author").unwrap_or_default(), stamp.number("date").unwrap_or(0.0)))
}

pub(crate) fn has_break(node: &Node) -> bool {
    matches!(node.kind, Kind::Paragraph | Kind::Heading)
}

pub(crate) fn closing(node: &Node) -> [Json; 2] {
    [NEW_BREAK, GONE_BREAK].map(|key| node.word(key).map_or(Json::Null, Json::from))
}

pub(crate) fn close_as(node: &mut Node, [new, gone]: &[Json; 2]) {
    if has_break(node) {
        node.set(NEW_BREAK, new);
        node.set(GONE_BREAK, gone);
    }
}

pub(crate) fn opened(node: &mut Node, author: Option<&str>) {
    close_as(node, &[author.map_or(Json::Null, break_stamp), Json::Null]);
}

fn mark_json(mark: &Mark) -> Json {
    let mut json = json!({"type": mark.kind.name()});
    for (key, raw) in mark.attrs.iter().flat_map(|attrs| attrs.iter()) {
        json["attrs"][key] = serde_json::from_str(raw).unwrap_or(Json::Null);
    }
    json
}

impl Marks {
    pub(crate) fn by(&self, kind: MarkKind, name: &str) -> Option<&Mark> {
        self.get(kind).filter(|mark| mark.attrs.as_ref().and_then(|attrs| attrs.text("author")).unwrap_or_default() == name)
    }

    pub(crate) fn cleared(&self) -> Self {
        self.iter().filter(|mark| mark.kind == MarkKind::Link || REVIEW.contains(&mark.kind)).cloned().collect::<Vec<_>>().into()
    }

    pub(crate) fn noted(&self, old: &Self, name: &str) -> Self {
        let formats = |marks: &Self| marks.iter().filter(|mark| !REVIEW.contains(&mark.kind)).cloned().collect::<Vec<_>>();
        let (before, after) = (formats(old), formats(self));
        let step = |op: &str, mark: &Mark| json!({"op": op, "mark": mark_json(mark)});
        let known = old.attr(MarkKind::FormatChange, "ops").and_then(|ops| serde_json::from_str::<Vec<Json>>(&ops).ok()).unwrap_or_default();
        let mut ops = known.clone();
        ops.extend(before.iter().filter(|mark| !after.contains(mark)).map(|mark| step("remove", mark)));
        ops.extend(after.iter().filter(|mark| !before.contains(mark)).map(|mark| step("add", mark)));
        if ops.len() == known.len() {
            return self.clone();
        }
        let attrs = Fields::from([("author", name.into()), ("date", now().into()), ("ops", Json::Array(ops).to_string().into())]);
        self.with(MarkKind::FormatChange, Some(Arc::new(attrs)))
    }
}

impl Inline {
    fn neighbour(&self, range: &Range<usize>, kind: MarkKind, name: &str) -> Option<Attrs> {
        let touching = self.ranges().filter(|(at, _)| at.end == range.start || at.start == range.end);
        touching.filter_map(|(_, run)| run.marks.by(kind, name)).next().map(|mark| mark.attrs.clone())
    }

    fn written_by(&mut self, stamp: &Attrs) {
        self.restyle(0..self.len(), |marks| marks.without(MarkKind::FormatChange).with(MarkKind::Insertion, stamp.clone()));
    }

    fn strike(&mut self, range: Range<usize>, name: &str) {
        let stamp = self.neighbour(&range, MarkKind::Deletion, name).unwrap_or_else(|| stamp(name));
        let mut middle = self.split_off(range.start);
        let tail = middle.split_off(range.len());
        for (at, run) in middle.ranges().filter(|(_, run)| run.marks.by(MarkKind::Insertion, name).is_none()) {
            let mut part = middle.slice(at);
            if !run.marks.has(MarkKind::Deletion) {
                part.restyle(0..part.len(), |marks| marks.with(MarkKind::Deletion, stamp.clone()));
            }
            self.append(part);
        }
        self.append(tail);
    }
}

pub(crate) fn mark_new(node: &Arc<Node>, name: &str) -> Arc<Node> {
    let signed = signed_text(node, name);
    if !has_break(&signed) {
        return signed;
    }
    let mut copy = Node::clone(&signed);
    opened(&mut copy, Some(name));
    Arc::new(copy)
}

fn signed_text(node: &Arc<Node>, name: &str) -> Arc<Node> {
    let mut copy = Node::clone(node);
    opened(&mut copy, None);
    match &mut copy.body {
        Body::Text(inline) if node.kind != Kind::CodeBlock => inline.written_by(&stamp(name)),
        Body::Blocks(children) if node.kind.isolates() => *children = children.iter().map(|child| signed_text(child, name)).collect(),
        Body::Blocks(children) => *children = children.iter().map(|child| mark_new(child, name)).collect(),
        _ => {}
    }
    Arc::new(copy)
}

pub(crate) fn next_in_cell(blocks: &Blocks, path: &[usize]) -> Option<Path> {
    let cell = |path: &[usize]| tree::enclosing(blocks, path, Kind::isolates);
    step_leaf(blocks, path, true).filter(|next| cell(next) == cell(path))
}

pub(crate) fn join_next(blocks: &mut Blocks, path: &[usize]) {
    let Some(len) = node_at(blocks, path).and_then(|node| node.inline()).map(Inline::len) else { return };
    let next = next_in_cell(blocks, path);
    let alone = children_at(blocks, &path[..path.len() - 1]).len() == 1;
    if len == 0 && (next.is_some() || !alone) {
        return tree::remove(blocks, path);
    }
    match next.filter(|next| node_at(blocks, next).is_some_and(|node| node.inline().is_some())) {
        Some(next) => cut(blocks, &Position::new(path.to_vec(), len), &Position::new(next, 0)),
        None => {
            if let Some(node) = tree::node_mut(blocks, path) {
                opened(node, None);
            }
        }
    }
}

fn strike_break(node: &mut Node, name: &str) -> bool {
    if !has_break(node) {
        return false;
    }
    let own = node.word(NEW_BREAK).and_then(|raw| author_of(&raw)).is_some_and(|stamp| stamp.0 == name);
    if !own && node.word(GONE_BREAK).is_none() {
        node.set(GONE_BREAK, &break_stamp(name));
    }
    own
}

fn strike(blocks: &mut Blocks, (start, end): (&Position, &Position), name: &str) {
    let covered: Vec<Path> = tree::leaves(blocks, &start.path, &end.path).map(|leaf| leaf.0).collect();
    for (index, path) in covered.iter().enumerate().rev() {
        let crosses = index + 1 < covered.len() && next_in_cell(blocks, path).is_some();
        let Some(node) = tree::node_mut(blocks, path) else { continue };
        let in_code = node.kind == Kind::CodeBlock;
        let joins = crosses && strike_break(node, name);
        if let Some(inline) = node.inline_mut() {
            let from = if index == 0 { start.offset } else { 0 };
            let to = if index + 1 == covered.len() { end.offset } else { inline.len() };
            if in_code { inline.remove(from..to) } else { inline.strike(from..to, name) }
        }
        if joins {
            join_next(blocks, path);
        }
    }
}

struct Behind {
    blocks: usize,
    leaves: usize,
    text: usize,
}

fn leaves_of(blocks: &Blocks, slot: usize) -> Vec<Path> {
    let Some(first) = blocks.get(slot).and_then(|node| tree::edge_leaf(node, true)) else { return Vec::new() };
    tree::leaves(blocks, &tree::joined(&[slot], &first), &[slot, usize::MAX]).map(|leaf| leaf.0).collect()
}

impl Behind {
    fn of(blocks: &Blocks, at: &Position) -> Self {
        let slot = at.path[0];
        let leaves = leaves_of(blocks, slot);
        let index = leaves.iter().position(|path| *path == at.path).unwrap_or_default();
        let len = node_at(blocks, &at.path).and_then(|node| node.inline()).map_or(0, Inline::len);
        Self { blocks: blocks.len() - slot, leaves: leaves.len() - index, text: len.saturating_sub(at.offset) }
    }

    fn find(&self, blocks: &Blocks) -> Position {
        let leaves = leaves_of(blocks, blocks.len().saturating_sub(self.blocks));
        let path = leaves.len().checked_sub(self.leaves).map(|index| leaves[index].clone()).unwrap_or_default();
        let len = node_at(blocks, &path).and_then(|node| node.inline()).map_or(0, Inline::len);
        Position::new(path, len.saturating_sub(self.text))
    }
}

impl Document {
    pub fn set_tracking(&mut self, author: Option<&str>) {
        self.tracking = author.map(str::to_owned);
    }

    pub fn is_tracking(&self) -> bool {
        self.tracking.is_some()
    }

    pub(crate) fn strike_out(&mut self, (start, end): (&Position, &Position)) {
        let Some(name) = self.tracking.clone() else { return };
        let first = start.path[0];
        let behind = Behind::of(&self.blocks, end);
        self.rework(first..end.path[0] + 1, |blocks| strike(blocks, (&start.below(first), &end.below(first)), &name));
        let end = behind.find(&self.blocks);
        self.select(Selection::caret(end));
    }

    pub(crate) fn strike_cells(&mut self, picked: &Picked) {
        let cells = picked.paths();
        for cell in &cells {
            let first = node_at(&self.blocks, cell).and_then(|node| tree::edge_leaf(node, true)).map(|tail| tree::joined(cell, &tail));
            if let Some(first) = first {
                let end = self.end_of(cell);
                self.strike_out((&Position::new(first, 0), &end));
            }
        }
        if let Some(first) = cells.first() {
            self.place(tree::joined(first, &[0]), 0);
        }
    }

    pub(crate) fn signed(&self, mut inline: Inline, into: Option<(&Inline, usize)>) -> Inline {
        if let Some(name) = &self.tracking {
            let near = into.and_then(|(text, at)| text.neighbour(&(at..at), MarkKind::Insertion, name));
            inline.written_by(&near.unwrap_or_else(|| stamp(name)));
        }
        inline
    }
}
