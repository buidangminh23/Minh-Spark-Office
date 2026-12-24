use crate::document::{Document, Selection, StepKind};
use crate::fields::Fields;
use crate::node::{Blocks, Kind, Node};
use crate::tree::{self, children_mut, joined, node_at, Path, Position};
use serde_json::Value as Json;
use std::ops::Range;
use std::sync::Arc;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ListKind {
    Bullet,
    Numbered,
    Task,
}

impl ListKind {
    pub(crate) fn node(self) -> Kind {
        match self {
            Self::Bullet => Kind::BulletList,
            Self::Numbered => Kind::OrderedList,
            Self::Task => Kind::TaskList,
        }
    }

    pub(crate) fn of(kind: Kind) -> Option<Self> {
        [Self::Bullet, Self::Numbered, Self::Task].into_iter().find(|list| list.node() == kind)
    }
}

pub(crate) struct Group {
    pub holder: Path,
    pub range: Range<usize>,
}

fn as_item(kind: Kind, children: Blocks) -> Arc<Node> {
    let item = Node::group(kind, children);
    if kind == Kind::TaskItem { item.with(Fields::from([("checked", Json::Bool(false))])) } else { item }
}

fn retyped(item: &Arc<Node>, kind: Kind) -> Arc<Node> {
    if item.kind == kind { item.clone() } else { as_item(kind, item.children().to_vec()) }
}

fn kind_at(blocks: &Blocks, path: &[usize]) -> Option<Kind> {
    node_at(blocks, path).map(|node| node.kind)
}

fn lift_item(blocks: &mut Blocks, item: &[usize]) {
    let Some((at, list_path)) = item.split_last() else { return };
    let Some((list_at, host)) = list_path.split_last() else { return };
    let (Some(list), Some(lifted)) = (node_at(blocks, list_path).cloned(), node_at(blocks, item).cloned()) else { return };
    let before = (*at > 0).then(|| list.like(list.children()[..*at].to_vec()));
    let after = (at + 1 < list.children().len()).then(|| list.like(list.children()[at + 1..].to_vec()));
    let host_kind = kind_at(blocks, host).filter(|kind| kind.is_item());
    let Some(siblings) = children_mut(blocks, host) else { return };
    let Some(host_kind) = host_kind else {
        siblings.splice(*list_at..list_at + 1, before.into_iter().chain(lifted.children().iter().cloned()).chain(after));
        return;
    };
    siblings.splice(*list_at..list_at + 1, before);
    let mut moved = retyped(&lifted, host_kind);
    if let Some(children) = Arc::make_mut(&mut moved).children_mut() {
        children.extend(after);
    }
    if let Some((host_at, outer)) = host.split_last() {
        if let Some(items) = children_mut(blocks, outer) {
            items.insert(host_at + 1, moved);
        }
    }
}

fn sink_items(blocks: &mut Blocks, list_path: &[usize], items: Range<usize>) {
    let Some(list) = node_at(blocks, list_path).cloned() else { return };
    let Some(siblings) = children_mut(blocks, list_path) else { return };
    let moved: Blocks = siblings.drain(items.clone()).collect();
    let Some(children) = siblings.get_mut(items.start - 1).and_then(|item| Arc::make_mut(item).children_mut()) else { return };
    match children.last_mut().filter(|last| last.kind == list.kind) {
        Some(last) => Arc::make_mut(last).children_mut().into_iter().for_each(|nested| nested.extend(moved.iter().cloned())),
        None => children.push(Node::group(list.kind, moved)),
    }
}

fn listed(blocks: &[Arc<Node>], kind: Kind) -> Blocks {
    let mut whole = Blocks::new();
    let mut items = Blocks::new();
    for node in blocks {
        if node.kind.is_list() {
            items.extend(node.children().iter().map(|item| retyped(item, kind.item())));
        } else if node.kind.is_text() {
            items.push(as_item(kind.item(), vec![node.clone()]));
        } else {
            whole.extend((!items.is_empty()).then(|| Node::group(kind, std::mem::take(&mut items))));
            whole.push(node.clone());
        }
    }
    whole.extend((!items.is_empty()).then(|| Node::group(kind, items)));
    whole
}

fn wrap(blocks: &mut Blocks, group: &Group, kind: Kind) {
    let Some(siblings) = children_mut(blocks, &group.holder) else { return };
    let count = siblings.len();
    let lists = listed(&siblings[group.range.clone()], kind);
    siblings.splice(group.range.clone(), lists);
    let end = group.range.end + siblings.len() - count;
    join_lists(siblings, end, kind);
    join_lists(siblings, group.range.start, kind);
}

fn join_lists(siblings: &mut Blocks, at: usize, kind: Kind) {
    let Some(before) = at.checked_sub(1) else { return };
    let joins = |index: usize| siblings.get(index).is_some_and(|node| node.kind == kind);
    if joins(before) && joins(at) {
        let items = [siblings[before].children(), siblings[at].children()].concat();
        let joined = siblings[before].like(items);
        siblings.splice(before..at + 1, [joined]);
    }
}

impl Document {
    pub(crate) fn restructure(&mut self, range: Range<usize>, work: impl FnOnce(&mut Blocks)) {
        let hold = |position: &Position| (node_at(&self.blocks, &position.path).cloned(), position.offset);
        let ends = (hold(&self.selection.anchor), hold(&self.selection.head));
        let before = self.blocks.len();
        self.rework(range.clone(), work);
        let stop = range.end + self.blocks.len() - before;
        let find = |(leaf, offset): (Option<Arc<Node>>, usize)| {
            let mut path = tree::find_leaf(&self.blocks[range.start..stop], &leaf?)?;
            path[0] += range.start;
            Some(Position::new(path, offset))
        };
        if let (Some(anchor), Some(head)) = (find(ends.0), find(ends.1)) {
            self.selection = Selection { anchor, head };
        } else {
            self.select(self.selection.clone());
        }
    }

    pub(crate) fn covered(&self) -> Vec<Path> {
        self.covered_leaves().into_iter().filter(|(_, node, _)| node.kind.is_text()).map(|leaf| leaf.0).collect()
    }

    fn item_of(&self, path: &[usize]) -> Option<Path> {
        let holder = tree::enclosing(&self.blocks, path, |kind| kind.is_item() || kind.is_cell() || kind == Kind::Quote)?;
        kind_at(&self.blocks, &holder)?.is_item().then_some(holder)
    }

    fn covered_items(&self) -> Vec<Path> {
        let mut items: Vec<Path> = self.covered().iter().filter_map(|path| self.item_of(path)).collect();
        items.sort();
        items.dedup();
        items
    }

    pub(crate) fn groups(&self) -> Vec<Group> {
        let mut groups: Vec<Group> = Vec::new();
        for path in self.covered() {
            let holder = tree::enclosing(&self.blocks, &path, |kind| kind.is_cell() || kind == Kind::Quote).unwrap_or_default();
            let at = path[holder.len()];
            match groups.iter_mut().find(|group| group.holder == holder) {
                Some(group) => group.range.end = at + 1,
                None => groups.push(Group { holder, range: at..at + 1 }),
            }
        }
        groups.sort_by(|left, right| (right.holder.len(), &right.holder).cmp(&(left.holder.len(), &left.holder)));
        groups
    }

    pub(crate) fn on_group(&mut self, group: &Group, work: impl FnOnce(&mut Blocks, &Group)) {
        let Some(first) = group.holder.first().copied() else {
            let range = group.range.clone();
            let around = range.start.saturating_sub(1)..(range.end + 1).min(self.blocks.len());
            let local = Group { holder: Path::new(), range: range.start - around.start..range.end - around.start };
            return self.restructure(around, |blocks| work(blocks, &local));
        };
        let local = Group { holder: tree::rebased(&group.holder, first), range: group.range.clone() };
        self.restructure(first..first + 1, |blocks| work(blocks, &local));
    }

    pub(crate) fn lift(&mut self) -> bool {
        let items = self.covered_items();
        for item in items.iter().rev() {
            let first = item[0];
            self.restructure(first..first + 1, |blocks| lift_item(blocks, &tree::rebased(item, first)));
        }
        !items.is_empty()
    }

    pub(crate) fn lift_first(&mut self, path: &[usize]) -> bool {
        let Some((at, holder)) = path.split_last() else { return false };
        let kind = kind_at(&self.blocks, holder);
        if *at != 0 || !kind.is_some_and(|kind| kind.is_item() || kind == Kind::Quote) {
            return false;
        }
        if kind == Some(Kind::Quote) {
            self.on_group(&Group { holder: holder.to_vec(), range: 0..1 }, unquote);
            return true;
        }
        self.lift()
    }

    pub(crate) fn sink(&mut self) -> bool {
        let items = self.covered_items();
        let Some((first, last)) = items.first().zip(items.last()) else { return false };
        let depth = first.len().min(last.len()) - 1;
        let list = first[..depth].to_vec();
        if last[..depth] != list[..] || !kind_at(&self.blocks, &list).is_some_and(Kind::is_list) {
            return true;
        }
        let range = first[depth]..last[depth] + 1;
        if range.start > 0 {
            let top = list[0];
            self.restructure(top..top + 1, |blocks| sink_items(blocks, &tree::rebased(&list, top), range));
        }
        true
    }

    pub fn list_kind(&self) -> Option<ListKind> {
        let item = self.item_of(&self.selection.head.path)?;
        kind_at(&self.blocks, &item[..item.len() - 1]).and_then(ListKind::of)
    }

    pub fn toggle_list(&mut self, list: ListKind) {
        let kind = list.node();
        self.transact(StepKind::Other, |document| {
            let inside = |path: &Path| document.item_of(path).is_some_and(|item| kind_at(&document.blocks, &item[..item.len() - 1]) == Some(kind));
            if document.covered().iter().all(inside) {
                document.lift();
                return;
            }
            document.plain_items();
            for group in document.groups() {
                document.on_group(&group, |blocks, group| wrap(blocks, group, kind));
            }
        });
    }

    fn plain_items(&mut self) {
        for path in self.covered() {
            if kind_at(&self.blocks, &path) == Some(Kind::Heading) {
                self.edit_leaf(&path, crate::typing::become_paragraph);
            }
        }
    }

    pub fn toggle_quote(&mut self) {
        self.transact(StepKind::Other, |document| {
            let groups = document.groups();
            let quoted = |group: &Group| kind_at(&document.blocks, &group.holder) == Some(Kind::Quote);
            let (inside, outside): (Vec<Group>, Vec<Group>) = groups.into_iter().partition(quoted);
            if outside.is_empty() {
                inside.iter().for_each(|group| document.on_group(group, unquote));
            } else {
                outside.iter().for_each(|group| document.on_group(group, quote));
            }
        });
    }

    pub fn toggle_task(&mut self, item: &[usize]) {
        self.transact(StepKind::Other, |document| {
            document.rework_at(item, |blocks, path| {
                let Some(node) = tree::node_mut(blocks, path).filter(|node| node.kind == Kind::TaskItem) else { return };
                let checked = node.flag("checked");
                node.set("checked", &Json::Bool(!checked));
            });
        });
    }

    pub(crate) fn split_item(&mut self, path: &[usize], tail: Arc<Node>) -> Option<Path> {
        let (child, item_path) = path.split_last()?;
        let (at, list_path) = item_path.split_last()?;
        self.rework_at(path, |blocks, path| {
            let list = &path[..path.len() - 2];
            let item = tree::node_mut(blocks, &path[..path.len() - 1])?;
            let kind = item.kind;
            let below: Blocks = item.children_mut()?.drain(child + 1..).collect();
            let children = std::iter::once(tail).chain(below).collect();
            children_mut(blocks, list)?.insert(at + 1, as_item(kind, children));
            Some(())
        });
        Some(joined(list_path, &[at + 1, 0]))
    }
}

fn quote(blocks: &mut Blocks, group: &Group) {
    let Some(siblings) = children_mut(blocks, &group.holder) else { return };
    let inside: Blocks = siblings[group.range.clone()].to_vec();
    siblings.splice(group.range.clone(), [Node::group(Kind::Quote, inside)]);
}

pub(crate) fn unquote(blocks: &mut Blocks, group: &Group) {
    let Some(quote) = node_at(blocks, &group.holder).cloned() else { return };
    let Some((at, outer)) = group.holder.split_last() else { return };
    let children = quote.children();
    let part = |range: Range<usize>| (!range.is_empty()).then(|| quote.like(children[range].to_vec()));
    let before = part(0..group.range.start);
    let after = part(group.range.end..children.len());
    let Some(siblings) = children_mut(blocks, outer) else { return };
    siblings.splice(*at..at + 1, before.into_iter().chain(children[group.range.clone()].iter().cloned()).chain(after));
}
