use super::inline::{Inline, Piece};
use super::regions::plain_text;
use crate::json::{attrs, Mark};
use crate::time::milliseconds;
use crate::xml::Element;
use serde_json::Value;
use std::collections::{HashMap, HashSet};

struct Comment {
    id: String,
    paragraph: String,
    author: String,
    text: String,
    created: i64,
}

#[derive(Default)]
pub struct Comments {
    entries: Vec<Comment>,
    parents: HashMap<String, String>,
    resolved: HashSet<String>,
    open: Vec<String>,
    ranged: HashSet<String>,
}

fn comment_id(id: &str) -> String {
    format!("word-{id}")
}

fn read_comment(element: &Element) -> Option<Comment> {
    let paragraphs = element.descendants("p");
    Some(Comment {
        id: element.attr("id")?.to_owned(),
        paragraph: paragraphs.last().and_then(|paragraph| paragraph.get("w14:paraId")).unwrap_or_default().to_owned(),
        author: element.attr("author").unwrap_or_default().to_owned(),
        text: paragraphs.iter().map(|paragraph| plain_text(paragraph)).collect::<Vec<_>>().join("\n").trim().to_owned(),
        created: element.attr("date").and_then(milliseconds).unwrap_or(0),
    })
}

impl Comments {
    pub fn read(root: Option<Element>, extended: Option<Element>) -> Self {
        let entries = root.iter().flat_map(|root| root.children("comment")).filter_map(read_comment).collect();
        let mut comments = Self { entries, ..Self::default() };
        let owner: HashMap<String, String> = comments.entries.iter().filter(|entry| !entry.paragraph.is_empty()).map(|entry| (entry.paragraph.clone(), entry.id.clone())).collect();
        for entry in extended.iter().flat_map(|root| root.children("commentEx")) {
            let Some(id) = entry.get("w15:paraId").and_then(|paragraph| owner.get(paragraph)) else { continue };
            if entry.get("w15:done") == Some("1") {
                comments.resolved.insert(id.clone());
            }
            if let Some(parent) = entry.get("w15:paraIdParent").and_then(|paragraph| owner.get(paragraph)).filter(|parent| *parent != id) {
                comments.parents.insert(id.clone(), parent.clone());
            }
        }
        comments
    }

    fn is_root(&self, id: &str) -> bool {
        self.entries.iter().any(|entry| entry.id == id) && !self.parents.contains_key(id)
    }

    pub fn open(&mut self, id: Option<&str>) {
        if let Some(id) = id.filter(|id| self.is_root(id) && !self.open.iter().any(|open| open == id)) {
            self.open.push(id.to_owned());
            self.ranged.insert(id.to_owned());
        }
    }

    pub fn close(&mut self, id: Option<&str>) {
        self.open.retain(|open| Some(open.as_str()) != id);
    }

    pub fn marks(&self) -> impl Iterator<Item = Mark> + '_ {
        self.open.iter().map(|id| Mark::new("comment", attrs([("commentId", Value::from(comment_id(id)))])))
    }

    pub fn refer(&mut self, id: Option<&str>, out: &mut [Inline]) {
        let Some(id) = id.filter(|id| self.is_root(id) && !self.ranged.contains(*id)) else { return };
        let Some(inline) = out.iter_mut().rev().find(|inline| matches!(inline.piece, Piece::Text(_))) else { return };
        inline.marks.push(Mark::new("comment", attrs([("commentId", Value::from(comment_id(id)))])));
        self.ranged.insert(id.to_owned());
    }

    fn root_of<'a>(&'a self, id: &'a str) -> &'a str {
        let mut current = id;
        for _ in 0..self.entries.len() {
            match self.parents.get(current) {
                Some(parent) => current = parent,
                None => break,
            }
        }
        current
    }

    fn item(&self, entry: &Comment) -> Value {
        let base = |entry: &Comment| attrs([("id", Value::from(comment_id(&entry.id))), ("author", Value::from(entry.author.as_str())), ("text", Value::from(entry.text.as_str())), ("createdAt", Value::from(entry.created))]);
        let replies: Vec<Value> = self.entries.iter().filter(|reply| reply.id != entry.id && self.root_of(&reply.id) == entry.id).map(|reply| Value::Object(base(reply))).collect();
        let mut item = base(entry);
        item.insert("resolved".to_owned(), Value::from(self.resolved.contains(&entry.id)));
        if !replies.is_empty() {
            item.insert("replies".to_owned(), Value::Array(replies));
        }
        Value::Object(item)
    }

    pub fn to_json(&self) -> Vec<Value> {
        self.entries.iter().filter(|entry| self.ranged.contains(&entry.id)).map(|entry| self.item(entry)).collect()
    }
}
