use crate::document::{Document, Selection, StepKind};
use crate::fields::Fields;
use crate::inline::{Inline, Picture};
use crate::node::{Kind, Node};
use serde_json::{Map, Value as Json};
use std::ops::Range;
use std::sync::Arc;

impl Document {
    fn picked_range(&self) -> Option<(Range<usize>, Arc<Picture>)> {
        let (start, end) = self.selection().ordered();
        let (_, node) = self.leaf().filter(|_| start.path == end.path)?;
        let found = node.inline()?.images().find(|(range, _)| *range == (start.offset..end.offset))?;
        Some((found.0, found.1.clone()))
    }

    pub fn picked_picture(&self) -> Option<Arc<Picture>> {
        self.picked_range().map(|found| found.1)
    }

    pub fn change_picture(&mut self, changes: &Map<String, Json>) {
        let Some((range, picture)) = self.picked_range() else { return };
        let mut attrs = picture.attrs.clone();
        changes.iter().for_each(|(key, value)| attrs.set(key, value));
        let path = self.selection().head.path.clone();
        self.transact(StepKind::Other, |document| {
            document.edit_leaf(&path, |node| {
                if let Some(inline) = node.inline_mut() {
                    inline.change_picture(range.start, Arc::new(Picture { attrs }));
                }
            });
        });
    }

    pub fn insert_picture(&mut self, attrs: Fields) {
        self.transact(StepKind::Other, |document| {
            document.delete_selection();
            let image = Inline::image(Arc::new(Picture { attrs }));
            if document.in_code() { document.insert_block(Node::text(Kind::Paragraph, image)) } else { document.insert_inline(image) }
        });
    }

    pub fn pick_picture_before(&mut self) {
        let head = self.selection().head.clone();
        let Some(start) = self.leaf().and_then(|(_, node)| node.inline()?.images().find(|(range, _)| range.end == head.offset).map(|(range, _)| range.start)) else { return };
        let mut anchor = head.clone();
        anchor.offset = start;
        self.select(Selection { anchor, head });
    }
}
