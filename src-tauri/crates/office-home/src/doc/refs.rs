use super::page::settings;
use super::refforms::fresh_id;
use crate::app::App;
use crate::Act;
use office_doc::{AtomKind, Clip, Document, Kind, Position, Selection};
use serde_json::{json, Value};

const DEEPEST_LEVEL: u8 = 3;

impl App {
    pub(super) fn doc_refs_act(&self, act: Act, value: &str) -> bool {
        match act {
            Act::DocAdd => self.add_to_doc(value),
            Act::DocForm => self.ask_doc_form(value),
            Act::DocSource => self.source_tool(value),
            Act::DocRefs => self.change_refs(value),
            Act::DocGo => self.go_to_note(value),
            _ => return false,
        }
        true
    }

    pub(super) fn sources(&self) -> Vec<Value> {
        let page = self.with_writing(|writing| writing.document.page().json("sources")).flatten();
        page.and_then(|sources| sources.as_array().cloned()).unwrap_or_default()
    }

    fn add_to_doc(&self, value: &str) {
        let (name, rest) = value.split_once('|').unwrap_or((value, "{}"));
        if name == "text" {
            return self.change_doc(|document| document.type_text(rest));
        }
        let Ok(mut attrs) = serde_json::from_str::<Value>(rest) else { return };
        if name == "content" {
            return self.put_content(&attrs);
        }
        if name == AtomKind::DocField.name() {
            attrs["fid"] = json!(fresh_id("f"));
        }
        if let Some(kind) = AtomKind::parse(name) {
            self.change_doc(|document| document.insert_atom(kind, &attrs));
        } else if let Some(kind) = Kind::parse(name) {
            self.change_doc(|document| document.insert_leaf(kind, &attrs));
        }
    }

    pub(super) fn put_content(&self, content: &Value) {
        if let Some(clip) = Clip::from_json(content) {
            self.change_doc(|document| document.paste(&clip));
        }
    }

    fn change_refs(&self, value: &str) {
        match value {
            "no-contents" => {
                if self.with_writing(|writing| writing.document.has(Kind::Contents)) == Some(true) {
                    self.change_doc(|document| document.remove_all(Kind::Contents));
                } else {
                    self.fail("Tài liệu chưa có mục lục tự động");
                }
            }
            "captions" => self.change_doc(Document::renumber_captions),
            "notes-end" => self.change_doc(|document| document.convert_notes(Some("end"))),
            "notes-foot" => self.change_doc(|document| document.convert_notes(Some("foot"))),
            "notes-swap" => self.change_doc(|document| document.convert_notes(None)),
            "level-none" => self.change_doc(|document| document.set_paragraphs(&settings("tocHide=true", |_| Value::Null))),
            _ => {
                let level = value.strip_prefix("level-").and_then(|level| level.parse::<u8>().ok()).filter(|level| (1..=DEEPEST_LEVEL).contains(level));
                if let Some(level) = level {
                    self.change_doc(|document| {
                        document.as_one(|document| {
                            document.set_block_style(&office_doc::BlockStyle::Heading(level));
                            document.set_paragraphs(&settings("tocHide=false", |_| Value::Null));
                        });
                    });
                }
            }
        }
    }

    pub(super) fn go_to_place(&self, place: Position) {
        self.look_at_doc(|writing, fonts| {
            writing.document.select(Selection::caret(place));
            writing.view.reveal(&writing.document, fonts);
        });
    }

    fn go_to_note(&self, value: &str) {
        let (end, next) = (value.starts_with("end"), value.ends_with("next"));
        let found = self.with_writing(|writing| {
            let notes: Vec<Position> = writing.document.atoms(AtomKind::Note).into_iter().filter(|(_, atom)| atom.is_end_note() == end).map(|(at, _)| at).collect();
            let head = &writing.document.selection().head;
            let other = if next { notes.iter().find(|at| *at > head).or(notes.first()) } else { notes.iter().rev().find(|at| *at < head).or(notes.last()) };
            other.cloned()
        });
        match found.flatten() {
            Some(place) => self.go_to_place(place),
            None => self.fail(if end { "Chưa có chú thích cuối tài liệu" } else { "Chưa có chú thích cuối trang" }),
        }
    }
}
