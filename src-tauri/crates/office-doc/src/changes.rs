use crate::document::{Document, Selection, StepKind};
use crate::inline::{Inline, OBJECT};
use crate::marks::{Mark, MarkKind, Marks};
use crate::node::{Blocks, Node};
use crate::track::{author_of, join_next, GONE_BREAK, NEW_BREAK};
use crate::tree::{self, Path, Position};
use serde_json::Value as Json;
use std::collections::BTreeMap;
use std::ops::Range;
use std::sync::Arc;

const BREAK_SIGN: char = '¶';
const WHOLE_BLOCK: &str = "block:";
const FORMATS: [(MarkKind, &str); 10] = [
    (MarkKind::Bold, "Đậm"),
    (MarkKind::Italic, "Nghiêng"),
    (MarkKind::Underline, "Gạch chân"),
    (MarkKind::Strike, "Gạch ngang"),
    (MarkKind::Subscript, "Chỉ số dưới"),
    (MarkKind::Superscript, "Chỉ số trên"),
    (MarkKind::TextStyle, "Phông, cỡ hoặc màu chữ"),
    (MarkKind::Highlight, "Tô sáng"),
    (MarkKind::Code, "Mã"),
    (MarkKind::Link, "Liên kết"),
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ChangeKind {
    Inserted,
    Deleted,
    Formatted,
}

const KINDS: [(ChangeKind, MarkKind); 3] = [(ChangeKind::Inserted, MarkKind::Insertion), (ChangeKind::Deleted, MarkKind::Deletion), (ChangeKind::Formatted, MarkKind::FormatChange)];

#[derive(Clone, Debug, PartialEq)]
pub struct Change {
    pub kind: ChangeKind,
    pub path: Path,
    pub range: Range<usize>,
    pub ends: bool,
    pub text: String,
    pub author: String,
    pub date: f64,
    pub formats: Vec<&'static str>,
}

fn ops_of(mark: &Mark) -> Vec<Json> {
    let ops = mark.attrs.as_ref().and_then(|attrs| attrs.text("ops"));
    ops.and_then(|ops| serde_json::from_str(&ops).ok()).unwrap_or_default()
}

fn formats_of(mark: &Mark) -> Vec<&'static str> {
    let mut names = Vec::new();
    for op in ops_of(mark) {
        let kind = op["mark"]["type"].as_str().and_then(MarkKind::parse);
        let name = FORMATS.iter().find(|format| Some(format.0) == kind).map(|format| format.1);
        names.extend(name.filter(|name| !names.contains(name)));
    }
    names
}

fn undone(marks: &Marks, mark: &Mark) -> Marks {
    let mut marks = marks.clone();
    for op in ops_of(mark).iter().rev() {
        let Some(kind) = op["mark"]["type"].as_str().and_then(MarkKind::parse) else { continue };
        let attrs = op["mark"].get("attrs").and_then(|attrs| crate::fields::Fields::parse(&attrs.to_string()).ok()).map(Arc::new);
        marks = if op["op"] == "add" { marks.without(kind) } else { marks.with(kind, attrs) };
    }
    marks
}

fn collect(found: &mut Vec<Change>, path: &Path, node: &Node) {
    let Some(inline) = node.inline() else { return };
    for (range, run) in inline.ranges() {
        for (kind, name) in KINDS {
            let Some(mark) = run.marks.get(name) else { continue };
            let attrs = mark.attrs.clone().unwrap_or_default();
            let author = attrs.text("author").unwrap_or_default();
            let text = inline.text[range.clone()].replace(OBJECT, "");
            let open = found.iter_mut().rev().take(KINDS.len()).find(|last| last.kind == kind && last.path == *path && last.range.end == range.start && last.author == author);
            match open {
                Some(last) => (last.range.end, last.text) = (range.end, std::mem::take(&mut last.text) + &text),
                None => found.push(Change { kind, path: path.clone(), range: range.clone(), ends: false, text, author, date: attrs.number("date").unwrap_or(0.0), formats: formats_of(mark) }),
            }
        }
    }
    for (kind, key) in [(ChangeKind::Inserted, NEW_BREAK), (ChangeKind::Deleted, GONE_BREAK)] {
        let Some((author, date)) = node.word(key).and_then(|raw| author_of(&raw)) else { continue };
        let end = inline.len();
        match found.iter_mut().find(|change| change.kind == kind && change.path == *path && change.range.end == end && change.author == author) {
            Some(open) => {
                open.ends = true;
                open.text.push(BREAK_SIGN);
            }
            None => found.push(Change { kind, path: path.clone(), range: end..end, ends: true, text: BREAK_SIGN.to_string(), author, date, formats: Vec::new() }),
        }
    }
}

#[derive(Default)]
struct Dropped {
    before: bool,
    after: bool,
    whole: bool,
}

impl Dropped {
    fn note(&mut self, mark: Option<&Mark>, (first, last): (bool, bool)) {
        let scope = mark.and_then(|mark| mark.attrs.as_ref()?.text("scope")).unwrap_or_default();
        if scope.starts_with(WHOLE_BLOCK) {
            self.whole = true;
            return;
        }
        self.before |= first && scope.contains('B');
        self.after |= last && scope.contains(['a', 'A']);
    }
}

fn settle(inline: &mut Inline, spots: &[(Range<usize>, bool)], accept: bool) -> Dropped {
    let (kept, gone) = if accept { (MarkKind::Insertion, MarkKind::Deletion) } else { (MarkKind::Deletion, MarkKind::Insertion) };
    let old = std::mem::take(inline);
    let mut dropped = Dropped::default();
    for (range, run) in old.ranges() {
        let mut part = old.slice(range.clone());
        if !spots.iter().any(|spot| spot.0.start <= range.start && range.end <= spot.0.end) {
            inline.append(part);
            continue;
        }
        if run.marks.has(gone) {
            if accept {
                dropped.note(run.marks.get(gone), (range.start == 0, range.end == old.len()));
            }
            continue;
        }
        part.restyle(0..range.len(), |marks| {
            let changed = marks.get(MarkKind::FormatChange).filter(|_| !accept);
            changed.map_or_else(|| marks.clone(), |mark| undone(marks, mark)).without(kept).without(MarkKind::FormatChange)
        });
        inline.append(part);
    }
    dropped
}

fn resolve_leaf(blocks: &mut Blocks, path: &Path, spots: &[(Range<usize>, bool)], accept: bool) {
    let Some(node) = tree::node_mut(blocks, path) else { return };
    let ends = spots.iter().any(|spot| spot.1);
    let (kept, gone) = if accept { (NEW_BREAK, GONE_BREAK) } else { (GONE_BREAK, NEW_BREAK) };
    let joins = ends && node.word(gone).is_some();
    if ends {
        node.set(kept, &Json::Null);
    }
    let Some(inline) = node.inline_mut() else { return };
    let dropped = settle(inline, spots, accept);
    let empty = inline.is_empty();
    if dropped.whole && empty {
        return tree::remove(blocks, path);
    }
    if joins || dropped.after {
        join_next(blocks, path);
    }
    if let Some(before) = tree::step_leaf(blocks, path, false).filter(|_| dropped.before) {
        join_next(blocks, &before);
    }
}

impl Change {
    pub fn selection(&self) -> Selection {
        let place = |offset| Position::new(self.path.clone(), offset);
        Selection { anchor: place(self.range.start), head: place(self.range.end) }
    }
}

impl Document {
    pub fn changes(&self) -> Vec<Change> {
        let mut found = Vec::new();
        let start = tree::edge_of(&self.blocks, true).unwrap_or_default();
        for (path, node) in tree::leaves(&self.blocks, &start, &[usize::MAX]) {
            collect(&mut found, &path, node);
        }
        found
    }

    pub fn changes_here(&self) -> Vec<Change> {
        let (start, end) = self.selection.ordered();
        let changes = self.changes();
        let edges = |change: &Change| (Position::new(change.path.clone(), change.range.start), Position::new(change.path.clone(), change.range.end + usize::from(change.ends)));
        let inside: Vec<Change> = changes.iter().filter(|change| { let (from, to) = edges(change); from < *end && to > *start }).cloned().collect();
        if !inside.is_empty() {
            return inside;
        }
        changes.into_iter().find(|change| { let (from, to) = edges(change); from <= *end && to >= *start }).into_iter().collect()
    }

    pub fn resolve(&mut self, changes: &[Change], accept: bool) {
        let mut leaves: BTreeMap<Path, Vec<(Range<usize>, bool)>> = BTreeMap::new();
        for change in changes {
            leaves.entry(change.path.clone()).or_default().push((change.range.clone(), change.ends));
        }
        let (Some(first), Some(last)) = (leaves.keys().next(), leaves.keys().next_back()) else { return };
        let (caret, from) = (Position::new(first.clone(), changes[0].range.start), first[0].saturating_sub(1));
        let until = (last[0] + 2).min(self.blocks.len());
        self.transact(StepKind::Other, |document| {
            document.rework(from..until, |blocks| {
                for (path, spots) in leaves.iter().rev() {
                    resolve_leaf(blocks, &tree::rebased(path, from), spots, accept);
                }
            });
            document.select(Selection::caret(caret));
        });
    }
}
