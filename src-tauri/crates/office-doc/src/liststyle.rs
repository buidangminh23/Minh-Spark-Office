use crate::document::{Document, StepKind};
use crate::lists::ListKind;
use crate::tree::{node_at, node_mut, Path};
use serde_json::Value as Json;

const KEY: &str = "listStyle";

impl Document {
    fn lists_of(&self, kind: ListKind) -> Vec<Path> {
        let mut lists: Vec<Path> = Vec::new();
        for path in self.covered() {
            lists.extend((1..path.len()).map(|depth| path[..depth].to_vec()).filter(|path| node_at(&self.blocks, path).is_some_and(|node| node.kind == kind.node())));
        }
        lists.sort();
        lists.dedup();
        lists
    }

    pub fn list_style(&self) -> Option<String> {
        let item = self.item_of(&self.selection.head.path)?;
        node_at(&self.blocks, &item[..item.len() - 1])?.word(KEY)
    }

    pub fn set_list_style(&mut self, kind: ListKind, style: &str) {
        self.transact(StepKind::Other, |document| {
            if document.lists_of(kind).is_empty() {
                document.toggle_list(kind);
            }
            for list in document.lists_of(kind) {
                document.rework_at(&list, |blocks, path| {
                    if let Some(node) = node_mut(blocks, path) {
                        node.set(KEY, &Json::from(style));
                    }
                });
            }
        });
    }

    pub fn shift_list_level(&mut self, deeper: bool) -> bool {
        let Some(item) = self.item_of(&self.selection.head.path) else { return false };
        let nested = item.len() > 2 && node_at(&self.blocks, &item[..item.len() - 2]).is_some_and(|node| node.kind.is_item());
        let moves = if deeper { item[item.len() - 1] > 0 } else { nested };
        if moves {
            self.transact(StepKind::Other, |document| if deeper { document.sink() } else { document.lift() });
        }
        moves
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{paragraphs, place, ready, select, shape, undone};

    fn style_at(document: &Document, path: &[usize]) -> Option<String> {
        node_at(document.blocks(), path).and_then(|node| node.word(KEY))
    }

    #[test]
    fn a_style_makes_the_list_and_then_only_changes_it() {
        let mut document = paragraphs(&["a", "b", "c"]);
        let before = document.bytes().unwrap();
        select(&mut document, (&[0], 0), (&[1], 1));
        document.set_list_style(ListKind::Numbered, "upper-roman");
        assert_eq!((document.list_kind(), document.list_style().as_deref()), (Some(ListKind::Numbered), Some("upper-roman")));
        document.set_list_style(ListKind::Numbered, "multi-legal");
        assert_eq!(style_at(&ready(&document.bytes().unwrap()), &[0]).as_deref(), Some("multi-legal"));
        document.set_list_style(ListKind::Bullet, "✓");
        assert_eq!((document.list_kind(), document.list_style().as_deref()), (Some(ListKind::Bullet), Some("✓")));
        assert!(document.undo() && document.undo() && document.undo());
        assert_eq!(document.bytes().unwrap(), before);
        undone(&mut document, &before);
    }

    #[test]
    fn a_level_moves_only_where_the_list_allows_it() {
        let mut document = paragraphs(&["a", "b"]);
        document.select_all();
        document.set_list_style(ListKind::Numbered, "multi-outline");
        place(&mut document, &[0, 0, 0], 0);
        assert!(!document.shift_list_level(true) && !document.shift_list_level(false));
        place(&mut document, &[0, 1, 0], 0);
        assert!(document.shift_list_level(true));
        assert_eq!(shape(&document), "orderedList[listItem[paragraph:a orderedList[listItem[paragraph:b]]]]");
        assert!(document.shift_list_level(false));
        assert_eq!(shape(&document), "orderedList[listItem[paragraph:a] listItem[paragraph:b]]");
    }
}
