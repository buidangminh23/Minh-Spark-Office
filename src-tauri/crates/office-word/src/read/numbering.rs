use super::levels::{bullet_style, ordered_style, read_level, Levels, MAX_LEVELS};
use crate::xml::Element;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

#[derive(Clone, Debug, Default)]
pub struct Instance {
    abstract_id: String,
    pub levels: Rc<Levels>,
    starts: HashMap<usize, i64>,
}

#[derive(Debug, Default)]
pub struct Numbering {
    instances: HashMap<String, Instance>,
    counters: HashMap<String, HashMap<usize, i64>>,
    restarted: HashSet<(String, usize)>,
}

fn index_of(element: &Element) -> Option<usize> {
    element.number("ilvl").filter(|level| *level >= 0.0).map(|level| level as usize).filter(|level| *level < MAX_LEVELS)
}

fn levels_of(element: &Element) -> Levels {
    element.children("lvl").filter_map(|level| index_of(level).map(|index| (index, read_level(level, index)))).collect()
}

struct Abstract {
    levels: Rc<Levels>,
    style: Option<String>,
    target: Option<String>,
}

fn linked<'a>(id: &'a str, abstracts: &'a HashMap<String, Abstract>) -> &'a str {
    let Some(target) = abstracts.get(id).and_then(|entry| entry.target.as_ref()) else { return id };
    abstracts.iter().filter(|(_, entry)| entry.style.as_ref() == Some(target)).map(|(id, _)| id.as_str()).min().unwrap_or(id)
}

fn instance_of(element: &Element, abstracts: &HashMap<String, Abstract>) -> Option<Instance> {
    let abstract_id = linked(element.child_attr("abstractNumId", "val")?, abstracts).to_owned();
    let mut levels = Rc::clone(&abstracts.get(&abstract_id)?.levels);
    let mut starts = HashMap::new();
    for change in element.children("lvlOverride") {
        let Some(index) = index_of(change) else { continue };
        if let Some(level) = change.child("lvl") {
            Rc::make_mut(&mut levels).insert(index, read_level(level, index));
        }
        if let Some(start) = change.child("startOverride").and_then(|start| start.number("val")) {
            starts.insert(index, start as i64);
        }
    }
    Some(Instance { abstract_id, levels, starts })
}

impl Numbering {
    pub fn read(root: Option<Element>) -> Self {
        let mut numbering = Self::default();
        let Some(root) = root else { return numbering };
        let named = |element: &Element, name: &str| element.child_attr(name, "val").map(str::to_owned);
        let abstracts: HashMap<String, Abstract> = root
            .children("abstractNum")
            .map(|element| (element.attr("abstractNumId").unwrap_or_default().to_owned(), Abstract { levels: Rc::new(levels_of(element)), style: named(element, "styleLink"), target: named(element, "numStyleLink") }))
            .collect();
        for element in root.children("num") {
            if let (Some(id), Some(instance)) = (element.attr("numId"), instance_of(element, &abstracts)) {
                numbering.instances.insert(id.to_owned(), instance);
            }
        }
        numbering
    }

    pub fn levels(&self, id: &str) -> Rc<Levels> {
        self.instances.get(id).map(|instance| Rc::clone(&instance.levels)).unwrap_or_default()
    }

    pub fn counted(&self, id: &str, level: usize) -> Option<&str> {
        let instance = self.instances.get(id)?;
        instance.levels.get(&level).is_some_and(|level| level.format != "bullet").then_some(instance.abstract_id.as_str())
    }

    pub fn next(&mut self, id: &str, level: usize) -> Vec<i64> {
        let instance = self.instances.get(id).cloned().unwrap_or_else(|| Instance { abstract_id: format!("num-{id}"), ..Instance::default() });
        let start_of = |at: usize| instance.levels.get(&at).map_or(1, |level| level.start);
        let kept = |at: usize| at <= level || level >= instance.levels.get(&at).and_then(|own| own.restart).unwrap_or(at);
        let mut counts: HashMap<usize, i64> = self.counters.get(&instance.abstract_id).into_iter().flatten().filter(|entry| kept(*entry.0)).map(|(at, count)| (*at, *count)).collect();
        let fresh = self.restarted.insert((id.to_owned(), level));
        let restart = instance.starts.get(&level).copied().filter(|_| fresh);
        let value = restart.unwrap_or_else(|| counts.get(&level).map_or_else(|| start_of(level) - 1, |count| *count).saturating_add(1));
        counts.insert(level, value);
        for at in 0..level {
            counts.entry(at).or_insert_with(|| start_of(at));
        }
        let numbers = (0..=level).map(|at| counts[&at]).collect();
        self.counters.insert(instance.abstract_id, counts);
        numbers
    }
}

#[derive(Clone, Debug, PartialEq)]
struct ListStyle {
    ordered: bool,
    style: String,
}

#[derive(Clone, Debug)]
pub struct OpenList {
    look: ListStyle,
    id: String,
    value: i64,
}

fn list_style(levels: &Levels, index: usize) -> ListStyle {
    let level = levels.get(&index);
    let ordered = level.is_some_and(|level| level.format != "bullet");
    ListStyle { ordered, style: if ordered { ordered_style(levels, index) } else { bullet_style(level) } }
}

fn shown_style(chain: &[OpenList]) -> String {
    let style = chain.iter().fold(String::new(), |outer, own| match (&own.look, outer.starts_with("multi-")) {
        (look, _) if look.ordered && !look.style.is_empty() => look.style.clone(),
        (look, true) if look.ordered => outer,
        _ => String::new(),
    });
    match chain.last().map(|own| &own.look) {
        Some(look) if look.ordered => format!("ol:{style}"),
        Some(look) => format!("ul:{}", look.style),
        None => "ul:".to_owned(),
    }
}

fn uses_path(shown: &str) -> bool {
    shown == "ol:multi-legal" || (shown.starts_with("ol:label:") && shown.contains("%L"))
}

pub fn join_list(open: &[OpenList], id: &str, numbers: &[i64], levels: &Levels) -> (Vec<OpenList>, bool) {
    let level = numbers.len().saturating_sub(1);
    let alone: Vec<OpenList> = numbers.iter().enumerate().map(|(at, value)| OpenList { look: list_style(levels, at), id: id.to_owned(), value: *value }).collect();
    if open.is_empty() || (level == 0 && open[0].id != id) {
        return (alone, false);
    }
    let own = open.get(level).filter(|own| own.id == id && own.value + 1 == numbers[level]).map_or_else(|| alone[level].clone(), |own| OpenList { value: numbers[level], ..own.clone() });
    let mut nested: Vec<OpenList> = (0..level).map(|at| open.get(at).unwrap_or(&alone[at]).clone()).collect();
    let shown = shown_style(&alone);
    let strays = nested.iter().zip(&alone).any(|(parent, own)| parent.look.ordered != own.look.ordered || parent.value != own.value);
    nested.push(own);
    let joined = shown_style(&nested) == shown && !(uses_path(&shown) && strays);
    (if joined { nested } else { alone }, joined)
}
