use super::blocks::Block;
use super::context::Context;
use super::levels::{bullet_style, ordered_style, Levels};
use super::numbering::{join_list, OpenList};
use crate::json::{self, Attrs};
use crate::units::{decimal, TWIPS_PER_PX};
use serde_json::{Map, Value};
use std::rc::Rc;

#[derive(Debug)]
pub struct Item {
    pub id: String,
    pub level: usize,
    pub numbers: Vec<i64>,
    pub content: Vec<Value>,
}

struct Open {
    kind: &'static str,
    attrs: Attrs,
    items: Vec<Value>,
    id: String,
    value: i64,
}

impl Open {
    fn close(self) -> Value {
        json::node(self.kind, self.attrs, self.items)
    }

    fn add(&mut self) {
        self.items.push(json::node("listItem", Map::new(), Vec::new()));
    }

    fn receive(&mut self, node: Value) {
        let Some(item) = self.items.last_mut().and_then(Value::as_object_mut) else { return };
        let content = item.entry("content").or_insert_with(|| Value::Array(Vec::new()));
        if let Value::Array(content) = content {
            if content.is_empty() && json::kind(&node) != "paragraph" {
                content.push(json::paragraph());
            }
            content.push(node);
        }
    }
}

fn follows(item: &Item, id: &str, level: usize) -> bool {
    item.level == level && item.id == id && item.content.first().is_some_and(|first| first["attrs"]["indent"].is_null())
}

fn opened(items: &[Item], item: &Item, level: usize, levels: &Levels) -> Open {
    let known = levels.get(&level);
    let bulleted = known.is_none_or(|known| known.format == "bullet");
    let style = if bulleted { bullet_style(known) } else { ordered_style(levels, level) };
    let mut attrs = Map::new();
    if !style.is_empty() {
        attrs.insert("listStyle".to_owned(), style.into());
    }
    let place = known.and_then(|known| known.place).filter(|place| place.given && !place.standard);
    if let Some(place) = place.filter(|_| items.iter().any(|other| follows(other, &item.id, level))) {
        let twips = |px: f64| decimal((px * TWIPS_PER_PX).round());
        attrs.insert("levelIndent".to_owned(), format!("{},{}", twips(place.left), twips(place.first)).into());
    }
    let value = item.numbers[level];
    if !bulleted && value != 1 {
        attrs.insert("start".to_owned(), value.into());
    }
    Open { kind: if bulleted { "bulletList" } else { "orderedList" }, attrs, items: Vec::new(), id: item.id.clone(), value }
}

fn fold(open: &mut Vec<Open>, out: &mut Vec<Value>) {
    let Some(closed) = open.pop().map(Open::close) else { return };
    match open.last_mut() {
        Some(parent) => parent.receive(closed),
        None => out.push(closed),
    }
}

fn continues(open: Option<&Open>, item: &Item) -> bool {
    open.is_some_and(|last| last.id == item.id && last.value + 1 == item.numbers[item.level])
}

fn render(items: Vec<Item>, context: &Context<'_>) -> Vec<Value> {
    let mut out = Vec::new();
    let mut open: Vec<Open> = Vec::new();
    for index in 0..items.len() {
        let item = &items[index];
        let levels = context.numbering.levels(&item.id);
        while open.len() > item.level + 1 || (open.len() == item.level + 1 && !continues(open.last(), item)) {
            fold(&mut open, &mut out);
        }
        while open.len() <= item.level {
            let mut list = opened(&items, item, open.len(), &levels);
            if open.len() < item.level {
                list.add();
            }
            open.push(list);
        }
        if let Some(last) = open.last_mut() {
            last.id.clone_from(&item.id);
            last.value = item.numbers[item.level];
            last.add();
            item.content.iter().for_each(|node| last.receive(node.clone()));
        }
    }
    while !open.is_empty() {
        fold(&mut open, &mut out);
    }
    out
}

pub fn body(blocks: Vec<Block>, context: &Context<'_>, cuts: &mut Vec<(usize, usize)>) -> Vec<Value> {
    let mut out = Vec::new();
    let mut items: Vec<Item> = Vec::new();
    let mut open: Vec<OpenList> = Vec::new();
    let count = blocks.len();
    for (at, block) in blocks.into_iter().enumerate() {
        match block {
            Block::Item(item) => {
                let levels: Rc<Levels> = context.numbering.levels(&item.id);
                let (next, joined) = join_list(&open, &item.id, &item.numbers, &levels);
                if !joined {
                    out.extend(render(std::mem::take(&mut items), context));
                    cuts.push((at, out.len()));
                }
                open = next;
                items.push(item);
            }
            Block::Node(node) => {
                out.extend(render(std::mem::take(&mut items), context));
                open.clear();
                cuts.push((at, out.len()));
                out.push(node);
            }
        }
    }
    out.extend(render(items, context));
    cuts.push((count, out.len()));
    out
}
