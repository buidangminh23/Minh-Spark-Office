use crate::document::{Change, Document, Selection, StepKind, COMMENTS};
use crate::fields::Fields;
use crate::marks::{Mark, MarkKind, Marks};
use crate::node::Kind;
use crate::track::now;
use crate::tree::{self, Position};
use serde_json::{json, Value as Json};
use std::sync::Arc;

const LONGEST_QUOTE: usize = 200;

#[derive(Clone, Debug, PartialEq)]
pub struct Reply {
    pub author: String,
    pub text: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Comment {
    pub id: String,
    pub author: String,
    pub text: String,
    pub created: f64,
    pub resolved: bool,
    pub quote: String,
    pub replies: Vec<Reply>,
}

fn read(fields: &Fields) -> Comment {
    let word = |key: &str| fields.text(key).unwrap_or_default();
    let reply = |reply: &Json| Reply { author: reply["author"].as_str().unwrap_or_default().to_owned(), text: reply["text"].as_str().unwrap_or_default().to_owned() };
    let replies = fields.json("replies").and_then(|replies| replies.as_array().map(|replies| replies.iter().map(reply).collect()));
    Comment { id: word("id"), author: word("author"), text: word("text"), created: fields.number("createdAt").unwrap_or(0.0), resolved: fields.flag("resolved"), quote: word("quote"), replies: replies.unwrap_or_default() }
}

fn id_of(mark: &Mark) -> Option<String> {
    mark.attrs.as_ref()?.text("commentId").filter(|_| mark.kind == MarkKind::Comment)
}

fn commented(marks: &Marks, id: &str) -> Marks {
    let mut marks: Vec<Mark> = marks.iter().cloned().collect();
    let at = marks.iter().position(|mark| mark.kind > MarkKind::Comment).unwrap_or(marks.len());
    marks.insert(at, Mark { kind: MarkKind::Comment, attrs: Some(Arc::new(Fields::from([("commentId", id.into())]))), rest: None });
    marks.into()
}

impl Document {
    fn notes(&self) -> Vec<Fields> {
        self.file_part(COMMENTS).and_then(|raw| serde_json::from_str(raw).ok()).unwrap_or_default()
    }

    fn put_notes(&mut self, notes: &[Fields]) {
        let item = |note: &Fields| format!("{{{}}}", note.iter().map(|(key, raw)| format!("{}:{raw}", Json::from(key))).collect::<Vec<_>>().join(","));
        let raw = format!("[{}]", notes.iter().map(item).collect::<Vec<_>>().join(","));
        self.record(Change::Comments(Some(raw)));
    }

    pub fn comments(&self) -> Vec<Comment> {
        self.notes().iter().map(read).collect()
    }

    pub(crate) fn fresh_id(&self, prefix: &str) -> String {
        format!("{prefix}{:x}{:x}", now(), self.revision())
    }

    pub fn add_comment(&mut self, author: &str, text: &str) -> String {
        let id = self.fresh_id("c");
        let quote: String = self.selected_text().replace('\n', " ").chars().take(LONGEST_QUOTE).collect();
        let mut note = Fields::from([("id", id.as_str().into()), ("author", author.into()), ("text", text.into()), ("createdAt", now().into()), ("resolved", false.into())]);
        if !self.selection.is_empty() {
            note.set("quote", &quote.into());
        }
        note.set("replies", &json!([]));
        self.past_guard(|document| {
            document.mark_ranges(|marks| commented(marks, &id));
            let notes: Vec<Fields> = std::iter::once(note).chain(document.notes()).collect();
            document.put_notes(&notes);
        });
        id
    }

    fn mark_ranges(&mut self, change: impl Fn(&Marks) -> Marks) {
        for (path, range) in self.covered_ranges().into_iter().filter(|(_, range)| !range.is_empty()) {
            self.edit_leaf(&path, |node| {
                let can_hold = node.kind != Kind::CodeBlock;
                if let Some(inline) = node.inline_mut().filter(|_| can_hold) {
                    inline.restyle(range, &change);
                }
            });
        }
    }

    fn change_comment(&mut self, id: &str, change: impl FnOnce(&mut Fields)) {
        let mut notes = self.notes();
        let Some(note) = notes.iter_mut().find(|note| note.text("id").as_deref() == Some(id)) else { return };
        change(note);
        self.past_guard(|document| document.put_notes(&notes));
    }

    pub fn resolve_comment(&mut self, id: &str, resolved: bool) {
        self.change_comment(id, |note| note.set("resolved", &resolved.into()));
    }

    pub fn reply_comment(&mut self, id: &str, author: &str, text: &str) {
        let reply = json!({"id": self.fresh_id("r"), "author": author, "text": text, "createdAt": now()});
        self.change_comment(id, |note| {
            let mut replies = note.json("replies").and_then(|replies| replies.as_array().cloned()).unwrap_or_default();
            replies.push(reply);
            note.set("replies", &Json::Array(replies));
        });
    }

    pub fn remove_comments(&mut self, ids: &[String]) {
        let gone = |id: Option<String>| id.is_some_and(|id| ids.contains(&id));
        let start = tree::edge_of(&self.blocks, true).unwrap_or_default();
        let touched = |inline: &crate::Inline| inline.runs.iter().any(|run| run.marks.iter().any(|mark| gone(id_of(mark))));
        let paths: Vec<tree::Path> = tree::leaves(&self.blocks, &start, &[usize::MAX]).filter(|(_, node)| node.inline().is_some_and(touched)).map(|leaf| leaf.0).collect();
        let notes: Vec<Fields> = self.notes().into_iter().filter(|note| !gone(note.text("id"))).collect();
        self.past_guard(|document| {
            for path in &paths {
                document.edit_leaf(path, |node| {
                    if let Some(inline) = node.inline_mut() {
                        inline.restyle(0..inline.len(), |marks| marks.iter().filter(|mark| !gone(id_of(mark))).cloned().collect::<Vec<_>>().into());
                    }
                });
            }
            document.put_notes(&notes);
        });
    }

    pub fn comment_places(&self) -> Vec<(String, Selection)> {
        let mut found: Vec<(String, Selection)> = Vec::new();
        let start = tree::edge_of(&self.blocks, true).unwrap_or_default();
        for (path, node) in tree::leaves(&self.blocks, &start, &[usize::MAX]) {
            for (range, run) in node.inline().into_iter().flat_map(|inline| inline.ranges()) {
                for id in run.marks.iter().filter_map(id_of) {
                    let end = Position::new(path.clone(), range.end);
                    match found.iter_mut().find(|place| place.0 == id) {
                        Some(place) => place.1.head = end,
                        None => found.push((id, Selection { anchor: Position::new(path.clone(), range.start), head: end })),
                    }
                }
            }
        }
        found
    }

    pub fn comment_here(&self) -> Option<String> {
        let head = &self.selection.ordered().0;
        self.comment_places().into_iter().find(|(_, place)| place.anchor <= **head && **head <= place.head).map(|place| place.0)
    }

    fn past_guard(&mut self, work: impl FnOnce(&mut Self)) {
        let held = std::mem::replace(&mut self.unguarded, true);
        self.transact(StepKind::Other, work);
        self.unguarded = held;
    }

    pub fn lock_paragraphs(&mut self, author: Option<&str>, all: bool) -> usize {
        let start = tree::edge_of(&self.blocks, true).unwrap_or_default();
        let paths: Vec<tree::Path> = if all { tree::leaves(&self.blocks, &start, &[usize::MAX]).map(|leaf| leaf.0).collect() } else { self.covered_leaves().into_iter().map(|leaf| leaf.0).collect() };
        let changes = |path: &tree::Path| tree::node_at(&self.blocks, path).is_some_and(|node| crate::track::has_break(node) && node.word("locked").is_some() != author.is_some());
        let paths: Vec<tree::Path> = paths.into_iter().filter(changes).collect();
        self.past_guard(|document| {
            for path in &paths {
                document.edit_leaf(path, |node| node.set("locked", &author.map_or(Json::Null, Json::from)));
            }
        });
        self.forget();
        paths.len()
    }
}
