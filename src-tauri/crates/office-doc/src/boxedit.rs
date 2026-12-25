use crate::document::{Document, StepKind};
use crate::fields::Fields;
use crate::lists::{unquote, Group};
use crate::node::{Blocks, Kind, Node};
use crate::tree::{self, children_mut, Path};
use serde_json::Value as Json;

fn into_columns(blocks: &mut Blocks, group: &Group, count: usize) {
    let Some(siblings) = children_mut(blocks, &group.holder) else { return };
    let inside: Blocks = siblings[group.range.clone()].to_vec();
    siblings.splice(group.range.clone(), [Node::group(Kind::Columns, inside).with(Fields::from([("count", count.into())]))]);
}

impl Document {
    pub fn holder_of(&self, kind: Kind) -> Option<Path> {
        tree::enclosing(&self.blocks, &self.selection().head.path, |own| own == kind)
    }

    pub fn holder_attr(&self, kind: Kind, key: &str) -> Option<Json> {
        tree::node_at(&self.blocks, &self.holder_of(kind)?)?.attrs.as_ref()?.json(key)
    }

    pub fn change_holder(&mut self, kind: Kind, attrs: &[(&str, Json)]) {
        let Some(path) = self.holder_of(kind) else { return };
        self.transact(StepKind::Other, |document| {
            document.edit_leaf(&path, |node| attrs.iter().for_each(|(key, value)| node.set(key, value)));
        });
    }

    pub fn remove_holder(&mut self, kind: Kind) {
        let Some(path) = self.holder_of(kind) else { return };
        self.transact(StepKind::Other, |document| document.drop_leaf(&path));
    }

    pub fn split_into_columns(&mut self, count: usize) {
        if count > 1 && self.holder_of(Kind::Columns).is_some() {
            return self.change_holder(Kind::Columns, &[("count", count.into())]);
        }
        self.transact(StepKind::Other, |document| {
            for group in document.groups() {
                let inside = tree::node_at(&document.blocks, &group.holder).is_some_and(|node| node.kind == Kind::Columns);
                match (inside, count > 1) {
                    (true, false) => document.on_group(&group, unquote),
                    (false, true) => document.on_group(&group, |blocks, group| into_columns(blocks, group, count)),
                    _ => {}
                }
            }
        });
    }
}
