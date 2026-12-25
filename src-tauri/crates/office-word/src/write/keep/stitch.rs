use crate::write::attrs::Attrs;
use crate::write::build::valued;
use crate::write::order::{place, put, remove, SECTION};
use crate::write::section::{closed, columns, page_columns, Part};
use crate::xml::{Element, Node};

const DEFAULT_KIND: &str = "nextPage";
const REFERENCES: [&str; 2] = ["headerReference", "footerReference"];

enum Pending {
    Later(&'static str),
    Joined(Element),
}

pub struct Stitch {
    pub out: Vec<Element>,
    sections: Vec<Element>,
    at: usize,
    pending: Option<Pending>,
}

pub fn each_section(element: &mut Element, visit: &mut dyn FnMut(&mut Element)) {
    for node in &mut element.children {
        let Node::Element(child) = node else { continue };
        match child.local() {
            "sectPr" => visit(child),
            "sectPrChange" => {}
            _ => each_section(child, visit),
        }
    }
}

fn kind(section: &Element) -> &str {
    section.child_attr("type", "val").unwrap_or(DEFAULT_KIND)
}

fn references(section: &Element) -> impl Iterator<Item = &Element> {
    section.elements().filter(|child| REFERENCES.contains(&child.local()))
}

fn joined(section: &mut Element, gone: &Element) {
    let known = |own: &Element| references(section).any(|other| other.local() == own.local() && other.attr("type") == own.attr("type"));
    let missing: Vec<Element> = references(gone).filter(|own| !known(own)).cloned().collect();
    missing.into_iter().for_each(|own| place(section, own, SECTION));
    put(section, valued("w:type", kind(gone)), SECTION);
}

fn follows(section: &mut Element, kind: &str) {
    remove(section, "titlePg");
    put(section, valued("w:type", kind), SECTION);
    for node in &mut section.children {
        if let Node::Element(child) = node {
            if child.is("pgNumType") {
                child.attrs.retain(|entry| &*entry.0 != "w:start");
            }
        }
    }
}

impl Stitch {
    pub fn over(sections: Vec<Element>) -> Self {
        Self { out: Vec::new(), sections, at: 0, pending: None }
    }

    fn settle(&mut self, section: &mut Element) {
        match self.pending.take() {
            Some(Pending::Later(kind)) => follows(section, kind),
            Some(Pending::Joined(gone)) => joined(section, &gone),
            None => {}
        }
    }

    pub fn keep(&mut self, mut child: Element) {
        each_section(&mut child, &mut |section| {
            self.settle(section);
            self.at += 1;
        });
        self.out.push(child);
    }

    fn take(&mut self) -> Element {
        let mut section = self.sections[self.at].clone();
        self.at += 1;
        self.settle(&mut section);
        section
    }

    fn is_continuous(&self) -> bool {
        self.sections.get(self.at + 1).is_some_and(|next| ["continuous", "nextColumn"].contains(&kind(next)))
    }

    fn carry(&mut self, end: usize) {
        while self.at < end && self.is_continuous() {
            let section = self.take();
            closed(&mut self.out, section);
        }
    }

    pub fn swap(&mut self, count: usize, parts: Vec<Part>, page: Attrs<'_>) {
        let end = self.at + count;
        let kinds: Vec<&'static str> = parts.iter().skip(1).map(|part| part.kind).collect();
        for (index, part) in parts.into_iter().enumerate() {
            self.out.extend(part.elements);
            let Some(next) = kinds.get(index) else { break };
            if self.out.is_empty() && *next == "continuous" {
                continue;
            }
            self.carry(end);
            let known = self.at < end;
            let mut section = if known { self.take() } else { self.governing() };
            if part.columns != page_columns(page) {
                put(&mut section, columns(page, part.columns), SECTION);
            }
            closed(&mut self.out, section);
            if !known || self.sections.get(self.at).is_some_and(|following| kind(following) != *next) {
                self.pending = Some(Pending::Later(next));
            }
        }
        while self.at < end {
            self.carry(end);
            if self.at < end {
                self.pending = Some(Pending::Joined(self.take()));
            }
        }
    }

    fn governing(&mut self) -> Element {
        let mut section = self.sections[self.at].clone();
        self.settle(&mut section);
        section
    }

    pub fn finish(mut self) -> Element {
        let mut last = self.sections.pop().unwrap_or_else(|| Element::new("w:sectPr"));
        self.settle(&mut last);
        if !self.out.last().is_some_and(|last| last.is("p")) {
            self.out.push(Element::new("w:p"));
        }
        Element::new("w:body").holding_all(self.out).holding(last)
    }
}
