use super::attrs::Attrs;
use super::build::{paragraph, pieces, run, valued};
use super::parts::rooted;
use crate::time::iso;
use crate::xml::{Element, Node};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

const AUTHOR: &str = "Office 23";
const MAX_INITIALS: usize = 4;
const FIRST_PARAGRAPH: usize = 0x1000_0000;

#[derive(Debug)]
struct Entry<'a> {
    id: String,
    paragraph: String,
    parent: Option<usize>,
    resolved: bool,
    own: Attrs<'a>,
}

#[derive(Debug, Default)]
pub struct Notes<'a> {
    entries: Vec<Entry<'a>>,
    used: HashSet<String>,
    styles: (String, String),
}

#[derive(Default)]
struct Ranges {
    open: HashSet<String>,
    ends: HashMap<String, usize>,
}

fn initials(author: &str) -> String {
    author.split_whitespace().filter_map(|word| word.chars().next()).take(MAX_INITIALS).flat_map(char::to_uppercase).collect()
}

fn range_id(element: &Element, name: &str) -> Option<String> {
    element.is(name).then(|| element.attr("id").unwrap_or_default().to_owned())
}

fn count(element: &Element, ends: &mut HashMap<String, usize>) {
    for child in element.elements() {
        match range_id(child, "commentRangeEnd") {
            Some(id) => *ends.entry(id).or_default() += 1,
            None => count(child, ends),
        }
    }
}

impl<'a> Notes<'a> {
    pub fn of(list: &'a Value, first: usize) -> Self {
        let mut entries: Vec<Entry<'a>> = Vec::new();
        for item in list.as_array().into_iter().flatten() {
            let root = entries.len();
            let replies = item["replies"].as_array().into_iter().flatten();
            for (at, own) in std::iter::once(item).chain(replies).enumerate() {
                let index = entries.len();
                entries.push(Entry { id: (first + index).to_string(), paragraph: format!("{:08X}", FIRST_PARAGRAPH + first + index), parent: (at > 0).then_some(root), resolved: item["resolved"] == true, own: Attrs(own) });
            }
        }
        Self { entries, ..Self::default() }
    }

    pub fn number_of(&mut self, id: &str) -> Option<String> {
        let found = self.entries.iter().find(|entry| entry.parent.is_none() && entry.own.text("id") == id)?.id.clone();
        self.used.insert(found.clone());
        Some(found)
    }

    fn thread(&self, id: &str) -> Vec<&Entry<'a>> {
        let Some(root) = self.entries.iter().position(|entry| entry.id == id) else { return Vec::new() };
        self.entries.iter().enumerate().filter(|(at, entry)| *at == root || entry.parent == Some(root)).map(|(_, entry)| entry).collect()
    }

    fn settled(&self, parent: &mut Element, ranges: &mut Ranges) {
        let mut kept = Vec::with_capacity(parent.children.len());
        for node in std::mem::take(&mut parent.children) {
            let Node::Element(mut child) = node else {
                kept.push(node);
                continue;
            };
            if let Some(id) = range_id(&child, "commentRangeStart").filter(|id| self.used.contains(id)) {
                if ranges.open.insert(id.clone()) {
                    kept.extend(self.thread(&id).into_iter().map(|entry| Node::Element(Element::new("w:commentRangeStart").with("w:id", &entry.id))));
                }
                continue;
            }
            if let Some(id) = range_id(&child, "commentRangeEnd").filter(|id| self.used.contains(id)) {
                let left = ranges.ends.entry(id.clone()).or_default();
                *left = left.saturating_sub(1);
                if *left == 0 {
                    kept.extend(self.thread(&id).into_iter().flat_map(|entry| entry.closing(&self.styles.0)).map(Node::Element));
                }
                continue;
            }
            self.settled(&mut child, ranges);
            kept.push(Node::Element(child));
        }
        parent.children = kept;
    }

    pub fn is_empty(&self) -> bool {
        self.used.is_empty()
    }

    pub fn settle(&mut self, body: &mut Element, styles: (String, String)) {
        self.styles = styles;
        let mut ranges = Ranges::default();
        count(body, &mut ranges.ends);
        self.settled(body, &mut ranges);
    }

    fn kept(&self) -> impl Iterator<Item = &Entry<'a>> {
        self.entries.iter().filter(|entry| self.used.contains(entry.parent.map_or(&entry.id, |parent| &self.entries[parent].id)))
    }

    pub fn documents(&self, now: i64) -> Option<(Element, Element)> {
        if self.is_empty() {
            return None;
        }
        let main = rooted("w:comments").holding_all(self.kept().map(|entry| entry.comment(now, &self.styles.1)));
        let state = |entry: &Entry<'a>| {
            let out = Element::new("w15:commentEx").with("w15:paraId", &entry.paragraph);
            let out = entry.parent.into_iter().fold(out, |out, parent| out.with("w15:paraIdParent", &self.entries[parent].paragraph));
            out.with("w15:done", if entry.resolved { "1" } else { "0" })
        };
        Some((main, rooted("w15:commentsEx").holding_all(self.kept().map(state))))
    }
}

impl Entry<'_> {
    fn closing(&self, style: &str) -> [Element; 2] {
        let look = Element::new("w:rPr").holding(valued("w:rStyle", style));
        [Element::new("w:commentRangeEnd").with("w:id", &self.id), run(Some(look), [Element::new("w:commentReference").with("w:id", &self.id)])]
    }

    fn comment(&self, now: i64, style: &str) -> Element {
        let author = self.own.shown("author").unwrap_or(AUTHOR);
        let date = self.own.given("createdAt").filter(|date| *date > 0.0).map_or(now, |date| date as i64);
        let lines: Vec<&str> = self.own.text("text").split('\n').collect();
        let last = lines.len() - 1;
        let line = |(at, line): (usize, &&str)| {
            let own = paragraph(Element::new("w:pPr").holding(valued("w:pStyle", style)), [run(None, pieces(line, false))]);
            if at == last { own.with("w14:paraId", &self.paragraph) } else { own }
        };
        let out = Element::new("w:comment").with("w:id", &self.id).with("w:author", author).with("w:date", iso(date)).with("w:initials", initials(author));
        out.holding_all(lines.iter().enumerate().map(line))
    }
}
