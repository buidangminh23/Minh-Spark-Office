use super::bullets::{entered, label, step};
use super::lines::plain_words;
use super::story::Story;
use crate::inline::{Inline, Picture, Piece};
use crate::markers::ListPlace;
use crate::node::{Kind, Node};
use std::sync::Arc;

const NOTES: &str = "Chú thích";
const DOT: &str = "\u{2022}";

pub(super) struct Line {
    pub lead: String,
    pub words: Inline,
    pub level: usize,
    pub is_heading: bool,
}

pub(super) enum Piecewise {
    Lines(Vec<Line>),
    Table(Arc<Node>),
    Picture(Arc<Picture>),
}

pub(super) struct Topic {
    pub title: String,
    pub pieces: Vec<Piecewise>,
}

impl Topic {
    fn new(title: &str) -> Self {
        Self { title: title.to_owned(), pieces: Vec::new() }
    }

    fn add(&mut self, line: Line) {
        if line.words.text.replace(crate::inline::OBJECT, "").trim().is_empty() {
            return;
        }
        match self.pieces.last_mut() {
            Some(Piecewise::Lines(lines)) => lines.push(line),
            _ => self.pieces.push(Piecewise::Lines(vec![line])),
        }
    }

    fn pictures(&mut self, words: &Inline) {
        let shown = words.ranges().filter_map(|(_, run)| if let Piece::Image(picture) = &run.piece { Some(Piecewise::Picture(picture.clone())) } else { None });
        self.pieces.extend(shown);
    }

    fn list(&mut self, list: &Node, outer: &[ListPlace]) {
        let mut places = entered(list, outer);
        let place = places[places.len() - 1].clone();
        for (index, item) in list.children().iter().enumerate() {
            step(&mut places, index);
            for (position, child) in item.children().iter().enumerate() {
                if child.inline().is_none() {
                    self.node(child, &places);
                    continue;
                }
                let lead = match list.kind {
                    Kind::BulletList => DOT.to_owned(),
                    Kind::TaskList => format!("{DOT} {}", label(&place, index, item)),
                    _ => label(&place, index, item),
                };
                self.text(child, (if position == 0 { &lead } else { "" }, outer.len()));
            }
        }
    }

    fn text(&mut self, node: &Node, (lead, level): (&str, usize)) {
        let Some(words) = node.inline() else { return };
        self.add(Line { lead: lead.to_owned(), words: words.clone(), level, is_heading: node.kind == Kind::Heading });
        self.pictures(words);
    }

    fn node(&mut self, node: &Arc<Node>, places: &[ListPlace]) {
        match node.kind {
            Kind::Table => self.pieces.push(Piecewise::Table(node.clone())),
            kind if kind.is_list() => self.list(node, places),
            Kind::Heading => self.text(node, ("", places.len())),
            _ if node.inline().is_some() => self.text(node, (DOT, places.len())),
            _ => node.children().iter().for_each(|child| self.node(child, places)),
        }
    }
}

pub(super) fn topics(story: &Story) -> Vec<Topic> {
    let mut topics: Vec<Topic> = Vec::new();
    for node in &story.flat.blocks {
        if node.kind == Kind::Heading && node.level() <= 2 {
            let title = plain_words(node).replace('\n', " ");
            if !title.is_empty() {
                topics.push(Topic::new(&title));
            }
            continue;
        }
        if topics.is_empty() {
            topics.push(Topic::new(story.title));
        }
        if let Some(topic) = topics.last_mut() {
            topic.node(node, &[]);
        }
    }
    if !story.flat.notes.is_empty() {
        let mut notes = Topic::new(NOTES);
        for (note, number) in story.flat.notes.iter().zip(1..) {
            notes.add(Line { lead: format!("{number}."), words: Inline::plain(note, Default::default()), level: 0, is_heading: false });
        }
        topics.push(notes);
    }
    topics
}
