use super::env::ShapeIds;
use crate::dates::iso_millis;
use crate::js::{self, Fields, Object};
use crate::xml::Node;
use std::collections::{BTreeMap, BTreeSet};

const MARKERS: [&str; 5] = ["spMk", "picMk", "graphicFrameMk", "cxnSpMk", "grpSpMk"];
const EMU_PER_LEGACY_UNIT: f64 = 914_400.0 / 576.0;
const MINUTE_MILLIS: i64 = 60_000;
const UNKNOWN: &str = "Không rõ";

#[derive(Default)]
pub struct Authors {
    modern: BTreeMap<String, String>,
    legacy: BTreeMap<String, String>,
}

pub struct Context<'a> {
    pub authors: &'a Authors,
    pub size: [f64; 2],
    pub shapes: &'a ShapeIds,
}

fn kids<'a>(node: Option<&'a Node>, name: &'a str) -> impl Iterator<Item = &'a Node> {
    node.into_iter().flat_map(|node| &node.children).filter(move |item| item.local() == name)
}

fn kid<'a>(node: Option<&'a Node>, name: &'a str) -> Option<&'a Node> {
    kids(node, name).next()
}

fn find_all<'a>(node: &'a Node, names: &[&str], found: &mut Vec<&'a Node>) {
    for item in &node.children {
        if names.contains(&item.local()) {
            found.push(item);
        }
        find_all(item, names, found);
    }
}

impl Authors {
    pub fn read(modern: Option<&Node>, legacy: Option<&Node>) -> Self {
        let own = |node: &Node, name: &str| node.attr(name).unwrap_or_default().to_owned();
        let names = |root, list, item| kids(kid(root, list), item).map(|node| (own(node, "id"), own(node, "name"))).collect();
        Self { modern: names(modern, "authorLst", "author"), legacy: names(legacy, "cmAuthorLst", "cmAuthor") }
    }
}

fn author(names: &BTreeMap<String, String>, node: &Node) -> String {
    names.get(node.attr("authorId").unwrap_or_default()).filter(|name| !name.is_empty()).map_or(UNKNOWN, String::as_str).to_owned()
}

fn run_text(node: &Node) -> String {
    match node.local() {
        "t" => node.text.clone(),
        "br" => "\n".to_owned(),
        _ => node.children.iter().map(run_text).collect(),
    }
}

fn position(node: &Node, size: [f64; 2], unit: f64) -> Option<Object> {
    let place = kid(Some(node), "pos")?;
    let read = |name: &str, whole: f64| Some(js::round(js::to_number(place.attr(name)?)? * unit / whole * 1_000_000.0) / 10_000.0);
    let mut position = Object::new();
    position.put_number("x", read("x", size[0])?);
    position.put_number("y", read("y", size[1])?);
    Some(position)
}

fn entry(node: &Node, authors: &Authors) -> Object {
    let mut entry = Object::new();
    entry.put("id", node.attr("id").unwrap_or_default());
    entry.put("author", author(&authors.modern, node));
    entry.put("text", kids(kid(Some(node), "txBody"), "p").map(run_text).collect::<Vec<_>>().join("\n"));
    entry.put("createdAt", node.attr("created").and_then(iso_millis).unwrap_or(0));
    entry
}

fn modern(node: &Node, context: &Context) -> Object {
    let mut comment = entry(node, context.authors);
    comment.put_some("position", position(node, context.size, 1.0));
    let mut shapes = Vec::new();
    find_all(node, &MARKERS, &mut shapes);
    let shape = shapes.last().and_then(|shape| shape.attr("id"));
    comment.put_some("elementId", shape.and_then(|id| context.shapes.first(id)));
    comment.put_flag("resolved", matches!(node.attr("status"), Some("resolved" | "closed")));
    let replies: Vec<Object> = kids(kid(Some(node), "replyLst"), "reply").map(|reply| entry(reply, context.authors)).collect();
    if !replies.is_empty() {
        comment.put("replies", replies);
    }
    comment
}

fn key(node: &Node) -> String {
    format!("{}-{}", node.attr("authorId").unwrap_or_default(), node.attr("idx").unwrap_or_default())
}

fn descendant<'a>(node: &'a Node, name: &str) -> Option<&'a Node> {
    let mut found = Vec::new();
    find_all(node, &[name], &mut found);
    found.first().copied()
}

fn legacy_entry(node: &Node, authors: &Authors) -> Object {
    let bias = descendant(node, "threadingInfo").and_then(|info| js::to_number(info.attr("timeZoneBias")?)).unwrap_or(0.0);
    let time = node.attr("dt").and_then(iso_millis).map_or(0, |time| time + bias as i64 * MINUTE_MILLIS);
    let mut entry = Object::new();
    entry.put("id", format!("cm-{}", key(node)));
    entry.put("author", author(&authors.legacy, node));
    entry.put("text", kid(Some(node), "text").map(|text| text.text.clone()).unwrap_or_default());
    entry.put("createdAt", time);
    entry
}

fn root_of(parents: &BTreeMap<String, Option<String>>, id: &str) -> String {
    let mut seen = BTreeSet::new();
    let mut current = id.to_owned();
    while let Some(Some(parent)) = parents.get(&current) {
        if !parents.contains_key(parent) || seen.contains(parent) {
            break;
        }
        seen.insert(std::mem::replace(&mut current, parent.clone()));
    }
    current
}

fn legacy(nodes: &[&Node], context: &Context) -> Vec<Object> {
    let parents: BTreeMap<String, Option<String>> = nodes.iter().map(|node| (key(node), descendant(node, "parentCm").map(key))).collect();
    let mut roots: Vec<(String, Object, Vec<Object>)> = Vec::new();
    let mut answers = Vec::new();
    for node in nodes {
        let id = key(node);
        let root = root_of(&parents, &id);
        let mut comment = legacy_entry(node, context.authors);
        if root != id {
            answers.push((root, comment));
            continue;
        }
        comment.put_some("position", position(node, context.size, EMU_PER_LEGACY_UNIT));
        roots.push((id, comment, Vec::new()));
    }
    for (root, answer) in answers {
        if let Some((_, _, replies)) = roots.iter_mut().find(|(id, _, _)| *id == root) {
            replies.push(answer);
        }
    }
    roots.into_iter().map(|(_, mut comment, replies)| {
        comment.put_some("replies", Some(replies).filter(|replies| !replies.is_empty()));
        comment
    }).collect()
}

pub fn read(root: Option<&Node>, context: &Context) -> Vec<Object> {
    let (new, old): (Vec<&Node>, Vec<&Node>) = kids(kid(root, "cmLst"), "cm").partition(|node| node.attr("created").is_some());
    new.into_iter().map(|node| modern(node, context)).chain(legacy(&old, context)).collect()
}
