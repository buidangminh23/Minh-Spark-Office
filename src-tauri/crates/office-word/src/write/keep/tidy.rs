use crate::xml::{Element, Node};
use std::collections::{HashMap, HashSet};

const RANGES: [(&str, &str); 2] = [("bookmarkStart", "bookmarkEnd"), ("commentRangeStart", "commentRangeEnd")];

struct Field {
    begin: usize,
    codes: Vec<usize>,
    separate: Option<usize>,
}

pub fn retain(element: &mut Element, keep: &mut dyn FnMut(&Element) -> bool) {
    element.children.retain_mut(|node| match node {
        Node::Element(child) => {
            let kept = keep(child);
            if kept {
                retain(child, keep);
            }
            kept
        }
        Node::Text(_) => true,
    });
}

fn id(element: &Element) -> String {
    element.attr("id").unwrap_or_default().to_owned()
}

pub fn ids(root: &Element, name: &str) -> HashSet<String> {
    root.descendants(name).into_iter().map(id).collect()
}

pub fn highest<'a>(values: impl Iterator<Item = &'a str>) -> i64 {
    const ROOM: i64 = 1 << 30;
    values.filter_map(|value| value.parse().ok()).filter(|value| (0..ROOM).contains(value)).max().unwrap_or(0)
}

pub fn without_comments(body: &mut Element, gone: &HashSet<String>) {
    retain(body, &mut |child| match child.local() {
        "commentRangeStart" | "commentRangeEnd" | "commentReference" => !gone.contains(&id(child)),
        _ => true,
    });
}

pub fn pair_ranges(body: &mut Element) {
    let known: HashMap<&str, HashSet<String>> = RANGES.iter().flat_map(|range| [(range.0, ids(body, range.1)), (range.1, ids(body, range.0))]).collect();
    retain(body, &mut |child| known.get(child.local()).is_none_or(|others| others.contains(&id(child))));
}

fn stray_marks(body: &Element) -> HashSet<usize> {
    let mut open: Vec<Field> = Vec::new();
    let mut out = HashSet::new();
    let mut index = 0;
    let mut stack: Vec<&Element> = body.elements().rev().collect();
    while let Some(element) = stack.pop() {
        stack.extend(element.elements().rev());
        if !element.is("fldChar") && !element.is("instrText") {
            continue;
        }
        match (element.attr("fldCharType"), open.last_mut()) {
            (Some("begin"), _) => open.push(Field { begin: index, codes: Vec::new(), separate: None }),
            (Some("separate"), Some(field)) if field.separate.is_none() => field.separate = Some(index),
            (Some("end"), Some(_)) => drop(open.pop()),
            (None, Some(field)) => field.codes.push(index),
            _ => drop(out.insert(index)),
        }
        index += 1;
    }
    for field in open {
        out.extend(field.codes);
        out.extend(field.separate);
        out.insert(field.begin);
    }
    out
}

pub fn close_fields(body: &mut Element) {
    let stray = stray_marks(body);
    let mut index = 0;
    if stray.is_empty() {
        return;
    }
    retain(body, &mut |child| {
        if !child.is("fldChar") && !child.is("instrText") {
            return true;
        }
        index += 1;
        !stray.contains(&(index - 1))
    });
}
