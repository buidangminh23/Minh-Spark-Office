use super::canon::Leaf;
use crate::write::attrs::Attrs;
use crate::write::build::counted;
use crate::write::frame::Frame;
use crate::write::order::{put, remove, PARAGRAPH};
use crate::write::para::Lead;
use crate::write::Writer;
use crate::xml::{Element, Node};
use std::collections::BTreeSet;

const STARTS: [&str; 2] = ["bookmarkStart", "commentRangeStart"];
const ENDS: [&str; 2] = ["bookmarkEnd", "commentRangeEnd"];

fn without_ids(element: Option<&Element>) -> Option<Element> {
    let mut out = element?.clone();
    out.attrs.retain(|entry| &*entry.0 != "w:id");
    for child in &mut out.children {
        if let Node::Element(child) = child {
            child.attrs.retain(|entry| &*entry.0 != "w:id");
        }
    }
    Some(out)
}

pub fn merged(look: &mut Element, before: &Element, after: &Element, order: &[&str]) {
    let names: BTreeSet<&str> = before.elements().chain(after.elements()).map(Element::local).collect();
    for name in names {
        if without_ids(before.child(name)) == without_ids(after.child(name)) {
            continue;
        }
        remove(look, name);
        after.child(name).into_iter().for_each(|own| put(look, own.clone(), order));
    }
}

fn named<'a>(element: &'a Element, names: &[&str]) -> Vec<&'a Element> {
    names.iter().flat_map(|name| element.descendants(name)).collect()
}

fn is_hidden(start: &Element, fresh: &BTreeSet<&str>) -> bool {
    start.attr("name").is_none_or(|name| name.starts_with('_') && !fresh.contains(name))
}

fn carried(old: &Element, fresh: &mut Element) {
    let known = named(fresh, &STARTS);
    let known: BTreeSet<&str> = known.iter().filter_map(|start| start.attr("name")).collect();
    let (kept, gone): (Vec<&Element>, Vec<&Element>) = named(old, &STARTS).into_iter().partition(|start| is_hidden(start, &known));
    let closes = |start: &Element, end: &Element| start.attr("id") == end.attr("id") && start.local().strip_suffix("Start") == end.local().strip_suffix("End");
    let ends: Vec<Element> = named(old, &ENDS).into_iter().filter(|end| !gone.iter().any(|start| closes(start, end))).cloned().collect();
    let runs = old.descendants("r").into_iter().filter(|run| run.child("commentReference").is_some()).cloned();
    let starts: Vec<Element> = kept.into_iter().cloned().collect();
    let ends: Vec<Element> = ends.into_iter().chain(runs).collect();
    fresh.children.splice(0..0, starts.into_iter().map(Node::Element));
    fresh.children.extend(ends.into_iter().map(Node::Element));
}

impl Writer<'_> {
    fn renumbered(&mut self, look: &mut Element, leaves: (&Leaf<'_>, &Leaf<'_>), fresh: &Element) {
        let labelled = |leaf: &Leaf<'_>| Attrs::of(leaf.node).shown("numberLabel").is_some();
        match (labelled(leaves.0), labelled(leaves.1)) {
            (true, false) => put(look, Element::new("w:numPr").holding(counted("w:ilvl", 0)).holding(counted("w:numId", 0)), PARAGRAPH),
            (false, true) => fresh.child("numPr").into_iter().for_each(|own| put(look, own.clone(), PARAGRAPH)),
            _ => {}
        }
    }

    pub fn rewritten(&mut self, paragraph: &Element, leaves: (&Leaf<'_>, &Leaf<'_>), width: f64) -> Element {
        let (old, new) = leaves;
        let frame = |leaf: &Leaf<'_>| Frame { quote: leaf.quote, ..Frame::story(width) };
        let before = self.look_of(old.node, &Lead::default(), &frame(old));
        let after = self.look_of(new.node, &Lead::default(), &frame(new));
        let mut out = self.paragraph(new.node, Lead::default(), &frame(new));
        let mut look = paragraph.child("pPr").cloned().unwrap_or_else(|| Element::new("w:pPr"));
        merged(&mut look, &before, &after, PARAGRAPH);
        self.renumbered(&mut look, leaves, out.child("pPr").unwrap_or(&after));
        remove(&mut out, "pPr");
        carried(paragraph, &mut out);
        if !look.children.is_empty() {
            out.children.insert(0, Node::Element(look));
        }
        out.attrs.clone_from(&paragraph.attrs);
        out
    }
}
