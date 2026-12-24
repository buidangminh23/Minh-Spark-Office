use crate::node::{Blocks, Kind, Node};
use crate::tree::children_mut;
use std::sync::Arc;

const DEEPEST: usize = 8;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct WordItem {
    pub level: usize,
    pub ordered: bool,
}

pub(super) fn level_of(style: &str) -> Option<usize> {
    let list = super::style::declared(style, "mso-list")?;
    let level = list.split_whitespace().find_map(|part| part.strip_prefix("level"))?;
    level.parse::<usize>().ok().map(|level| level.clamp(1, DEEPEST))
}

pub(super) fn is_ordered(marker: &str) -> bool {
    let marker = marker.trim();
    marker.chars().next().is_some_and(char::is_alphanumeric) && marker.ends_with(['.', ')'])
}

fn kind_of(item: WordItem) -> Kind {
    if item.ordered { Kind::OrderedList } else { Kind::BulletList }
}

pub(super) fn put_item(blocks: &mut Blocks, item: WordItem, line: Arc<Node>, follows: bool) {
    let mut path = Vec::new();
    for level in 1..=item.level {
        let Some(here) = children_mut(blocks, &path) else { return };
        let joins = (follows || level > 1) && here.last().is_some_and(|last| last.kind.is_list() && (level < item.level || last.kind == kind_of(item)));
        if !joins {
            here.push(Node::group(kind_of(item), vec![Node::group(Kind::ListItem, vec![line])]));
            return;
        }
        path.push(here.len() - 1);
        let Some(items) = children_mut(blocks, &path) else { return };
        if level == item.level {
            items.push(Node::group(Kind::ListItem, vec![line]));
            return;
        }
        path.push(items.len() - 1);
    }
}
