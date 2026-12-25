use crate::document::{Document, StepKind};
use crate::node::{Blocks, Kind, Node};
use crate::tableorder::compare_words;
use crate::tree::{children_at, children_mut, enclosing, rebased};
use std::cmp::Ordering;
use std::ops::Range;
use std::sync::Arc;

fn words(node: &Node) -> String {
    match node.inline() {
        Some(inline) => inline.words(),
        None => node.children().iter().map(|child| words(child)).collect(),
    }
}

fn sort(blocks: &mut Blocks, range: Range<usize>, falling: bool) {
    let mut keyed: Vec<(String, Arc<Node>)> = blocks[range.clone()].iter().map(|node| (words(node), node.clone())).collect();
    keyed.sort_by(|left, right| {
        let order: Ordering = compare_words(&left.0, &right.0);
        if falling { order.reverse() } else { order }
    });
    blocks.splice(range, keyed.into_iter().map(|entry| entry.1));
}

impl Document {
    pub fn sort_blocks(&mut self, falling: bool) -> usize {
        let (start, end) = self.selection.ordered();
        if let Some(list) = enclosing(&self.blocks, &start.path, Kind::is_list) {
            let count = children_at(&self.blocks, &list).len();
            if count > 1 {
                let first = list[0];
                self.transact(StepKind::Other, |document| {
                    document.restructure(first..first + 1, |blocks| {
                        if let Some(items) = children_mut(blocks, &rebased(&list, first)) {
                            sort(items, 0..count, falling);
                        }
                    });
                });
            }
            return count;
        }
        let range = start.path[0]..end.path[0] + 1;
        let count = range.len();
        if count > 1 {
            self.transact(StepKind::Other, |document| document.restructure(range, |blocks| sort(blocks, 0..count, falling)));
        }
        count
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::lists::ListKind;
    use crate::tests::{paragraphs, place, select, shape, undone};

    #[test]
    fn picked_paragraphs_sort_by_vietnamese_letters_and_numbers() {
        let mut document = paragraphs(&["Mục 10", "đất", "Mục 2", "dầm", "z"]);
        let before = document.bytes().unwrap();
        select(&mut document, (&[0], 0), (&[3], 2));
        assert_eq!(document.sort_blocks(false), 4);
        assert_eq!(shape(&document), "paragraph:dầm paragraph:đất paragraph:Mục 2 paragraph:Mục 10 paragraph:z");
        undone(&mut document, &before);
        place(&mut document, &[0], 0);
        assert_eq!(document.sort_blocks(false), 1);
        assert!(!document.can_undo());
    }

    #[test]
    fn a_caret_in_a_list_sorts_the_whole_list() {
        let mut document = paragraphs(&["a", "c", "b"]);
        document.select_all();
        document.toggle_list(ListKind::Bullet);
        place(&mut document, &[0, 0, 0], 1);
        assert_eq!(document.sort_blocks(true), 3);
        assert_eq!(shape(&document), "bulletList[listItem[paragraph:c] listItem[paragraph:b] listItem[paragraph:a]]");
        assert_eq!(document.selection().head.path, [0, 2, 0]);
    }
}
