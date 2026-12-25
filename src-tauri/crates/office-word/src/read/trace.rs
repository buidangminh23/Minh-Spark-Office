use super::blocks::CONTAINERS;
use crate::xml::{Element, Node};
use std::collections::BTreeMap;
use std::ops::Range;

#[derive(Clone, Debug, PartialEq)]
pub struct Segment {
    pub children: Range<usize>,
    pub nodes: Range<usize>,
    pub lists: Vec<String>,
}

#[derive(Debug, Default)]
pub struct Trace {
    pub segments: Vec<Segment>,
    pub lists: Vec<String>,
    pub headings: BTreeMap<usize, (String, usize)>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Reached {
    pub block: usize,
    pub list: usize,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Step {
    Visit,
    Enter,
    Pass,
    Refuse,
}

fn step(element: &Element) -> Step {
    let merged = |cell: &Element| cell.child("tcPr").and_then(|own| own.child("vMerge")).is_some_and(|merge| merge.attr("val") != Some("restart"));
    match element.local() {
        "p" => Step::Visit,
        "tc" if merged(element) => Step::Pass,
        "tr" if element.child("trPr").is_some_and(|own| own.child("gridBefore").is_some()) => Step::Refuse,
        "tbl" | "tr" | "tc" => Step::Enter,
        "oMathPara" | "AlternateContent" => Step::Refuse,
        name if CONTAINERS.contains(&name) => Step::Enter,
        _ => Step::Pass,
    }
}

pub fn paragraphs<'a>(element: &'a Element, out: &mut Vec<&'a Element>) -> bool {
    match step(element) {
        Step::Visit => out.push(element),
        Step::Enter => return element.elements().all(|child| paragraphs(child, out)),
        Step::Pass => {}
        Step::Refuse => return false,
    }
    true
}

pub fn each_paragraph(element: &mut Element, visit: &mut dyn FnMut(&mut Element)) {
    match step(element) {
        Step::Visit => visit(element),
        Step::Enter => element.children.iter_mut().for_each(|child| {
            if let Node::Element(child) = child {
                each_paragraph(child, visit);
            }
        }),
        Step::Pass | Step::Refuse => {}
    }
}

pub fn segments(reached: &[Reached], cuts: &[(usize, usize)], lists: &[String]) -> Vec<Segment> {
    let mut out: Vec<Segment> = Vec::new();
    let (mut child, mut node, mut list) = (0, 0, 0);
    for (at, end) in reached.iter().enumerate() {
        let Ok(found) = cuts.binary_search_by_key(&end.block, |cut| cut.0) else { continue };
        let last = cuts[found].1;
        if last == node {
            continue;
        }
        out.push(Segment { children: child..at + 1, nodes: node..last, lists: lists[list..end.list].to_vec() });
        (child, node, list) = (at + 1, last, end.list);
    }
    if let Some(last) = out.last_mut() {
        last.children.end = reached.len();
    }
    out
}
