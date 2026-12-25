use crate::error::DocError;
use crate::fields::Fields;
use crate::headings::Series;
use crate::html;
use crate::marks::Marks;
use crate::node::{Blocks, Kind, Node};
use crate::read::Reader;
use crate::repair::repair;
use crate::support::{self, Missing};
use crate::tree::{self, Path, Position};
use crate::write::Writer;
use serde_json::value::RawValue;
use serde_json::Value as Json;
use std::ops::Range;
use std::sync::Arc;
use std::time::{Duration, Instant};

const UNDO_STEPS: usize = 100;
const ONE_STEP_WITHIN: Duration = Duration::from_millis(500);
const RETYPED_BY_KEYBOARD: usize = 8;
const NEVER_SAVED: u64 = u64::MAX;
pub(crate) const COMMENTS: &str = "comments";

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Selection {
    pub anchor: Position,
    pub head: Position,
}

impl Selection {
    pub fn caret(position: Position) -> Self {
        Self { anchor: position.clone(), head: position }
    }

    pub fn is_empty(&self) -> bool {
        self.anchor == self.head
    }

    pub fn ordered(&self) -> (&Position, &Position) {
        if self.anchor <= self.head { (&self.anchor, &self.head) } else { (&self.head, &self.anchor) }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum StepKind {
    Typing,
    Deleting,
    Other,
}

pub(crate) enum Change {
    Blocks { at: usize, len: usize, with: Blocks },
    Page(Arc<Fields>),
    Comments(Option<String>),
}

struct Step {
    changes: Vec<Change>,
    kind: StepKind,
    retyped: usize,
    before: Selection,
    after: Selection,
    at: Instant,
}

pub enum Opened {
    Ready(Box<Document>),
    NeedsFullEditor(Vec<Missing>),
}

pub struct Document {
    file: Fields,
    root: Fields,
    page: Arc<Fields>,
    pub(crate) blocks: Blocks,
    pub(crate) selection: Selection,
    pub(crate) pending: Option<Marks>,
    open: Option<Vec<Change>>,
    undo: Vec<Step>,
    redo: Vec<Step>,
    revision: u64,
    saved: u64,
    pub(crate) heading_series: Vec<Series>,
    pub(crate) tracking: Option<String>,
    pub(crate) unguarded: bool,
    pub(crate) capital: Option<Position>,
}

const BLANK: &str = r#"{"kind":"doc","json":{"type":"doc","content":[{"type":"paragraph"}]},"page":{"size":"A4","orientation":"portrait","margins":{"top":96,"right":96,"bottom":96,"left":96},"header":"","footer":"","pageNumbers":true}}"#;

fn root_of(tree: &str) -> Result<Option<Fields>, DocError> {
    if !tree.starts_with('"') {
        return Ok(Some(Fields::parse(tree)?));
    }
    let read = html::document_of(&serde_json::from_str::<String>(tree)?);
    Ok(read.map(|read| Fields::parse(&read.to_string())).transpose()?)
}

impl Document {
    pub fn new() -> Result<Self, DocError> {
        match Self::open(BLANK.as_bytes())? {
            Opened::Ready(document) => Ok(*document),
            Opened::NeedsFullEditor(_) => Err(DocError::NotADocument),
        }
    }

    pub fn open(bytes: &[u8]) -> Result<Opened, DocError> {
        let file: Fields = serde_json::from_slice(bytes)?;
        if file.text("kind").as_deref() != Some("doc") {
            return Err(DocError::NotADocument);
        }
        let tree = file.raw("json").ok_or(DocError::NotADocument)?;
        let Some(root) = root_of(tree)? else {
            return Ok(Opened::NeedsFullEditor(vec![Missing::Html]));
        };
        if root.text("type").as_deref() != Some("doc") {
            return Err(DocError::NotADocument);
        }
        let page = Fields::parse(file.raw("page").unwrap_or("{}"))?;
        let mut reader = Reader::default();
        support::check_page(&page, &mut reader.found);
        if file.raw(COMMENTS).is_some_and(|raw| serde_json::from_str::<Option<Vec<Fields>>>(raw).is_err()) {
            reader.found.insert(Missing::Comments);
        }
        let mut blocks = reader.blocks(None, root.raw("content"), 0)?;
        if !reader.found.is_empty() {
            return Ok(Opened::NeedsFullEditor(reader.found.into_iter().collect()));
        }
        if blocks.is_empty() {
            blocks.push(Node::paragraph());
        }
        Ok(Opened::Ready(Box::new(Self::from_parts(slim(file, &["json", "page"]), slim(root, &["content"]), page, blocks))))
    }

    pub(crate) fn from_parts(file: Fields, root: Fields, page: Fields, blocks: Blocks) -> Self {
        let mut document = Self { file, root, page: Arc::new(page), blocks, selection: Selection::default(), pending: None, open: None, undo: Vec::new(), redo: Vec::new(), revision: 0, saved: 0, heading_series: Vec::new(), tracking: None, unguarded: false, capital: None };
        document.select(Selection::default());
        document
    }

    pub(crate) fn copy_of(&self, blocks: Blocks) -> Self {
        Self::from_parts(self.file.without(&[COMMENTS]), self.root.clone(), Fields::clone(&self.page), blocks)
    }

    pub fn bytes(&self) -> Result<Vec<u8>, DocError> {
        let mut writer = Writer(Vec::new());
        writer.fields(&self.file, |writer, key| match key {
            "json" => {
                writer.fields(&self.root, |writer, key| {
                    if key != "content" {
                        return Ok(false);
                    }
                    writer.blocks(&self.blocks).map(|()| true)
                })?;
                Ok(true)
            }
            "page" => writer.fields(&self.page, |_, _| Ok(false)).map(|()| true),
            _ => Ok(false),
        })?;
        Ok(writer.0)
    }

    pub fn blocks(&self) -> &[Arc<Node>] {
        &self.blocks
    }

    pub fn page(&self) -> &Arc<Fields> {
        &self.page
    }

    pub fn revision(&self) -> u64 {
        self.revision
    }

    pub fn is_changed(&self) -> bool {
        self.revision != self.saved
    }

    pub fn mark_saved(&mut self, revision: u64) {
        self.saved = revision;
    }

    pub fn mark_unsaved(&mut self) {
        self.saved = NEVER_SAVED;
    }

    pub fn can_undo(&self) -> bool {
        !self.undo.is_empty()
    }

    pub fn can_redo(&self) -> bool {
        !self.redo.is_empty()
    }

    pub fn undo(&mut self) -> bool {
        let Some(step) = self.undo.pop() else { return false };
        let selection = step.before.clone();
        let back = self.revert(step, selection);
        self.redo.push(back);
        true
    }

    pub fn redo(&mut self) -> bool {
        let Some(step) = self.redo.pop() else { return false };
        let selection = step.after.clone();
        let back = self.revert(step, selection);
        self.undo.push(back);
        true
    }

    fn revert(&mut self, step: Step, selection: Selection) -> Step {
        let changes = step.changes.into_iter().rev().map(|change| self.swap(change)).collect();
        self.revision += 1;
        self.select(selection);
        Step { changes, ..step }
    }

    fn swap(&mut self, change: Change) -> Change {
        match change {
            Change::Blocks { at, len, with } => {
                let count = with.len();
                Change::Blocks { at, len: count, with: self.blocks.splice(at..at + len, with).collect() }
            }
            Change::Page(page) => Change::Page(std::mem::replace(&mut self.page, page)),
            Change::Comments(raw) => Change::Comments(self.swap_comments(raw)),
        }
    }

    fn swap_comments(&mut self, raw: Option<String>) -> Option<String> {
        let old = self.file.raw(COMMENTS).map(str::to_owned);
        match raw.and_then(|raw| RawValue::from_string(raw).ok()) {
            Some(raw) => self.file.put(COMMENTS, raw),
            None => self.file = self.file.without(&[COMMENTS]),
        }
        old
    }

    pub(crate) fn file_fields(&self) -> &Fields {
        &self.file
    }

    pub(crate) fn file_part(&self, key: &str) -> Option<&str> {
        self.file.raw(key)
    }

    pub(crate) fn forget(&mut self) {
        self.undo.clear();
        self.redo.clear();
    }

    pub(crate) fn record(&mut self, change: Change) {
        let back = self.swap(change);
        if let Some(open) = &mut self.open {
            open.push(back);
        }
    }

    pub fn as_one<R>(&mut self, work: impl FnOnce(&mut Self) -> R) -> R {
        self.transact(StepKind::Other, work)
    }

    pub(crate) fn transact<R>(&mut self, kind: StepKind, work: impl FnOnce(&mut Self) -> R) -> R {
        if self.open.is_some() {
            return work(self);
        }
        let before = self.selection.clone();
        let blocks = self.blocks.clone();
        self.open = Some(Vec::new());
        let result = work(self);
        if holds_numbers(&blocks, &self.blocks) {
            self.renumber(&blocks);
        }
        let changes = self.open.take().unwrap_or_default();
        if self.refuses(&blocks, &changes) {
            changes.into_iter().rev().for_each(|change| drop(self.swap(change)));
            self.select(before);
        } else if !changes.is_empty() {
            self.close(kind, before, changes);
        }
        result
    }

    fn close(&mut self, kind: StepKind, before: Selection, changes: Vec<Change>) {
        self.redo.clear();
        self.revision += 1;
        let after = self.selection.clone();
        if let Some(last) = self.undo.last_mut().filter(|last| continues(last, kind, &before, &changes)) {
            last.after = after;
            last.at = Instant::now();
            last.retyped = if last.kind == kind { 0 } else { last.retyped + 1 };
            return;
        }
        self.undo.push(Step { changes, kind, retyped: 0, before, after, at: Instant::now() });
        if self.undo.len() > UNDO_STEPS {
            self.undo.remove(0);
        }
    }

    pub fn fuse_since(&mut self, revision: u64) {
        let steps = usize::try_from(self.revision.saturating_sub(revision)).unwrap_or_default().min(self.undo.len());
        let mut fused = self.undo.split_off(self.undo.len() - steps).into_iter();
        let Some(first) = fused.next() else { return };
        let whole = fused.fold(first, |mut whole, step| {
            whole.changes.extend(step.changes);
            Step { after: step.after, kind: StepKind::Other, ..whole }
        });
        self.undo.push(whole);
    }

    pub(crate) fn rework<R>(&mut self, range: Range<usize>, work: impl FnOnce(&mut Blocks) -> R) -> R {
        let old = &self.blocks[range.clone()];
        let mut blocks = old.to_vec();
        let result = work(&mut blocks);
        blocks.iter_mut().filter(|node| !old.iter().any(|old| Arc::ptr_eq(old, node))).for_each(repair);
        if blocks.len() == old.len() && blocks.iter().zip(old).all(|(new, old)| Arc::ptr_eq(new, old)) {
            return result;
        }
        if blocks.is_empty() && range.len() == self.blocks.len() {
            blocks.push(Node::paragraph());
        }
        self.record(Change::Blocks { at: range.start, len: range.len(), with: blocks });
        result
    }

    pub(crate) fn rework_at<R>(&mut self, path: &[usize], work: impl FnOnce(&mut Blocks, &[usize]) -> R) -> Option<R> {
        let first = *path.first()?;
        let local = tree::rebased(path, first);
        Some(self.rework(first..first + 1, |blocks| work(blocks, &local)))
    }

    pub fn set_page(&mut self, key: &str, value: &Json) {
        self.change_page(|page| page.set(key, value));
    }

    pub(crate) fn change_page(&mut self, work: impl FnOnce(&mut Fields)) {
        self.transact(StepKind::Other, |document| {
            let mut page = Fields::clone(&document.page);
            work(&mut page);
            if page != *document.page {
                if document.file.raw("page").is_none() {
                    document.file.put("page", RawValue::NULL.to_owned());
                }
                document.record(Change::Page(Arc::new(page)));
            }
        });
    }

    pub fn selection(&self) -> &Selection {
        &self.selection
    }

    pub fn select(&mut self, selection: Selection) {
        let valid = Selection { anchor: self.valid(selection.anchor), head: self.valid(selection.head) };
        if valid != self.selection {
            self.pending = None;
        }
        self.selection = valid;
    }

    pub(crate) fn place(&mut self, path: Path, offset: usize) {
        self.select(Selection::caret(Position::new(path, offset)));
    }

    pub fn select_all(&mut self) {
        let start = Position::default();
        let end = Position::new(vec![usize::MAX], usize::MAX);
        self.select(Selection { anchor: start, head: end });
    }

    fn valid(&self, mut position: Position) -> Position {
        let whole = tree::node_at(&self.blocks, &position.path).is_some_and(|node| node.children().is_empty() && !matches!(node.body, crate::node::Body::Blocks(_)));
        if !whole {
            position = self.nearest(position);
        }
        let inline = tree::node_at(&self.blocks, &position.path).and_then(|node| node.inline());
        let text = inline.map_or("", |inline| inline.text.as_str());
        let mut offset = position.offset.min(text.len());
        while !text.is_char_boundary(offset) {
            offset -= 1;
        }
        position.offset = offset;
        position
    }

    fn nearest(&self, position: Position) -> Position {
        let mut path = Path::new();
        for index in position.path {
            let children = tree::children_at(&self.blocks, &path);
            if children.is_empty() {
                break;
            }
            if index >= children.len() {
                path.push(children.len() - 1);
                return self.end_of(&path);
            }
            path.push(index);
        }
        let tail = tree::node_at(&self.blocks, &path).and_then(|node| tree::edge_leaf(node, true));
        let first = || tree::edge_of(&self.blocks, true).unwrap_or_default();
        Position::new(tail.map_or_else(first, |tail| tree::joined(&path, &tail)), 0)
    }

    pub(crate) fn end_of(&self, path: &[usize]) -> Position {
        let inside = tree::node_at(&self.blocks, path).and_then(|node| tree::edge_leaf(node, false)).map(|tail| tree::joined(path, &tail));
        let path = inside.or_else(|| tree::step_leaf(&self.blocks, path, false)).or_else(|| tree::edge_of(&self.blocks, true)).unwrap_or_default();
        let offset = tree::node_at(&self.blocks, &path).and_then(|leaf| leaf.inline()).map_or(0, |inline| inline.len());
        Position::new(path, offset)
    }
}

fn is_numbered(node: &Node) -> bool {
    matches!(node.kind, Kind::Heading | Kind::OrderedList) || node.children().iter().any(|child| is_numbered(child))
}

fn holds_numbers(old: &[Arc<Node>], new: &[Arc<Node>]) -> bool {
    let same = |pair: &(&Arc<Node>, &Arc<Node>)| Arc::ptr_eq(pair.0, pair.1);
    let head = old.iter().zip(new).take_while(same).count();
    let most = old.len().min(new.len()) - head;
    let tail = old.iter().rev().zip(new.iter().rev()).take(most).take_while(same).count();
    old[head..old.len() - tail].iter().chain(&new[head..new.len() - tail]).any(|node| is_numbered(node))
}

fn slim(mut fields: Fields, held: &[&str]) -> Fields {
    for key in held {
        fields.set(key, &Json::Null);
    }
    if held.contains(&"content") && fields.raw("content").is_none() {
        fields.put("content", RawValue::NULL.to_owned());
    }
    fields
}

fn continues(last: &Step, kind: StepKind, before: &Selection, changes: &[Change]) -> bool {
    let [Change::Blocks { at, len: 1, with }] = changes else { return false };
    let Some(Change::Blocks { at: known, len: 1, .. }) = last.changes.last() else { return false };
    let retypes = last.kind == StepKind::Typing && kind == StepKind::Deleting && last.retyped < RETYPED_BY_KEYBOARD;
    kind != StepKind::Other && last.at.elapsed() < ONE_STEP_WITHIN && (kind == last.kind || retypes) && at == known && with.len() == 1 && before.is_empty() && last.after == *before
}
