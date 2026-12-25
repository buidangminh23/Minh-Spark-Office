use crate::atom::{Atom, AtomKind};
use crate::document::Document;
use crate::inline::{Inline, Picture, Piece, Run};
use crate::ledger::Labels;
use crate::listflow::title_of;
use crate::marks::{MarkKind, Marks};
use crate::node::{Body, Kind, Node};
use crate::tree::Path;
use crate::fields::Fields;
use crate::view::View;
use crate::wordshape::{Scene, Shape};
use office_paint::Fonts;
use std::sync::Arc;

const LEADERS: [(&str, &str); 3] = [("dashes", "--------"), ("underline", "________"), ("none", "   ")];
const DOTS: &str = "........";
pub(crate) const LEVEL_STEP: &str = "    ";

#[derive(Clone, Copy, Debug, Default)]
pub struct Reading {
    pub keeps_notes: bool,
    pub keeps_math: bool,
    pub draws: bool,
}

impl Reading {
    pub const RICH: Self = Self { keeps_notes: true, keeps_math: false, draws: true };
    pub const FULL: Self = Self { keeps_math: true, ..Self::RICH };
}

pub struct Flat {
    pub blocks: Vec<Arc<Node>>,
    pub notes: Vec<String>,
}

struct Flattener<'a> {
    labels: &'a Labels,
    reading: Reading,
    path: Path,
    notes: Vec<String>,
}

fn bold() -> Marks {
    Marks::default().with(MarkKind::Bold, None)
}

fn line(text: &str, marks: Marks) -> Arc<Node> {
    Node::text(Kind::Paragraph, Inline::plain(text, marks))
}

fn video(node: &Node) -> Arc<Node> {
    let address = node.word("url").unwrap_or_default();
    line(&address, Marks::default().with(MarkKind::Link, Some(Arc::new(Fields::from([("href", address.as_str().into())])))))
}

fn is_blank(node: &Node) -> bool {
    node.inline().is_none_or(|inline| inline.text.trim().is_empty()) && node.children().iter().all(|child| is_blank(child))
}

fn drawing(node: &Node) -> Vec<Arc<Node>> {
    let Some(scene) = Shape::of(node).and_then(|shape| Scene::of(&shape)) else { return Vec::new() };
    let picture = |(source, width, height): (&str, f32, f32)| Arc::new(Picture { attrs: Fields::from([("src", source.into()), ("width", width.into()), ("height", height.into())]) });
    let drawn = scene.art.iter().filter_map(|sketch| Some(picture((sketch.picture.source()?, sketch.area.width, sketch.area.height))));
    drawn.map(|picture| Node::text(Kind::Paragraph, Inline::image(picture))).collect()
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
            AtomKind::Equation if atom.word("latex").trim().is_empty() => String::new(),
            AtomKind::Equation => format!("${}$", atom.word("latex")),
            AtomKind::Citation | AtomKind::CrossRef | AtomKind::DocField => self.labels.word(&self.path, offset).to_owned(),
            _ => atom.label(),
        }
    }

    fn atom(&mut self, atom: &Arc<Atom>, run: &Run, offset: usize) -> Inline {
        if self.reading.keeps_notes && atom.kind == AtomKind::Note {
            return Inline::atom(atom.clone(), run.marks.clone());
        }
        if let Some(picture) = atom.picture.as_ref().filter(|_| self.reading.draws) {
            return Inline::image(picture.clone());
        }
        let marks = if atom.kind == AtomKind::Note { run.marks.with(MarkKind::Superscript, None) } else { run.marks.clone() };
        if atom.kind != AtomKind::Equation {
            return Inline::plain(&self.words(atom, offset), marks);
        }
        let mut made = if self.reading.keeps_math { Inline::atom(atom.clone(), marks.clone()) } else { Inline::plain(&self.words(atom, offset), marks.clone()) };
        let number = self.labels.word(&self.path, offset);
        if !number.is_empty() {
            made.append(Inline::plain(&format!(" {number}"), marks));
        }
        made
    }

    fn inline(&mut self, inline: &Inline) -> Inline {
        let mut flat = Inline::default();
        for (range, run) in inline.ranges().filter(|(_, run)| !run.marks.has(MarkKind::Deletion)) {
            match &run.piece {
                Piece::Atom(atom) => flat.append(self.atom(atom, run, range.start)),
                Piece::Image(picture) if picture.attrs.flag("hidden") => {}
                _ => flat.append(inline.slice(range)),
            }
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
        match node.kind {
            _ if node.flag("hidden") => return Vec::new(),
            Kind::EndNotes if self.reading.keeps_notes => return Vec::new(),
            Kind::Video => return vec![video(node)],
            kind if kind.is_generated() => return self.list(node),
            Kind::TextBox if self.reading.draws && is_blank(node) => return drawing(node),
            _ => {}
        }
        let body = match &node.body {
            Body::Leaf => return vec![node.clone()],
            Body::Text(inline) => {
                let label = node.word("numberLabel").filter(|label| node.kind == Kind::Heading && !label.is_empty());
                let mut flat = label.map_or_else(Inline::default, |label| Inline::plain(&format!("{label} "), Marks::default()));
                flat.append(self.inline(inline));
                Body::Text(flat)
            }
            Body::Blocks(children) if node.kind == Kind::ShapeGroup => {
                let mut drawn = if self.reading.draws { drawing(node) } else { Vec::new() };
                drawn.extend(self.children(children));
                return drawn;
            }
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

pub fn flatten(document: &Document, fonts: &mut Fonts, title: &str, reading: Reading) -> Flat {
    let view = View::new(document, fonts, title);
    let mut flat = Flat { blocks: Vec::new(), notes: Vec::new() };
    for (node, slot) in document.blocks().iter().zip(&view.slots) {
        let mut flattener = Flattener { labels: &slot.labels, reading, path: Path::new(), notes: std::mem::take(&mut flat.notes) };
        flat.blocks.extend(flattener.node(node));
        flat.notes = flattener.notes;
    }
    flat
}
