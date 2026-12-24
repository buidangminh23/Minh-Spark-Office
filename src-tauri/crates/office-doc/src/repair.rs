use crate::format::{restyled, BlockStyle};
use crate::node::{Kind, Node};
use std::sync::Arc;

fn is_headless(node: &Node) -> bool {
    node.kind.is_item() && node.children().first().is_none_or(|first| first.kind != Kind::Paragraph)
}

fn is_broken(node: &Node) -> bool {
    is_headless(node) || node.children().iter().any(|child| is_broken(child))
}

pub fn repair(node: &mut Arc<Node>) {
    if !is_broken(node) {
        return;
    }
    let headless = is_headless(node);
    let Some(children) = Arc::make_mut(node).children_mut() else { return };
    if headless {
        match children.first_mut().filter(|first| first.kind.is_text()) {
            Some(first) => restyled(Arc::make_mut(first), &BlockStyle::Paragraph),
            None => children.insert(0, Node::paragraph()),
        }
    }
    children.iter_mut().for_each(repair);
}
