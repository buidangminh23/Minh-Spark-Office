use crate::document::Document;
use crate::node::{Kind, Node};
use crate::tree::{self, Path};
use serde_json::Value as Json;
use std::collections::HashMap;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

struct List {
    path: Path,
    node: Arc<Node>,
    scope: Path,
}

struct Counted {
    id: String,
    scope: Path,
    next: usize,
}

struct Change {
    path: Path,
    start: usize,
    series: Option<String>,
}

fn gather(blocks: &[Arc<Node>], path: &mut Path, scope: &Path, found: &mut Vec<List>) {
    for (index, node) in blocks.iter().enumerate() {
        path.push(index);
        if node.kind == Kind::OrderedList {
            found.push(List { path: path.clone(), node: node.clone(), scope: scope.clone() });
        }
        let inner = if node.kind == Kind::ListItem { path.clone() } else { scope.clone() };
        gather(node.children(), path, &inner, found);
        path.pop();
    }
}

fn lists(blocks: &[Arc<Node>]) -> Vec<List> {
    let mut found = Vec::new();
    gather(blocks, &mut Path::new(), &Path::new(), &mut found);
    found
}

fn start_of(node: &Node) -> usize {
    node.number("start").map_or(1, |start| start.max(0.0) as usize)
}

fn base_of(series: &str) -> usize {
    series.rsplit(':').next().and_then(|base| base.parse().ok()).unwrap_or(1)
}

fn new_series(base: usize) -> String {
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |passed| passed.as_nanos());
    format!("{now:x}:{base}")
}

fn parts_of(old: &List, new: &[List], holders: &HashMap<*const Node, usize>) -> Vec<usize> {
    let mut parts = Vec::new();
    for item in old.node.children() {
        if let Some(holder) = holders.get(&Arc::as_ptr(item)).filter(|holder| !parts.contains(*holder)) {
            parts.push(*holder);
        }
    }
    parts.retain(|part| *part < new.len());
    parts
}

struct Links {
    series: Vec<Option<String>>,
    restarted: Vec<bool>,
}

fn link(before: &[List], after: &[List]) -> Links {
    let holders: HashMap<*const Node, usize> = after.iter().enumerate().flat_map(|(index, list)| list.node.children().iter().map(move |item| (Arc::as_ptr(item), index))).collect();
    let mut links = Links { series: after.iter().map(|list| list.node.word("series")).collect(), restarted: vec![false; after.len()] };
    for old in before.iter().filter(|old| !after.iter().any(|new| Arc::ptr_eq(&new.node, &old.node))) {
        let parts = parts_of(old, after, &holders);
        let own = old.node.word("series");
        if let Some(first) = parts.first().filter(|first| own.is_some() && links.series[**first] == own) {
            links.restarted[*first] = start_of(&after[*first].node) != start_of(&old.node);
        }
        let parent = |part: &usize| after[*part].path[..after[*part].path.len() - 1].to_vec();
        for part in &parts {
            if parts.iter().filter(|other| parent(other) == parent(part)).count() > 1 && links.series[*part] == own {
                links.series[*part] = own.clone().or_else(|| parts.iter().filter(|other| parent(other) == parent(part)).find_map(|other| links.series[*other].clone())).or_else(|| Some(new_series(start_of(&old.node))));
            }
        }
    }
    links
}

fn settle(lists: &[List], links: &Links) -> Vec<Change> {
    let mut known: HashMap<String, Counted> = HashMap::new();
    let mut changes = Vec::new();
    for (index, list) in lists.iter().enumerate() {
        let Some(own) = &links.series[index] else { continue };
        let before = known.get(own);
        let mut id = Some(before.map_or_else(|| own.clone(), |before| before.id.clone()));
        let mut start = before.map_or_else(|| base_of(own), |before| before.next);
        if links.restarted[index] {
            start = start_of(&list.node);
            id = Some(new_series(start));
        } else if before.is_some_and(|before| before.scope != list.scope) {
            start = base_of(own);
            id = None;
        }
        if let Some(id) = &id {
            known.insert(own.clone(), Counted { id: id.clone(), scope: list.scope.clone(), next: start + list.node.children().len() });
        }
        if start_of(&list.node) != start || list.node.word("series") != id {
            changes.push(Change { path: list.path.clone(), start, series: id });
        }
    }
    changes
}

impl Document {
    pub(crate) fn continue_lists(&mut self, before: &[Arc<Node>]) {
        let after = lists(&self.blocks);
        if after.is_empty() {
            return;
        }
        let links = link(&lists(before), &after);
        for change in settle(&after, &links) {
            self.rework_at(&change.path, |blocks, path| {
                let Some(node) = tree::node_mut(blocks, path) else { return };
                node.set("start", &Json::from(change.start));
                node.set("series", &change.series.map_or(Json::Null, Json::from));
            });
        }
    }
}
