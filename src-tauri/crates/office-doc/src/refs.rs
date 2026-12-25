use crate::atom::{Atom, AtomKind};
use crate::document::{Document, Selection, StepKind};
use crate::fields::Fields;
use crate::find::Query;
use crate::inline::Inline;
use crate::ledger::note_label;
use crate::marks::{MarkKind, Marks};
use crate::node::{Body, Kind, Node};
use crate::tree::{self, Position};
use serde_json::Value as Json;
use std::sync::Arc;

const UPPER: &str = "upper-";

pub struct Caption {
    pub kind: String,
    pub format: String,
    pub text: String,
    pub below: bool,
    pub named: bool,
}

pub struct Landmark {
    pub label: String,
    pub kind: Option<String>,
    pub at: Position,
    pub bookmark: Option<String>,
}

fn caption_label(number: usize, format: &str) -> String {
    match format.strip_prefix(UPPER) {
        Some(rest) => note_label(number, &format!("lower-{rest}")).to_uppercase(),
        None => note_label(number, format),
    }
}

fn number_in(text: &str) -> Option<std::ops::Range<usize>> {
    text.match_indices(':').find_map(|(colon, _)| {
        let start = text[..colon].char_indices().rev().take_while(|(_, letter)| letter.is_alphanumeric()).last()?.0;
        Some(start..colon)
    })
}

impl Document {
    pub fn atoms(&self, wanted: AtomKind) -> Vec<(Position, Arc<Atom>)> {
        let mut found = Vec::new();
        for (path, node) in tree::leaves(&self.blocks, &tree::edge_of(&self.blocks, true).unwrap_or_default(), &[usize::MAX]) {
            let Some(inline) = node.inline() else { continue };
            found.extend(inline.atoms().filter(|(_, atom)| atom.kind == wanted).map(|(range, atom)| (Position::new(path.clone(), range.start), atom.clone())));
        }
        found
    }

    pub fn atom_at(&self, at: &Position) -> Option<Arc<Atom>> {
        let inline = tree::node_at(&self.blocks, &at.path)?.inline()?;
        let atom = inline.atoms().find(|(range, _)| range.start == at.offset).map(|(_, atom)| atom.clone());
        atom
    }

    pub fn insert_atom(&mut self, kind: AtomKind, attrs: &Json) {
        if self.in_code() {
            return;
        }
        let marks = self.typing_marks();
        let spaced = matches!(kind, AtomKind::Chip | AtomKind::File | AtomKind::Sign);
        let marker = matches!(kind, AtomKind::IndexEntry | AtomKind::AuthorityEntry | AtomKind::Note);
        self.transact(StepKind::Other, |document| {
            if marker {
                let end = document.selection.ordered().1.clone();
                document.select(Selection::caret(end));
            } else {
                document.delete_selection();
            }
            let mut inline = Inline::atom(Arc::new(Atom::of(kind, attrs)), if marker { Marks::default() } else { marks.clone() });
            if spaced {
                inline.append(Inline::plain(" ", marks));
            }
            document.insert_inline(inline);
        });
    }

    pub fn change_atom(&mut self, at: &Position, changes: &Json) {
        let Some(atom) = self.atom_at(at) else { return };
        let next = Arc::new(atom.with(changes));
        self.put_atom(at, next);
    }

    fn put_atom(&mut self, at: &Position, atom: Arc<Atom>) {
        self.transact(StepKind::Other, |document| {
            document.edit_leaf(&at.path, |node| {
                if let Some(inline) = node.inline_mut() {
                    inline.change_atom(at.offset, atom);
                }
            });
        });
    }

    pub fn has(&self, kind: Kind) -> bool {
        fn inside(node: &Node, kind: Kind) -> bool {
            node.kind == kind || node.children().iter().any(|child| inside(child, kind))
        }
        self.blocks.iter().any(|node| inside(node, kind))
    }

    pub fn insert_leaf(&mut self, kind: Kind, attrs: &Json) {
        self.transact(StepKind::Other, |document| document.insert_block(Node::leaf(kind).with(Atom::fields(attrs))));
    }

    pub fn remove_all(&mut self, kind: Kind) {
        self.transact(StepKind::Other, |document| {
            for slot in (0..document.blocks.len()).rev().filter(|slot| document.blocks[*slot].kind == kind).collect::<Vec<_>>() {
                document.rework(slot..slot + 1, |blocks| blocks.clear());
            }
            if document.blocks.is_empty() {
                document.rework(0..0, |blocks| blocks.push(Node::paragraph()));
            }
            document.select(document.selection.clone());
        });
    }

    pub fn insert_note(&mut self, text: &str, end: bool) {
        self.as_one(|document| {
            document.insert_atom(AtomKind::Note, &serde_json::json!({ "text": text, "kind": if end { "end" } else { "foot" } }));
            if end {
                document.need_end_list();
            }
        });
    }

    fn need_end_list(&mut self) {
        if !self.has(Kind::EndNotes) {
            let end = self.blocks.len();
            self.transact(StepKind::Other, |document| document.rework(end..end, |blocks| blocks.push(Node::leaf(Kind::EndNotes))));
        }
    }

    pub fn convert_notes(&mut self, to: Option<&str>) {
        self.as_one(|document| {
            for (at, atom) in document.atoms(AtomKind::Note) {
                let now = if atom.is_end_note() { "end" } else { "foot" };
                let next = to.unwrap_or(if atom.is_end_note() { "foot" } else { "end" });
                if next != now {
                    document.change_atom(&at, &serde_json::json!({ "kind": next }));
                }
            }
            if document.atoms(AtomKind::Note).iter().any(|(_, atom)| atom.is_end_note()) {
                document.need_end_list();
            }
        });
    }

    pub fn mark_all(&mut self, text: &str, kind: AtomKind, attrs: &Json) -> usize {
        let found = self.find(&Query { text: text.to_owned(), match_accents: true, ..Query::default() });
        self.as_one(|document| {
            for hit in found.iter().rev() {
                document.transact(StepKind::Other, |document| {
                    document.edit_leaf(&hit.head.path, |node| {
                        if let Some(inline) = node.inline_mut() {
                            inline.insert(hit.head.offset, Inline::atom(Arc::new(Atom::of(kind, attrs)), Marks::default()));
                        }
                    });
                });
            }
        });
        found.len()
    }

    pub fn insert_caption(&mut self, caption: &Caption) {
        let slot = self.selection.head.path[0];
        let at = if caption.below { slot + 1 } else { slot };
        let both = Marks::default().with(MarkKind::Bold, None).with(MarkKind::Italic, None);
        let head = if caption.named { format!("{} 1: ", caption.kind) } else { "1: ".to_owned() };
        let mut inline = Inline::plain(&head, both);
        inline.append(Inline::plain(&caption.text, Marks::default().with(MarkKind::Italic, None)));
        let attrs = Fields::from([("textAlign", "center".into()), ("captionKind", caption.kind.clone().into()), ("captionFormat", caption.format.clone().into())]);
        self.as_one(|document| {
            document.transact(StepKind::Other, |document| {
                document.rework(at..at, |blocks| blocks.push(Node::text(Kind::Paragraph, inline).with(attrs)));
            });
            document.renumber_captions();
            document.select(Selection::caret(document.end_of(&[at])));
        });
    }

    pub fn renumber_captions(&mut self) {
        let mut counts = std::collections::HashMap::<String, usize>::new();
        let mut changes = Vec::new();
        for (path, node) in tree::leaves(&self.blocks, &tree::edge_of(&self.blocks, true).unwrap_or_default(), &[usize::MAX]) {
            let (Some(kind), Some(inline)) = (node.word("captionKind"), node.inline()) else { continue };
            let count = counts.entry(kind).or_default();
            *count += 1;
            let label = caption_label(*count, &node.word("captionFormat").unwrap_or_default());
            let first = inline.ranges().next().map_or(0..0, |(range, _)| range);
            if let Some(range) = number_in(&inline.text[first]).filter(|range| inline.text[range.clone()] != label) {
                changes.push((path, range, label));
            }
        }
        self.transact(StepKind::Other, |document| {
            for (path, range, label) in changes {
                document.edit_leaf(&path, |node| {
                    let Some(inline) = node.inline_mut() else { return };
                    let marks = inline.marks_at(range.start + 1);
                    inline.remove(range.clone());
                    inline.insert(range.start, Inline::plain(&label, marks));
                });
            }
        });
    }

    pub fn landmarks(&self) -> Vec<Landmark> {
        let mut found = Vec::new();
        for (path, node) in tree::leaves(&self.blocks, &tree::edge_of(&self.blocks, true).unwrap_or_default(), &[usize::MAX]) {
            let Body::Text(inline) = &node.body else { continue };
            let words = inline.words();
            let caption = node.word("captionKind");
            let named = inline.atoms().filter(|(_, atom)| atom.kind == AtomKind::Bookmark).map(|(range, atom)| (range.start, atom.word("name")));
            let place = |offset| Position::new(path.clone(), offset);
            if caption.is_some() || (node.kind == Kind::Heading && !words.trim().is_empty()) {
                let kind = caption.or_else(|| Some("Tiêu đề".to_owned()));
                found.push(Landmark { label: words, kind, at: place(0), bookmark: named.last().map(|mark| mark.1) });
            } else {
                found.extend(named.map(|(offset, name)| Landmark { label: name.clone(), kind: None, at: place(offset), bookmark: Some(name) }));
            }
        }
        found
    }

    pub fn refer_to(&mut self, at: &Position, name: &str, (known, show): (bool, &str)) {
        self.as_one(|document| {
            if !known {
                let mark = Atom::new(AtomKind::Bookmark, Fields::from([("name", name.into())]));
                let own = document.selection.clone();
                document.transact(StepKind::Other, |document| {
                    document.edit_leaf(&at.path, |node| {
                        if let Some(inline) = node.inline_mut() {
                            inline.insert(at.offset, Inline::atom(Arc::new(mark), Marks::default()));
                        }
                    });
                });
                let shifted = |mut place: Position| {
                    if place.path == at.path && place.offset >= at.offset {
                        place.offset += crate::atomart::ATOM_LEN;
                    }
                    place
                };
                document.select(Selection { anchor: shifted(own.anchor), head: shifted(own.head) });
            }
            document.insert_atom(AtomKind::CrossRef, &serde_json::json!({ "target": name, "show": show }));
        });
    }
}
