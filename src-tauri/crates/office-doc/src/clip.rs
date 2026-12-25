use crate::cut::{shared, trim_after, trim_before};
use crate::document::{Document, StepKind};
use crate::format::suited;
use crate::inline::{Inline, OBJECT};
use crate::node::{Blocks, Body, Kind, Node};
use crate::read::Reader;
use crate::track::{close_as, closing, mark_new, opened};
use crate::write::Writer;
use crate::tree::{self, children_at, children_mut, node_at, Position};
use serde_json::Value as Json;
use std::ops::Range;
use std::sync::Arc;

#[derive(Clone, Debug)]
enum Content {
    Inline(Inline),
    Blocks(Blocks),
}

#[derive(Clone, Debug)]
pub struct Clip {
    content: Content,
    text: String,
}

pub(crate) fn text_of(blocks: &[Arc<Node>], between: &str) -> String {
    let line = |node: &Arc<Node>| node.inline().map_or_else(|| text_of(node.children(), between), |inline| words_of(&inline.text));
    blocks.iter().map(line).collect::<Vec<_>>().join(between)
}

impl Clip {
    pub fn from_html(html: &str) -> Option<(Self, usize)> {
        let (blocks, skipped) = crate::html::read(html);
        let text = text_of(&blocks, "\n");
        let content = match &blocks[..] {
            [] => return None,
            [only] if only.kind == Kind::Paragraph && only.attrs.is_none() => Content::Inline(only.inline()?.clone()),
            _ => Content::Blocks(blocks),
        };
        Some((Self { content, text }, skipped))
    }

    pub fn from_json(content: &Json) -> Option<Self> {
        let mut reader = Reader::default();
        let blocks = reader.blocks(None, Some(&content.to_string()), 0).ok()?;
        let text = text_of(&blocks, "\n");
        (reader.found.is_empty() && !blocks.is_empty()).then_some(Self { content: Content::Blocks(blocks), text })
    }

    pub(crate) fn of_blocks(blocks: Blocks) -> Self {
        let text = text_of(&blocks, "\n");
        Self { content: Content::Blocks(blocks), text }
    }

    pub fn html(&self) -> String {
        match &self.content {
            Content::Inline(inline) => crate::html::write_inline(inline),
            Content::Blocks(blocks) => crate::html::write(blocks),
        }
    }

    pub fn json(&self) -> Option<Json> {
        let mut writer = Writer(Vec::new());
        match &self.content {
            Content::Inline(inline) => writer.blocks(&[Node::text(Kind::Paragraph, inline.clone())]),
            Content::Blocks(blocks) => writer.blocks(blocks),
        }
        .ok()?;
        serde_json::from_slice(&writer.0).ok()
    }

    pub fn text(&self) -> &str {
        &self.text
    }
}

fn fresh(node: &Arc<Node>) -> Arc<Node> {
    let mut copy = Node::clone(node);
    for key in ["series", "locked"] {
        if copy.word(key).is_some() {
            copy.set(key, &Json::Null);
        }
    }
    if let Body::Blocks(children) = &mut copy.body {
        *children = children.iter().map(fresh).collect();
    }
    Arc::new(copy)
}

fn words_of(text: &str) -> String {
    text.chars().filter(|letter| *letter != OBJECT).collect()
}

impl Document {
    pub fn selected_text(&self) -> String {
        if let Some(text) = self.picked_text() {
            return text;
        }
        let line = |(_, node, range): &(tree::Path, Arc<Node>, Range<usize>)| node.inline().map_or_else(String::new, |inline| words_of(&inline.text[range.clone()]));
        self.covered_leaves().iter().map(line).collect::<Vec<_>>().join("\n")
    }

    pub fn copy(&self) -> Option<Clip> {
        if self.selection.is_empty() {
            return None;
        }
        let (start, end) = self.selection.ordered();
        let text = self.selected_text();
        if start.path == end.path {
            let inline = node_at(&self.blocks, &start.path)?.inline()?.slice(start.offset..end.offset);
            return Some(Clip { content: Content::Inline(inline), text });
        }
        Some(Clip { content: Content::Blocks(self.selected_blocks(start, end)), text })
    }

    fn selected_blocks(&self, start: &Position, end: &Position) -> Blocks {
        let depth = shared(&start.path, &end.path);
        let holder = &start.path[..depth];
        if let Some(table) = self.picked_table() {
            return vec![table];
        }
        let mut blocks: Blocks = children_at(&self.blocks, holder)[start.path[depth]..=end.path[depth]].to_vec();
        if let Some(last) = blocks.last_mut() {
            trim_after(last, &end.path[depth + 1..], end.offset);
        }
        if let Some(first) = blocks.first_mut() {
            trim_before(first, &start.path[depth + 1..], start.offset);
        }
        match node_at(&self.blocks, holder).filter(|node| node.kind.is_list()) {
            Some(list) => vec![list.like(blocks)],
            None => blocks,
        }
    }

    pub fn cut(&mut self) -> Option<Clip> {
        let clip = self.copy()?;
        self.transact(StepKind::Other, |document| document.delete_selection());
        Some(clip)
    }

    pub fn paste(&mut self, clip: &Clip) {
        self.transact(StepKind::Other, |document| {
            if let Content::Blocks(blocks) = &clip.content {
                if let [table] = &blocks[..] {
                    if table.kind == Kind::Table && document.fill_cells(table) {
                        return;
                    }
                }
            }
            document.delete_selection();
            match &clip.content {
                Content::Blocks(blocks) if matches!(&blocks[..], [only] if only.kind.is_box()) => document.insert_block(fresh(&blocks[0])),
                Content::Inline(inline) => document.insert_inline(inline.clone()),
                Content::Blocks(_) if document.in_code() => document.insert_inline(Inline::plain(&clip.text, Default::default())),
                Content::Blocks(blocks) => document.paste_blocks(blocks.iter().map(fresh).collect()),
            }
        });
    }

    pub(crate) fn in_code(&self) -> bool {
        self.leaf().is_some_and(|(_, node)| node.kind == Kind::CodeBlock)
    }

    pub fn paste_text(&mut self, text: &str) {
        let text = text.replace("\r\n", "\n").replace('\r', "\n").replace('\t', "    ");
        let marks = self.typing_marks();
        self.transact(StepKind::Other, |document| {
            document.delete_selection();
            if document.in_code() || !text.contains('\n') {
                let plain: String = text.chars().filter(|letter| (*letter == '\n' || !letter.is_control()) && *letter != OBJECT).collect();
                return document.insert_inline(Inline::plain(&plain, marks));
            }
            let line = |line: &str| Node::text(Kind::Paragraph, Inline::plain(&line.chars().filter(|letter| !letter.is_control() && *letter != OBJECT).collect::<String>(), marks.clone()));
            document.paste_blocks(text.trim_end_matches('\n').split('\n').map(line).collect());
        });
    }

    fn paste_blocks(&mut self, mut blocks: Blocks) {
        let head = self.selection.head.clone();
        let Some(target) = node_at(&self.blocks, &head.path).cloned() else { return };
        let Some((at, holder)) = head.path.split_last().filter(|_| !blocks.is_empty()) else { return };
        let mut around = Vec::new();
        if let Some(inline) = target.inline() {
            let tail = inline.clone().split_off(head.offset);
            let mut first = Arc::unwrap_or_clone(target.clone());
            if let Some(inline) = first.inline_mut() {
                inline.split_off(head.offset);
            }
            opened(&mut first, self.tracking.as_deref());
            around = vec![first, Node { body: Body::Text(tail), ..Node::clone(&target) }];
        }
        if let Some(name) = &self.tracking {
            blocks = blocks.iter().map(|block| mark_new(block, name)).collect();
        }
        let mut end = None;
        if let [first, last] = &mut around[..] {
            end = stitch(&mut blocks, first, last);
        }
        let count = blocks.len();
        let skipped = usize::from(around.is_empty());
        let last = at + skipped + count.saturating_sub(1);
        self.rework_at(&head.path, |local, path| {
            let Some((at, holder)) = path.split_last() else { return };
            if let Some(siblings) = children_mut(local, holder) {
                siblings.splice(at + skipped..at + 1, blocks);
            }
        });
        let bottom = self.end_of(&tree::joined(holder, &[last]));
        self.place(bottom.path, end.unwrap_or(bottom.offset));
    }
}

fn stitch(blocks: &mut Blocks, first: &mut Node, last: &mut Node) -> Option<usize> {
    let head_is_empty = first.inline().is_none_or(Inline::is_empty);
    if !head_is_empty {
        let kind = first.kind;
        let opening = blocks.first().and_then(|node| node.inline().cloned());
        if let (Some(opening), Some(target)) = (opening, first.inline_mut()) {
            target.append(suited(opening, kind));
            blocks.remove(0);
        }
        blocks.insert(0, Arc::new(first.clone()));
    }
    let tail = last.inline_mut().map(std::mem::take).unwrap_or_default();
    if let Some(node) = blocks.last_mut().filter(|node| node.kind.is_text()) {
        let node = Arc::make_mut(node);
        let tail = suited(tail, node.kind);
        let end = node.inline().map_or(0, Inline::len);
        if let Some(text) = node.inline_mut() {
            text.append(tail);
        }
        close_as(node, &closing(last));
        return Some(end);
    }
    if tail.is_empty() {
        return None;
    }
    last.body = Body::Text(tail);
    blocks.push(Arc::new(last.clone()));
    Some(0)
}
