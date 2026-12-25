use super::attrs::Attrs;
use crate::json::{content, kind};
use serde_json::Value;
use std::collections::BTreeMap;

const OTHER: &str = "Khác";
const LONGEST: usize = 9;

#[derive(Clone, Debug)]
pub struct Heading {
    at: usize,
    pub level: usize,
    pub text: String,
    pub name: String,
}

#[derive(Debug, Default)]
pub struct Outline {
    pub headings: Vec<Heading>,
    pub captions: Vec<(String, String)>,
    pub cited: Vec<String>,
    pub terms: Vec<String>,
    pub authorities: BTreeMap<String, Vec<String>>,
    bookmarks: Vec<(String, String)>,
    listed: bool,
}

fn address(node: &Value) -> usize {
    std::ptr::from_ref(node) as usize
}

pub fn text_of(node: &Value) -> String {
    let own = node["text"].as_str().unwrap_or_default().to_owned();
    content(node).iter().fold(own, |text, child| text + &text_of(child))
}

fn once(list: &mut Vec<String>, value: &str) {
    if !value.is_empty() && !list.iter().any(|known| known == value) {
        list.push(value.to_owned());
    }
}

fn contents_name(at: usize) -> String {
    format!("_Toc{at:0LONGEST$}")
}

impl Outline {
    pub fn of(document: &Value) -> Self {
        let mut out = Self::default();
        out.walk(document, &Value::Null);
        out
    }

    fn walk(&mut self, node: &Value, parent: &Value) {
        let attrs = Attrs::of(node);
        match kind(node) {
            "heading" => self.heading(node, attrs),
            "citation" => once(&mut self.cited, attrs.text("sourceId")),
            "indexEntry" => once(&mut self.terms, attrs.text("term")),
            "authorityEntry" => once(self.authorities.entry(attrs.shown("category").unwrap_or(OTHER).to_owned()).or_default(), attrs.text("text")),
            "bookmark" => self.bookmarks.push((attrs.text("name").to_owned(), text_of(parent))),
            "tableOfContents" => self.listed = true,
            _ => {}
        }
        if let Some(caption) = attrs.shown("captionKind").filter(|_| kind(node) != "figureList") {
            self.captions.push((caption.to_owned(), text_of(node)));
        }
        content(node).iter().for_each(|child| self.walk(child, node));
    }

    fn heading(&mut self, node: &Value, attrs: Attrs<'_>) {
        let text = text_of(node);
        if attrs.flag("tocHide") || text.trim().is_empty() {
            return;
        }
        let level = attrs.given("level").unwrap_or(1.0).clamp(1.0, 6.0) as usize;
        let name = contents_name(self.headings.len() + 1);
        self.headings.push(Heading { at: address(node), level, text, name });
    }

    pub fn name_of(&self, node: &Value) -> Option<String> {
        let own = address(node);
        self.headings.iter().find(|heading| self.listed && heading.at == own).map(|heading| heading.name.clone())
    }

    pub fn start_after(&mut self, last: usize) {
        for (at, heading) in self.headings.iter_mut().enumerate() {
            heading.name = contents_name(last + at + 1);
        }
    }

    pub fn list(&mut self, listed: bool) {
        self.listed = listed;
    }

    pub fn bookmarked(&self, name: &str) -> Option<&str> {
        self.bookmarks.iter().find(|entry| entry.0 == name).map(|entry| entry.1.as_str())
    }
}
