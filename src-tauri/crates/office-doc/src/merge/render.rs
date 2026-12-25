use super::address::{address_lines, greeting_line, Address, Greeting};
use super::condition::Condition;
use super::mail::filled;
use super::recipients::Recipients;
use super::word;
use crate::atom::{Atom, AtomKind};
use crate::inline::{Inline, Piece, Run, OBJECT};
use crate::marks::Marks;
use crate::node::{Blocks, Body, Node};
use serde_json::{json, Value as Json};
use std::collections::HashMap;
use std::sync::Arc;

pub type Answers = HashMap<String, String>;

pub struct Merging<'a> {
    pub list: &'a Recipients,
    pub active: &'a [usize],
    pub answers: &'a Answers,
    pub sequence: usize,
    pub position: usize,
    pub skipped: bool,
}

pub fn options_of(atom: &Atom) -> Json {
    serde_json::from_str(&atom.word("options")).ok().filter(Json::is_object).unwrap_or_else(|| json!({}))
}

pub fn is_merge(atom: &Atom) -> bool {
    matches!(atom.kind, AtomKind::MergeField | AtomKind::MergeBlock)
}

fn has_merge(node: &Node) -> bool {
    match &node.body {
        Body::Text(inline) => inline.atoms().any(|(_, atom)| is_merge(atom)),
        Body::Blocks(children) => children.iter().any(|child| has_merge(child)),
        Body::Leaf => false,
    }
}

fn worded(text: &str, marks: &Marks) -> Inline {
    let mut inline = Inline::default();
    for (index, line) in text.split('\n').enumerate() {
        if index > 0 {
            inline.append(Inline::line_break(Marks::default()));
        }
        inline.append(Inline::plain(&line.replace(['\r', OBJECT], ""), marks.clone()));
    }
    inline
}

impl Merging<'_> {
    fn row(&self) -> Option<usize> {
        self.active.get(self.position).copied()
    }

    fn step(&mut self, options: &Json, skips: bool) {
        if self.row().is_some() && Condition::read(options).holds(self.list, self.row()) {
            if skips { self.skipped = true } else { self.position += 1 }
        }
    }

    fn block(&mut self, kind: &str, options: &Json) -> String {
        let (list, row) = (self.list, self.row());
        match kind {
            "address" => row.map(|row| address_lines(list, row, &Address::read(options)).join("\n")).unwrap_or_default(),
            "greeting" => row.map(|row| greeting_line(list, row, &Greeting::read(options))).unwrap_or_default(),
            "recnum" => row.map(|row| (row + 1).to_string()).unwrap_or_default(),
            "seqnum" => (self.sequence + 1).to_string(),
            "fillin" => self.answers.get(&word(options, "prompt", "")).cloned().unwrap_or_else(|| word(options, "value", "")),
            "if" => {
                let side = if Condition::read(options).holds(list, row) { "then" } else { "otherwise" };
                filled(&word(options, side, ""), list, row)
            }
            "skipif" | "nextif" => {
                self.step(options, kind == "skipif");
                String::new()
            }
            _ => {
                self.position += 1;
                String::new()
            }
        }
    }

    pub fn words(&mut self, atom: &Atom) -> String {
        match atom.kind {
            AtomKind::MergeField => self.list.value(self.row(), &atom.word("name")).to_owned(),
            _ => self.block(&atom.word("kind"), &options_of(atom)),
        }
    }

    fn inline(&mut self, own: &Inline) -> Inline {
        let mut made = Inline::default();
        for (range, run) in own.ranges() {
            match &run.piece {
                Piece::Atom(atom) if is_merge(atom) => made.append(worded(&self.words(atom), &run.marks)),
                _ => made.append(Inline { text: own.text[range].to_owned(), runs: vec![Run::clone(run)] }),
            }
        }
        made
    }

    fn node(&mut self, node: &Arc<Node>) -> Arc<Node> {
        if !has_merge(node) {
            return node.clone();
        }
        let body = match &node.body {
            Body::Text(inline) => Body::Text(self.inline(inline)),
            Body::Blocks(children) => Body::Blocks(self.blocks(children)),
            Body::Leaf => Body::Leaf,
        };
        Arc::new(Node { kind: node.kind, attrs: node.attrs.clone(), rest: node.rest.clone(), body })
    }

    pub fn blocks(&mut self, blocks: &[Arc<Node>]) -> Blocks {
        blocks.iter().map(|node| self.node(node)).collect()
    }
}

pub fn merge_atoms(blocks: &[Arc<Node>]) -> Vec<Arc<Atom>> {
    fn gather(node: &Node, found: &mut Vec<Arc<Atom>>) {
        if let Some(inline) = node.inline() {
            found.extend(inline.atoms().filter(|(_, atom)| is_merge(atom)).map(|(_, atom)| atom.clone()));
        }
        node.children().iter().for_each(|child| gather(child, found));
    }
    let mut found = Vec::new();
    blocks.iter().for_each(|node| gather(node, &mut found));
    found
}
