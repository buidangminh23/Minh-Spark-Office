use crate::atom::{Atom, AtomKind};
use crate::node::{Kind, Node};
use crate::tree::Path;
use crate::units::{Unit, UnitBody};
use std::sync::Arc;

pub enum What {
    Atom(Arc<Atom>),
    Heading(u8),
    Caption(String),
    List(Arc<Node>),
}

pub struct Notable {
    pub path: Path,
    pub offset: usize,
    pub what: What,
    pub words: String,
    pub at: (usize, usize),
    pub height: f32,
}

impl Notable {
    fn new(path: &[usize], offset: usize, what: What, words: String) -> Self {
        Self { path: path.to_vec(), offset, what, words, at: (0, 0), height: 0.0 }
    }

    pub fn atom(&self) -> Option<&Arc<Atom>> {
        match &self.what {
            What::Atom(atom) => Some(atom),
            _ => None,
        }
    }

    pub fn foot_note(&self) -> Option<&Arc<Atom>> {
        self.atom().filter(|atom| atom.kind == AtomKind::Note && !atom.is_end_note())
    }

    pub fn settle(&mut self, units: &[Unit]) {
        let holds = |unit: &Unit| if matches!(unit.body, UnitBody::Row(_)) { self.path.starts_with(&unit.path) } else { unit.path == self.path };
        let index = units.iter().position(holds).unwrap_or(0);
        let line = units.get(index).and_then(Unit::text).and_then(|text| {
            let caret = text.caret(self.offset, false)?;
            Some(text.line_at(caret.y + caret.height / 2.0))
        });
        self.at = (index, line.unwrap_or(0));
    }
}

fn walk(node: &Arc<Node>, path: &mut Path, found: &mut Vec<Notable>) {
    if let Some(inline) = node.inline() {
        if node.kind == Kind::Heading && !node.flag("tocHide") {
            found.push(Notable::new(path, 0, What::Heading(node.level()), inline.words()));
        }
        if let Some(kind) = node.word("captionKind") {
            found.push(Notable::new(path, 0, What::Caption(kind), inline.words()));
        }
        for (range, atom) in inline.atoms() {
            let words = if atom.kind == AtomKind::Bookmark { inline.words() } else { String::new() };
            found.push(Notable::new(path, range.start, What::Atom(atom.clone()), words));
        }
    }
    if node.kind.is_generated() {
        found.push(Notable::new(path, 0, What::List(node.clone()), String::new()));
    }
    for (index, child) in node.children().iter().enumerate() {
        path.push(index);
        walk(child, path, found);
        path.pop();
    }
}

pub fn gather(node: &Arc<Node>) -> Vec<Notable> {
    let mut found = Vec::new();
    walk(node, &mut Path::new(), &mut found);
    found
}
