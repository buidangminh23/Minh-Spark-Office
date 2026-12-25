use crate::format::suited;
use crate::inline::Inline;
use crate::node::{Blocks, Body, Kind, Node};
use crate::track::{close_as, closing};
use crate::tree::{self, children_mut, edge_leaf, enclosing, node_at, Path, Position};
use std::sync::Arc;

pub fn shared(left: &[usize], right: &[usize]) -> usize {
    left.iter().zip(right).take_while(|(left, right)| left == right).count()
}

fn cell_of(blocks: &Blocks, position: &Position) -> Option<Path> {
    enclosing(blocks, &position.path, Kind::isolates)
}

pub fn trim_after(node: &mut Arc<Node>, path: &[usize], offset: usize) {
    let node = Arc::make_mut(node);
    match (&mut node.body, path.split_first()) {
        (Body::Text(inline), _) => drop(inline.split_off(offset)),
        (Body::Blocks(children), Some((first, rest))) => {
            children.truncate(first + 1);
            if let Some(last) = children.last_mut() {
                trim_after(last, rest, offset);
            }
        }
        _ => {}
    }
}

pub fn trim_before(node: &mut Arc<Node>, path: &[usize], offset: usize) {
    let node = Arc::make_mut(node);
    match (&mut node.body, path.split_first()) {
        (Body::Text(inline), _) => *inline = inline.split_off(offset),
        (Body::Blocks(children), Some((first, rest))) => {
            children.drain(..*first);
            if let Some(first) = children.first_mut() {
                trim_before(first, rest, offset);
            }
        }
        _ => {}
    }
}

pub fn detach_first(node: Arc<Node>) -> (Option<Inline>, Option<Arc<Node>>) {
    let Some(path) = edge_leaf(&node, true) else { return (None, Some(node)) };
    let mut holder = vec![node];
    let path = tree::joined(&[0], &path);
    let inline = node_at(&holder, &path).and_then(|leaf| leaf.inline().cloned());
    tree::remove(&mut holder, &path);
    (inline, holder.pop())
}

fn clear(blocks: &mut Blocks, start: &Position, end: &Position) {
    let covered: Vec<Path> = tree::leaves(blocks, &start.path, &end.path).map(|leaf| leaf.0).collect();
    for path in covered {
        let Some(inline) = tree::inline_mut(blocks, &path) else { continue };
        let from = if path == start.path { start.offset } else { 0 };
        let to = if path == end.path { end.offset } else { inline.len() };
        inline.remove(from..to);
    }
}

pub fn cut(blocks: &mut Blocks, start: &Position, end: &Position) {
    if start.path == end.path {
        if let Some(inline) = tree::inline_mut(blocks, &start.path) {
            inline.remove(start.offset..end.offset);
        }
        return;
    }
    if cell_of(blocks, start) != cell_of(blocks, end) {
        return clear(blocks, start, end);
    }
    let depth = shared(&start.path, &end.path);
    let (first, last) = (start.path[depth], end.path[depth]);
    let Some(children) = children_mut(blocks, &start.path[..depth]) else { return };
    let merged = merge(children[first].clone(), children[last].clone(), (&start.path[depth + 1..], start.offset), (&end.path[depth + 1..], end.offset));
    children.splice(first..=last, merged);
}

fn merge(mut head: Arc<Node>, mut tail: Arc<Node>, start: (&[usize], usize), end: (&[usize], usize)) -> Blocks {
    let breaks = tree::node_at(std::slice::from_ref(&tail), &tree::joined(&[0], end.0)).map(|node| closing(node));
    trim_after(&mut head, start.0, start.1);
    trim_before(&mut tail, end.0, end.1);
    let mut holder = vec![head];
    let at = tree::joined(&[0], start.0);
    if tree::inline_mut(&mut holder, &at).is_none() {
        tree::remove(&mut holder, &at);
        holder.push(tail);
        return holder;
    }
    let (inline, left) = detach_first(tail);
    if let (Some(target), Some(inline)) = (tree::node_mut(&mut holder, &at), inline) {
        let inline = suited(inline, target.kind);
        if let Some(text) = target.inline_mut() {
            text.append(inline);
        }
        if let Some(breaks) = &breaks {
            close_as(target, breaks);
        }
    }
    let Some(left) = left else { return holder };
    if left.kind.is_item() && holder[0].kind.is_item() {
        if let Some(children) = Arc::make_mut(&mut holder[0]).children_mut() {
            children.extend(left.children().iter().cloned());
        }
        return holder;
    }
    holder.push(left);
    holder
}
