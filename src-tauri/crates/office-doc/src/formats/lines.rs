use crate::inline::Inline;
use crate::marks::Marks;
use crate::node::{Kind, Node};
use std::sync::Arc;

fn gather(node: &Node, joined: &mut Inline) {
    if let Some(inline) = node.inline() {
        if !joined.is_empty() && !joined.text.ends_with('\t') {
            joined.append(Inline::plain(" ", Marks::default()));
        }
        joined.append(inline.clone());
    }
    node.children().iter().for_each(|child| gather(child, joined));
}

pub(super) fn rows_as_lines(table: &Node) -> Vec<Arc<Node>> {
    let line = |row: &Arc<Node>| {
        let mut joined = Inline::default();
        for (index, cell) in row.children().iter().enumerate() {
            if index > 0 {
                joined.append(Inline::plain("\t", Marks::default()));
            }
            gather(cell, &mut joined);
        }
        Node::text(Kind::Paragraph, joined)
    };
    table.children().iter().map(line).collect()
}

pub(super) fn plain_words(node: &Node) -> String {
    let mut joined = Inline::default();
    gather(node, &mut joined);
    joined.text.replace(crate::inline::OBJECT, "").trim().to_owned()
}
