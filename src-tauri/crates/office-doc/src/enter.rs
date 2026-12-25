use crate::breaks::BreakKind;
use crate::document::{Document, StepKind};
use crate::fields::Fields;
use crate::inline::Inline;
use crate::lists::{unquote, Group};
use crate::node::{Kind, Node};
use crate::track::{mark_new, opened};
use crate::tree::{self, children_mut, joined, node_at, Position};
use std::sync::Arc;

const CODE_EXIT: &str = "\n\n";
const NOT_KEPT: [&str; 4] = ["level", "pageBreakBefore", "numberLabel", "numberSlot"];

fn second_half(node: &Node, tail: Inline) -> Arc<Node> {
    let leaves_heading = node.kind == Kind::Heading && tail.is_empty();
    let kind = if leaves_heading { Kind::Paragraph } else { node.kind };
    let half = Node::text(kind, tail);
    let dropped = if leaves_heading { &NOT_KEPT[..] } else { &NOT_KEPT[1..] };
    match node.attrs.as_ref().map(|attrs| attrs.without(dropped)).filter(|attrs| !attrs.is_empty()) {
        Some(attrs) => half.with(attrs),
        None => half,
    }
}

pub(crate) fn halves(node: &Arc<Node>, offset: usize, author: Option<&str>) -> (Arc<Node>, Arc<Node>) {
    let mut first = Node::clone(node);
    let Some(inline) = first.inline_mut() else { return (node.clone(), Node::paragraph()) };
    let tail = inline.split_off(offset);
    opened(&mut first, author);
    (Arc::new(first), second_half(node, tail))
}

impl Document {
    pub fn enter(&mut self) {
        let marks = self.typing_marks();
        self.transact(StepKind::Other, |document| {
            document.delete_selection();
            document.split();
            document.pending = (!marks.is_empty()).then_some(marks);
        });
    }

    fn split(&mut self) {
        let head = self.selection.head.clone();
        let Some(node) = node_at(&self.blocks, &head.path).cloned() else { return };
        let Some(inline) = node.inline() else { return self.insert_after(&head, vec![Node::paragraph()]) };
        if node.kind == Kind::CodeBlock {
            return self.enter_code(&head, inline);
        }
        if inline.is_empty() && self.leave(&head) {
            return;
        }
        let (first, tail) = halves(&node, head.offset, self.tracking.as_deref());
        self.edit_leaf(&head.path, |node| *node = Node::clone(&first));
        let in_item = head.path.split_last().and_then(|(_, holder)| node_at(&self.blocks, holder)).is_some_and(|holder| holder.kind.is_item());
        if !in_item {
            return self.insert_after(&head, vec![tail]);
        }
        if let Some(path) = self.split_item(&head.path, tail) {
            self.place(path, 0);
        }
    }

    fn enter_code(&mut self, head: &Position, inline: &Inline) {
        if head.offset < inline.len() || !inline.text.ends_with(CODE_EXIT) {
            return self.line_break();
        }
        let end = inline.len() - CODE_EXIT.len();
        self.edit_leaf(&head.path, |node| {
            if let Some(inline) = node.inline_mut() {
                inline.split_off(end);
            }
        });
        self.insert_after(head, vec![Node::paragraph()]);
    }

    fn leave(&mut self, head: &Position) -> bool {
        let Some((at, holder_path)) = head.path.split_last() else { return false };
        let Some(holder) = node_at(&self.blocks, holder_path) else { return false };
        let only = holder.children().len() == 1;
        if holder.kind.is_item() && only {
            return self.lift();
        }
        if !matches!(holder.kind, Kind::Quote | Kind::Columns) {
            return false;
        }
        self.on_group(&Group { holder: holder_path.to_vec(), range: *at..at + 1 }, unquote);
        true
    }

    fn insert_after(&mut self, head: &Position, nodes: Vec<Arc<Node>>) {
        let Some((at, holder)) = head.path.split_last() else { return };
        self.rework_at(&head.path, |blocks, path| {
            let Some((at, holder)) = path.split_last() else { return };
            if let Some(siblings) = children_mut(blocks, holder) {
                siblings.splice(at + 1..at + 1, nodes);
            }
        });
        self.place(joined(holder, &[at + 1]), 0);
    }

    pub(crate) fn insert_block(&mut self, block: Arc<Node>) {
        self.delete_selection();
        let head = self.selection.head.clone();
        let Some(node) = node_at(&self.blocks, &head.path).cloned() else { return };
        let Some((at, holder)) = head.path.split_last() else { return };
        let author = self.tracking.as_deref();
        let block = author.map_or_else(|| block.clone(), |name| mark_new(&block, name));
        let (first, last) = halves(&node, head.offset, author);
        let mut parts = vec![first, block, last];
        let mut target = 1;
        let in_item = node_at(&self.blocks, holder).is_some_and(|holder| holder.kind.is_item());
        if !in_item && parts[0].inline().is_some_and(Inline::is_empty) {
            parts.remove(0);
            target = 0;
        }
        self.rework_at(&head.path, |blocks, path| {
            let Some((at, holder)) = path.split_last() else { return };
            if let Some(siblings) = children_mut(blocks, holder) {
                siblings.splice(*at..at + 1, parts);
            }
        });
        let inside = tree::node_at(&self.blocks, &joined(holder, &[at + target])).filter(|node| node.kind == Kind::Table || node.kind.is_box()).and_then(|node| tree::edge_leaf(node, true));
        self.place(match inside {
            Some(tail) => joined(&joined(holder, &[at + target]), &tail),
            None => joined(holder, &[at + target + 1]),
        }, 0);
    }

    pub fn insert_rule(&mut self) {
        self.transact(StepKind::Other, |document| document.insert_block(Node::leaf(Kind::Rule)));
    }

    pub fn insert_page_break(&mut self) {
        self.insert_break(BreakKind::Page);
    }

    pub fn insert_break(&mut self, kind: BreakKind) {
        let in_cell = tree::enclosing(&self.blocks, &self.selection.head.path, Kind::is_cell).is_some();
        if !in_cell {
            self.transact(StepKind::Other, |document| {
                let node = Node::leaf(Kind::PageBreak);
                document.insert_block(if kind == BreakKind::Page { node } else { node.with(Fields::from([("kind", kind.name().into())])) });
            });
        }
    }
}
