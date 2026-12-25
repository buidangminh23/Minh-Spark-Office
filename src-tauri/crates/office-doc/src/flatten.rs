use crate::atom::{Atom, AtomKind};
use crate::document::Document;
use crate::inline::{Inline, Piece};
use crate::ledger::Labels;
use crate::listflow::title_of;
use crate::marks::{MarkKind, Marks};
use crate::node::{Body, Kind, Node};
use crate::tree::Path;
use crate::view::View;
use office_paint::Fonts;
use std::sync::Arc;

const LEADERS: [(&str, &str); 3] = [("dashes", "--------"), ("underline", "________"), ("none", "   ")];
const DOTS: &str = "........";
pub(crate) const LEVEL_STEP: &str = "    ";

pub struct Flat {
    pub blocks: Vec<Arc<Node>>,
    pub notes: Vec<String>,
}

struct Flattener<'a> {
    labels: &'a Labels,
    path: Path,
    notes: Vec<String>,
}

fn bold() -> Marks {
    Marks::default().with(MarkKind::Bold, None)
}

fn line(text: &str, marks: Marks) -> Arc<Node> {
    Node::text(Kind::Paragraph, Inline::plain(text, marks))
}

impl Flattener<'_> {
    fn note(&mut self, atom: &Atom) -> String {
        self.notes.push(atom.word("text"));
        format!("[{}]", self.notes.len())
    }

    fn words(&mut self, atom: &Atom, offset: usize) -> String {
        match atom.kind {
            AtomKind::Note => self.note(atom),
            AtomKind::Bookmark | AtomKind::IndexEntry | AtomKind::AuthorityEntry => String::new(),
            AtomKind::Citation | AtomKind::CrossRef | AtomKind::DocField => self.labels.word(&self.path, offset).to_owned(),
            _ => atom.label(),
        }
    }

    fn inline(&mut self, inline: &Inline) -> Inline {
        let mut flat = Inline::default();
        for (range, run) in inline.ranges() {
            let Piece::Atom(atom) = &run.piece else {
                flat.append(inline.slice(range));
                continue;
            };
            let words = self.words(atom, range.start);
            let marks = if atom.kind == AtomKind::Note { run.marks.with(MarkKind::Superscript, None) } else { run.marks.clone() };
            flat.append(Inline::plain(&words, marks));
        }
        flat
    }

    fn list(&self, node: &Node) -> Vec<Arc<Node>> {
        let kind = node.word("leader").unwrap_or_default();
        let leader = LEADERS.iter().find(|entry| entry.0 == kind).map_or(DOTS, |entry| entry.1);
        let grouped = matches!(node.kind, Kind::Contents | Kind::Authorities);
        let title = title_of(node).map(|title| line(&title, bold()));
        let rows = self.labels.lines(&self.path).iter().map(|row| {
            let page = row.page.as_ref().map_or_else(String::new, |page| format!(" {leader} {page}"));
            let step = LEVEL_STEP.repeat(usize::from(row.level.max(1) - 1));
            line(&format!("{step}{}{page}", row.text), if grouped && row.level == 1 { bold() } else { Marks::default() })
        });
        title.into_iter().chain(rows).collect()
    }

    fn node(&mut self, node: &Arc<Node>) -> Vec<Arc<Node>> {
        if node.kind.is_generated() {
            return self.list(node);
        }
        let body = match &node.body {
            Body::Leaf => return vec![node.clone()],
            Body::Text(inline) => {
                let label = node.word("numberLabel").filter(|label| node.kind == Kind::Heading && !label.is_empty());
                let mut flat = label.map_or_else(Inline::default, |label| Inline::plain(&format!("{label} "), Marks::default()));
                flat.append(self.inline(inline));
                Body::Text(flat)
            }
            Body::Blocks(children) if node.kind == Kind::ShapeGroup => return self.children(children),
            Body::Blocks(children) => Body::Blocks(self.children(children)),
        };
        vec![Arc::new(Node { body, ..Node::clone(node) })]
    }

    fn children(&mut self, children: &[Arc<Node>]) -> Vec<Arc<Node>> {
        let mut flat = Vec::with_capacity(children.len());
        for (index, child) in children.iter().enumerate() {
            self.path.push(index);
            flat.extend(self.node(child));
            self.path.pop();
        }
        flat
    }
}

pub fn flatten(document: &Document, fonts: &mut Fonts, title: &str) -> Flat {
    let view = View::new(document, fonts, title);
    let mut flat = Flat { blocks: Vec::new(), notes: Vec::new() };
    for (node, slot) in document.blocks().iter().zip(&view.slots) {
        let mut flattener = Flattener { labels: &slot.labels, path: Path::new(), notes: std::mem::take(&mut flat.notes) };
        flat.blocks.extend(flattener.node(node));
        flat.notes = flattener.notes;
    }
    flat
}
