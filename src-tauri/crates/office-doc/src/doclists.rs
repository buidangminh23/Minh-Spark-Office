use crate::atom::AtomKind;
use crate::collate::SortKey;
use crate::ledger::{note_label, Ledger, ListLine};
use crate::node::{Kind, Node};
use crate::notable::What;
use std::collections::{BTreeMap, BTreeSet};

const USUAL_LEVELS: f64 = 3.0;
const PASSIM_FROM: usize = 5;
const OTHER_CATEGORY: &str = "Khác";
const EVERY: &str = "all";

pub type Target = Option<usize>;
type Pages = BTreeMap<(SortKey, String), BTreeSet<usize>>;

fn joined(pages: &BTreeSet<usize>) -> String {
    pages.iter().map(usize::to_string).collect::<Vec<_>>().join(", ")
}

fn is_not_off(node: &Node, key: &str) -> bool {
    node.attrs.as_ref().and_then(|attrs| attrs.raw(key)) != Some("false")
}

fn plain(text: String, level: u8) -> (ListLine, Target) {
    (ListLine { text, level, page: None }, None)
}

impl Ledger<'_> {
    pub fn list(&self, node: &Node) -> Vec<(ListLine, Target)> {
        match node.kind {
            Kind::Contents => self.contents(node),
            Kind::Figures => self.figures(node),
            Kind::Sources => self.bibliography(node),
            Kind::Index => self.index(node),
            Kind::Authorities => self.authorities(node),
            _ => self.end_notes(),
        }
    }

    fn jump(&self, at: usize, level: u8, paged: bool) -> (ListLine, Target) {
        let entry = &self.entries[at];
        (ListLine { text: entry.notable.words.clone(), level, page: paged.then(|| self.number_of(entry.page).to_string()) }, Some(at))
    }

    fn contents(&self, node: &Node) -> Vec<(ListLine, Target)> {
        let levels = node.number("levels").filter(|levels| *levels > 0.0).unwrap_or(USUAL_LEVELS);
        let paged = is_not_off(node, "showPages");
        let wanted = |what: &What| if let What::Heading(level) = what { Some(*level).filter(|level| f64::from(*level) <= levels) } else { None };
        let lines = self.entries.iter().enumerate().filter(|(_, entry)| !entry.notable.words.trim().is_empty());
        lines.filter_map(|(at, entry)| Some(self.jump(at, wanted(&entry.notable.what)?, paged))).collect()
    }

    fn figures(&self, node: &Node) -> Vec<(ListLine, Target)> {
        let only = node.word("captionKind");
        let paged = is_not_off(node, "showPages");
        let wanted = |what: &What| matches!(what, What::Caption(kind) if only.as_ref().is_none_or(|only| only == kind));
        self.entries.iter().enumerate().filter(|(_, entry)| wanted(&entry.notable.what)).map(|(at, _)| self.jump(at, 1, paged)).collect()
    }

    fn bibliography(&self, node: &Node) -> Vec<(ListLine, Target)> {
        let cited = self.cited.iter().filter_map(|id| self.sources.iter().find(|source| source.id == *id));
        let used: Vec<_> = if node.flag("all") { self.sources.iter().collect() } else { cited.collect() };
        used.iter().enumerate().map(|(index, source)| plain(source.entry(self.style, index + 1), 1)).collect()
    }

    fn end_notes(&self) -> Vec<(ListLine, Target)> {
        let format = self.facts.page.text("endnoteFormat").unwrap_or_else(|| "lower-roman".to_owned());
        let notes = self.entries.iter().enumerate().filter_map(|(at, entry)| Some((at, entry.notable.atom()?))).filter(|(_, atom)| atom.is_end_note());
        notes.enumerate().map(|(index, (at, atom))| {
            let text = format!("{}. {}", note_label(index + 1, &format), atom.word("text"));
            (ListLine { text, level: 1, page: None }, Some(at))
        }).collect()
    }

    fn index(&self, node: &Node) -> Vec<(ListLine, Target)> {
        let mut terms = Pages::new();
        for (entry, atom) in self.entries.iter().filter_map(|entry| Some((entry, entry.notable.atom()?))).filter(|pair| pair.1.kind == AtomKind::IndexEntry) {
            let term = atom.word("term");
            terms.entry((SortKey::of(&term), term)).or_default().insert(self.number_of(entry.page));
        }
        let mut lines = Vec::new();
        let mut last = String::new();
        for ((_, term), pages) in &terms {
            let (main, sub) = term.split_once(": ").filter(|parts| !parts.0.is_empty()).unwrap_or((term, ""));
            if !sub.is_empty() && main != last {
                lines.push(plain(main.to_owned(), 1));
            }
            main.clone_into(&mut last);
            let (label, level) = if sub.is_empty() { (term.as_str(), 1) } else { (sub, 2) };
            lines.push(if node.flag("rightPages") {
                (ListLine { text: label.to_owned(), level, page: Some(joined(pages)) }, None)
            } else {
                plain(format!("{label}  {}", joined(pages)), level)
            });
        }
        lines
    }

    fn authorities(&self, node: &Node) -> Vec<(ListLine, Target)> {
        let only = node.word("category").filter(|category| category != EVERY);
        let mut groups: BTreeMap<(SortKey, String), Pages> = BTreeMap::new();
        for (entry, atom) in self.entries.iter().filter_map(|entry| Some((entry, entry.notable.atom()?))).filter(|pair| pair.1.kind == AtomKind::AuthorityEntry) {
            let category = Some(atom.word("category")).filter(|category| !category.is_empty()).unwrap_or_else(|| OTHER_CATEGORY.to_owned());
            if only.as_ref().is_some_and(|only| *only != category) {
                continue;
            }
            let text = atom.word("text");
            let group = groups.entry((SortKey::of(&category), category)).or_default();
            group.entry((SortKey::of(&text), text)).or_default().insert(self.number_of(entry.page));
        }
        let passim = is_not_off(node, "passim");
        let mut lines = Vec::new();
        for ((_, category), entries) in groups {
            if only.is_none() {
                lines.push(plain(category, 1));
            }
            for ((_, text), pages) in entries {
                let page = if passim && pages.len() >= PASSIM_FROM { "passim".to_owned() } else { joined(&pages) };
                lines.push((ListLine { text, level: 2, page: Some(page) }, None));
            }
        }
        lines
    }
}
