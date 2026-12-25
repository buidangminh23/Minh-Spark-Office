use super::recipients::Recipients;
use super::render::{is_merge, merge_atoms, options_of, Answers, Merging};
use super::word;
use crate::atom::{Atom, AtomKind};
use crate::document::{Document, StepKind};
use crate::error::DocError;
use crate::fields::Fields;
use crate::inline::{Inline, Piece, Run};
use crate::marks::Marks;
use crate::node::{Blocks, Kind, Node};
use crate::tree;
use serde_json::{json, Value as Json};
use std::sync::Arc;

const PLAN_KEYS: [&str; 2] = ["mergeType", "mergeEmail"];
const SERIES: &str = "series";
const STYLES: &str = "styles";
const NEXT: &str = "next";

pub struct MergedCopy {
    pub first: usize,
    blocks: Blocks,
}

fn own_lists(node: &Arc<Node>, copy: usize) -> Arc<Node> {
    let children: Blocks = node.children().iter().map(|child| own_lists(child, copy)).collect();
    let is_same = children.iter().zip(node.children()).all(|(new, old)| Arc::ptr_eq(new, old));
    let series = node.attrs.as_ref().filter(|_| node.kind == Kind::OrderedList).and_then(|attrs| attrs.json(SERIES));
    let series = series.map(|series| series.as_str().map_or_else(|| if series == json!(0) || !series.is_number() { String::new() } else { series.to_string() }, str::to_owned)).filter(|series| !series.is_empty());
    if is_same && series.is_none() {
        return node.clone();
    }
    let mut own = node.like(children);
    if let Some(series) = series {
        Arc::make_mut(&mut own).set(SERIES, &json!(format!("{copy}-{series}")));
    }
    own
}

fn is_next(run: &Run) -> bool {
    matches!(&run.piece, Piece::Atom(atom) if atom.kind == AtomKind::MergeBlock && matches!(atom.word("kind").as_str(), NEXT | ""))
}

fn without_next(inline: &Inline) -> Inline {
    let mut kept = Inline::default();
    for (range, run) in inline.ranges().filter(|(_, run)| !is_next(run)) {
        kept.append(Inline { text: inline.text[range].to_owned(), runs: vec![run.clone()] });
    }
    kept
}

fn first_text(block: &Arc<Node>, change: impl FnOnce(&Inline) -> Inline) -> Arc<Node> {
    let mut block = block.clone();
    if let Some(inline) = Arc::make_mut(&mut block).inline_mut() {
        *inline = change(inline);
    }
    block
}

fn relabelled(table: &Node) -> Arc<Node> {
    let first = table.children().first().and_then(|row| row.children().first()).map(|cell| cell.children().to_vec()).filter(|blocks| !blocks.is_empty()).unwrap_or_else(|| vec![Node::paragraph()]);
    let mut base = first;
    base[0] = first_text(&base[0], without_next);
    let mut others = base.clone();
    others[0] = first_text(&others[0], |inline| {
        let mut own = Inline::atom(Arc::new(Atom::of(AtomKind::MergeBlock, &json!({ "kind": NEXT, "options": "{}" }))), Marks::default());
        own.append(inline.clone());
        own
    });
    let mut is_first = true;
    let mut cell = |cell: &Arc<Node>| cell.like(if std::mem::take(&mut is_first) { base.clone() } else { others.clone() });
    let rows = table.children().iter().map(|row| row.like(row.children().iter().map(&mut cell).collect())).collect();
    table.like(rows)
}

impl Document {
    pub fn merge_copies(&self, list: &Recipients, answers: &Answers) -> Vec<MergedCopy> {
        let active = list.active();
        let mut copies: Vec<MergedCopy> = Vec::new();
        let mut position = 0;
        while position < active.len() {
            let mut merging = Merging { list, active: &active, answers, sequence: copies.len(), position, skipped: false };
            let blocks = merging.blocks(&self.blocks);
            let next = merging.position + 1;
            if !merging.skipped {
                copies.push(MergedCopy { first: active[position], blocks });
            }
            position = next;
        }
        copies
    }

    pub fn merge_preview(&self, list: &Recipients, position: usize) -> Vec<String> {
        let active = list.active();
        let answers = Answers::new();
        let mut merging = Merging { list, active: &active, answers: &answers, sequence: position, position: position.min(active.len().saturating_sub(1)), skipped: false };
        merge_atoms(&self.blocks).iter().map(|atom| merging.words(atom)).collect()
    }

    pub fn has_merge_content(&self) -> bool {
        merge_atoms(&self.blocks).iter().any(|atom| atom.kind == AtomKind::MergeField || !matches!(atom.word("kind").as_str(), NEXT | ""))
    }

    pub fn merge_questions(&self) -> Vec<(String, String)> {
        let mut asked: Vec<(String, String)> = Vec::new();
        for atom in merge_atoms(&self.blocks).iter().filter(|atom| atom.word("kind") == "fillin" && is_merge(atom)) {
            let options = options_of(atom);
            let (prompt, value) = (word(&options, "prompt", ""), word(&options, "value", ""));
            match asked.iter_mut().find(|entry| entry.0 == prompt) {
                Some(known) => known.1 = value,
                None if prompt.is_empty() => {}
                None => asked.push((prompt, value)),
            }
        }
        asked
    }

    fn with_blocks(&self, file: Fields, blocks: Blocks) -> Self {
        let root = Fields::from([("type", json!("doc")), ("content", Json::Null)]);
        Self::from_parts(file, root, self.page().without(&PLAN_KEYS), if blocks.is_empty() { vec![Node::paragraph()] } else { blocks })
    }

    pub fn merged_file(&self, copies: Vec<MergedCopy>, breaks: bool) -> Result<Vec<u8>, DocError> {
        let last = copies.len().saturating_sub(1);
        let mut blocks = Blocks::new();
        for (index, copy) in copies.into_iter().enumerate() {
            blocks.extend(copy.blocks.iter().map(|node| own_lists(node, index + 1)));
            if breaks && index < last {
                blocks.push(Node::leaf(Kind::PageBreak));
            }
        }
        self.with_blocks(Fields::from([("kind", json!("doc")), ("json", Json::Null), ("page", Json::Null)]), blocks).bytes()
    }

    pub fn copy_document(&self, copy: &MergedCopy) -> Self {
        self.with_blocks(self.file_fields().clone(), copy.blocks.clone())
    }

    pub fn become_merge_form(&mut self, form: Self) {
        self.transact(StepKind::Other, |document| {
            let styles = document.page().json(STYLES).unwrap_or_default();
            let count = document.blocks.len();
            document.change_page(|page| {
                *page = Fields::clone(form.page());
                page.set(STYLES, &styles);
            });
            document.rework(0..count, |blocks| *blocks = form.blocks);
            document.place(tree::edge_of(&document.blocks, true).unwrap_or_default(), 0);
        });
    }

    pub fn update_labels(&mut self) -> bool {
        fn first_table(blocks: &[Arc<Node>], path: &mut Vec<usize>) -> bool {
            for (index, node) in blocks.iter().enumerate() {
                path.push(index);
                if node.kind == Kind::Table || first_table(node.children(), path) {
                    return true;
                }
                path.pop();
            }
            false
        }
        let mut path = Vec::new();
        if !first_table(&self.blocks, &mut path) {
            return false;
        }
        self.transact(StepKind::Other, |document| {
            document.rework_at(&path, |blocks, path| {
                if let Some(table) = tree::node_mut(blocks, path) {
                    *table = Node::clone(&relabelled(table));
                }
            });
            document.select(document.selection.clone());
        });
        true
    }
}
