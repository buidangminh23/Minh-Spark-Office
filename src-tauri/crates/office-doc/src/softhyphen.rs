use crate::document::{Document, StepKind};
use crate::tree;
use serde_json::json;

pub(crate) const SOFT_HYPHEN: char = '\u{ad}';

impl Document {
    pub fn put_soft_hyphen(&mut self) {
        self.as_one(|document| {
            document.set_hyphens("manual");
            document.type_text(&SOFT_HYPHEN.to_string());
        });
    }

    pub fn hyphens(&self) -> String {
        let usual = if self.page().flag("hyphenate") { "auto" } else { "none" };
        self.page().text("hyphenMode").unwrap_or_else(|| usual.to_owned())
    }

    pub fn set_hyphens(&mut self, mode: &str) {
        self.change_page(|page| {
            page.set("hyphenMode", &json!(mode));
            page.set("hyphenate", &json!(mode == "auto"));
        });
    }

    pub fn drop_soft_hyphens(&mut self) -> usize {
        let start = tree::edge_of(&self.blocks, true).unwrap_or_default();
        let count = |text: &str| text.matches(SOFT_HYPHEN).count();
        let held: Vec<_> = tree::leaves(&self.blocks, &start, &[usize::MAX]).filter_map(|(path, node)| Some((path, count(&node.inline()?.text)))).filter(|leaf| leaf.1 > 0).collect();
        self.transact(StepKind::Other, |document| {
            for (path, _) in &held {
                document.edit_leaf(path, |node| {
                    let Some(inline) = node.inline_mut() else { return };
                    let spots: Vec<usize> = inline.text.match_indices(SOFT_HYPHEN).map(|hit| hit.0).collect();
                    spots.into_iter().rev().for_each(|at| inline.remove(at..at + SOFT_HYPHEN.len_utf8()));
                });
            }
            document.select(document.selection.clone());
        });
        held.iter().map(|leaf| leaf.1).sum()
    }
}

#[cfg(test)]
mod tests {
    use crate::tests::{paragraphs, place, undone};

    #[test]
    fn break_points_are_placed_and_taken_out() {
        let mut document = paragraphs(&["vantai", "xe"]);
        let before = document.bytes().unwrap();
        assert_eq!(document.hyphens(), "none");
        place(&mut document, &[0], 3);
        document.put_soft_hyphen();
        assert_eq!((document.hyphens().as_str(), document.blocks()[0].inline().unwrap().text.as_str()), ("manual", "van\u{ad}tai"));
        assert!(!document.page().flag("hyphenate"));
        assert_eq!(document.drop_soft_hyphens(), 1);
        assert_eq!(document.blocks()[0].inline().unwrap().text, "vantai");
        assert!(document.undo() && document.undo() && !document.can_undo());
        undone(&mut document, &before);
    }
}
