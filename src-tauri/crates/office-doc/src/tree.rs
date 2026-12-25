use crate::inline::Inline;
use crate::node::{Blocks, Body, Kind, Node};
use std::sync::Arc;

pub type Path = Vec<usize>;

#[derive(Clone, Debug, Default, PartialEq, Eq, PartialOrd, Ord)]
pub struct Position {
    pub path: Path,
    pub offset: usize,
}

impl Position {
    pub fn new(path: Path, offset: usize) -> Self {
        Self { path, offset }
    }

    pub fn below(&self, start: usize) -> Self {
        Self { path: rebased(&self.path, start), offset: self.offset }
    }
}

pub fn rebased(path: &[usize], start: usize) -> Path {
    let mut path = path.to_vec();
    if let Some(first) = path.first_mut() {
        *first -= start;
    }
    path
}

pub fn joined(base: &[usize], tail: &[usize]) -> Path {
    [base, tail].concat()
}

pub fn node_at<'a>(blocks: &'a [Arc<Node>], path: &[usize]) -> Option<&'a Arc<Node>> {
    let (first, rest) = path.split_first()?;
    let node = blocks.get(*first)?;
    if rest.is_empty() { Some(node) } else { node_at(node.children(), rest) }
}

pub fn children_at<'a>(blocks: &'a [Arc<Node>], path: &[usize]) -> &'a [Arc<Node>] {
    if path.is_empty() {
        return blocks;
    }
    node_at(blocks, path).map_or(&[], |node| node.children())
}

pub fn children_mut<'a>(blocks: &'a mut Blocks, path: &[usize]) -> Option<&'a mut Blocks> {
    let Some((first, rest)) = path.split_first() else { return Some(blocks) };
    children_mut(Arc::make_mut(blocks.get_mut(*first)?).children_mut()?, rest)
}

pub fn node_mut<'a>(blocks: &'a mut Blocks, path: &[usize]) -> Option<&'a mut Node> {
    let (last, parent) = path.split_last()?;
    children_mut(blocks, parent)?.get_mut(*last).map(Arc::make_mut)
}

pub fn inline_mut<'a>(blocks: &'a mut Blocks, path: &[usize]) -> Option<&'a mut Inline> {
    node_mut(blocks, path)?.inline_mut()
}

pub fn edge_leaf(node: &Node, first: bool) -> Option<Path> {
    let Body::Blocks(children) = &node.body else { return Some(Path::new()) };
    let descend = |index: usize| edge_leaf(&children[index], first).map(|tail| joined(&[index], &tail));
    if first { (0..children.len()).find_map(descend) } else { (0..children.len()).rev().find_map(descend) }
}

pub fn edge_of(blocks: &[Arc<Node>], first: bool) -> Option<Path> {
    let descend = |index: usize| edge_leaf(&blocks[index], first).map(|tail| joined(&[index], &tail));
    if first { (0..blocks.len()).find_map(descend) } else { (0..blocks.len()).rev().find_map(descend) }
}

fn following(index: usize, forward: bool) -> Option<usize> {
    if forward { index.checked_add(1) } else { index.checked_sub(1) }
}

pub fn step_leaf(blocks: &[Arc<Node>], path: &[usize], forward: bool) -> Option<Path> {
    let mut path = path.to_vec();
    while let Some(last) = path.pop() {
        let siblings = children_at(blocks, &path);
        let mut next = following(last, forward);
        while let Some((index, sibling)) = next.and_then(|index| Some((index, siblings.get(index)?))) {
            if let Some(tail) = edge_leaf(sibling, forward) {
                return Some([path, vec![index], tail].concat());
            }
            next = following(index, forward);
        }
    }
    None
}

pub fn leaves<'a>(blocks: &'a [Arc<Node>], start: &[usize], end: &[usize]) -> impl Iterator<Item = (Path, &'a Arc<Node>)> {
    let end = end.to_vec();
    let mut next = node_at(blocks, start).map(|_| start.to_vec());
    std::iter::from_fn(move || {
        let path = next.take().filter(|path| *path <= end)?;
        next = step_leaf(blocks, &path, true);
        let node = node_at(blocks, &path)?;
        Some((path, node))
    })
}

pub fn enclosing(blocks: &[Arc<Node>], path: &[usize], wanted: impl Fn(Kind) -> bool) -> Option<Path> {
    (1..path.len()).rev().map(|len| &path[..len]).find(|prefix| node_at(blocks, prefix).is_some_and(|node| wanted(node.kind))).map(<[usize]>::to_vec)
}

pub fn remove(blocks: &mut Blocks, path: &[usize]) {
    let Some((last, parent)) = path.split_last() else { return };
    let holder = node_at(blocks, parent).map(|node| node.kind);
    let Some(children) = children_mut(blocks, parent) else { return };
    children.remove(*last);
    if !children.is_empty() {
        return;
    }
    match holder {
        Some(kind) if kind.is_cell() => children.push(Node::paragraph()),
        Some(_) => remove(blocks, parent),
        None => {}
    }
}

pub fn find_leaf(blocks: &[Arc<Node>], wanted: &Arc<Node>) -> Option<Path> {
    blocks.iter().enumerate().find_map(|(index, node)| {
        if Arc::ptr_eq(node, wanted) {
            return Some(vec![index]);
        }
        find_leaf(node.children(), wanted).map(|tail| joined(&[index], &tail))
    })
}
