use crate::document::{Document, Selection, StepKind};
use crate::node::{Blocks, Kind, Node};
use crate::tree::{self, Position};
use serde_json::Value as Json;
use std::ops::Range;
use std::sync::Arc;

const COVER: &str = "cover";
const LEVEL: &str = "level";
const DEEPEST: u8 = 6;

#[derive(Debug, Clone, PartialEq)]
pub struct Section {
    pub level: u8,
    pub label: String,
    pub block: usize,
}

fn section(block: usize, node: &Arc<Node>) -> Option<Section> {
    let label = node.inline().filter(|_| node.kind == Kind::Heading)?.words();
    (!label.trim().is_empty()).then(|| Section { level: node.level(), label, block })
}

impl Document {
    pub fn sections(&self) -> Vec<Section> {
        self.blocks().iter().enumerate().filter_map(|(block, node)| section(block, node)).collect()
    }

    fn reach(&self, block: usize) -> Option<Range<usize>> {
        let level = section(block, self.blocks().get(block)?)?.level;
        let after = self.blocks()[block + 1..].iter().position(|node| node.kind == Kind::Heading && node.level() <= level);
        Some(block..after.map_or(self.blocks().len(), |more| block + 1 + more))
    }

    fn sibling_section(&self, own: &Range<usize>, up: bool) -> Option<Range<usize>> {
        let level = self.blocks()[own.start].level();
        if !up {
            return self.reach(own.end).filter(|other| self.blocks()[other.start].level() == level);
        }
        self.sections().iter().rev().filter(|other| other.block < own.start).find(|other| other.level <= level).filter(|other| other.level == level).and_then(|other| self.reach(other.block))
    }

    pub fn move_section(&mut self, block: usize, up: bool) -> bool {
        let Some(own) = self.reach(block) else { return false };
        let Some(other) = self.sibling_section(&own, up) else { return false };
        let (first, second) = if up { (other, own.clone()) } else { (own.clone(), other) };
        self.transact(StepKind::Other, |document| {
            document.rework(first.start..second.end, |blocks| blocks.rotate_left(first.len()));
            let landed = if up { first.start } else { first.start + second.len() };
            document.place(vec![landed], 0);
        });
        true
    }

    pub fn shift_section(&mut self, block: usize, deeper: bool) -> bool {
        let Some(own) = self.reach(block) else { return false };
        let levels = self.blocks()[own.clone()].iter().filter(|node| node.kind == Kind::Heading).map(|node| node.level());
        let (least, most) = levels.fold((DEEPEST, 1), |(least, most), level| (least.min(level), most.max(level)));
        if (deeper && most >= DEEPEST) || (!deeper && least <= 1) {
            return false;
        }
        self.transact(StepKind::Other, |document| {
            document.rework(own, |blocks| {
                for node in blocks.iter_mut().filter(|node| node.kind == Kind::Heading) {
                    let level = if deeper { node.level() + 1 } else { node.level() - 1 };
                    Arc::make_mut(node).set(LEVEL, &Json::from(level));
                }
            });
        });
        true
    }

    fn cover_len(&self) -> usize {
        let covered = self.blocks().iter().take_while(|node| node.flag(COVER)).count();
        covered + usize::from(covered > 0 && self.blocks().get(covered).is_some_and(|node| node.kind == Kind::PageBreak))
    }

    pub fn has_cover(&self) -> bool {
        self.cover_len() > 0
    }

    pub fn remove_cover(&mut self) -> bool {
        let covered = self.cover_len();
        if covered == 0 {
            return false;
        }
        self.transact(StepKind::Other, |document| {
            document.rework(0..covered, Blocks::clear);
            document.select(Selection::default());
        });
        true
    }

    pub fn put_cover(&mut self, cover: &Self) {
        let covered = self.cover_len();
        self.transact(StepKind::Other, |document| {
            document.rework(0..covered, |blocks| *blocks = cover.blocks().iter().cloned().chain([Node::leaf(Kind::PageBreak)]).collect());
            let start = tree::edge_of(document.blocks(), true).unwrap_or_default();
            document.select(Selection::caret(Position::new(start, 0)));
        });
    }
}

#[cfg(test)]
mod tests {
    use crate::{Document, Opened};
    use serde_json::json;

    fn open(content: serde_json::Value) -> Document {
        match Document::open(json!({ "kind": "doc", "json": { "type": "doc", "content": content } }).to_string().as_bytes()).unwrap() {
            Opened::Ready(document) => *document,
            Opened::NeedsFullEditor(missing) => panic!("{missing:?}"),
        }
    }

    fn heading(level: u8, words: &str) -> serde_json::Value {
        json!({ "type": "heading", "attrs": { "level": level }, "content": [{ "type": "text", "text": words }] })
    }

    fn words(words: &str) -> serde_json::Value {
        json!({ "type": "paragraph", "content": [{ "type": "text", "text": words }] })
    }

    fn outline(document: &Document) -> String {
        document.sections().iter().map(|section| format!("{}{}", section.level, section.label)).collect::<Vec<_>>().join(" ")
    }

    fn sample() -> Document {
        open(json!([words("mở"), heading(1, "A"), words("a"), heading(2, "A1"), heading(1, "B"), words("b"), heading(2, "B1")]))
    }

    #[test]
    fn a_section_moves_with_everything_under_it() {
        let mut document = sample();
        assert!(document.move_section(1, false));
        assert_eq!(outline(&document), "1B 2B1 1A 2A1");
        assert_eq!(document.selection().head.path, [4]);
        assert!(!document.move_section(4, false));
        assert!(document.move_section(4, true));
        assert_eq!(outline(&document), "1A 2A1 1B 2B1");
        document.undo();
        assert_eq!(outline(&document), "1B 2B1 1A 2A1");
    }

    #[test]
    fn a_subsection_does_not_leave_its_parent() {
        let mut document = sample();
        assert!(!document.move_section(3, true) && !document.move_section(3, false) && !document.move_section(6, true));
        assert_eq!(outline(&document), "1A 2A1 1B 2B1");
    }

    #[test]
    fn levels_shift_together_and_stop_at_the_ends() {
        let mut document = sample();
        assert!(document.shift_section(1, true));
        assert_eq!(outline(&document), "2A 3A1 1B 2B1");
        assert!(!document.shift_section(4, false));
        assert!(document.shift_section(1, false));
        assert_eq!(outline(&document), "1A 2A1 1B 2B1");
    }

    #[test]
    fn a_cover_is_put_replaced_and_removed() {
        let mut document = sample();
        let before = document.bytes().unwrap();
        let cover = |title: &str| open(json!([{ "type": "paragraph", "attrs": { "cover": true }, "content": [{ "type": "text", "text": title }] }]));
        assert!(!document.has_cover() && !document.remove_cover());
        document.put_cover(&cover("Một"));
        document.put_cover(&cover("Hai"));
        let shown = String::from_utf8(document.bytes().unwrap()).unwrap();
        assert!(document.has_cover() && shown.contains("Hai") && !shown.contains("Một"));
        assert!(document.remove_cover());
        assert_eq!(document.bytes().unwrap(), before);
    }
}
