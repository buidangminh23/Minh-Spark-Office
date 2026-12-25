use super::attrs::Attrs;
use super::frame::{Family, Frame};
use super::numbers::{Level, Levels, Number, MAX_LEVELS};
use super::para::{trailing, Lead};
use super::Writer;
use crate::json::{content, kind};
use crate::numbers::word_format;
use crate::xml::Element;
use serde_json::Value;
use std::rc::Rc;

const STEP: i64 = 720;
const HANGING: i64 = 360;
const TASK_STEP: i64 = 360;
const BULLETS: [&str; 3] = ["●", "○", "■"];
const OUTLINE: [&str; 3] = ["decimal", "lower-alpha", "lower-roman"];
const LEGAL: &str = "multi-legal";
const OUTLINED: &str = "multi-outline";
const TYPES: [(&str, &str); 4] = [("a", "lower-alpha"), ("A", "upper-alpha"), ("i", "lower-roman"), ("I", "upper-roman")];
const CHECKED: &str = "☑ ";
const OPEN: &str = "☐ ";

struct Label<'a> {
    style: &'a str,
    depth: usize,
    root: usize,
    outer: &'a Levels,
}

fn path(from: usize, to: usize) -> String {
    (from..=to).map(|level| format!("%{}", level + 1)).collect::<Vec<_>>().join(".")
}

fn bullet(style: &str, depth: usize) -> String {
    match style {
        "" => BULLETS[depth % BULLETS.len()].to_owned(),
        "disc" => BULLETS[0].to_owned(),
        "circle" => BULLETS[1].to_owned(),
        "square" => BULLETS[2].to_owned(),
        text => text.to_owned(),
    }
}

impl Label<'_> {
    fn first_ordered(&self) -> usize {
        (0..self.depth).rev().take_while(|at| self.outer.get(at).is_some_and(|level| level.format != "bullet")).last().unwrap_or(self.depth)
    }

    fn ordered(&self) -> (&'static str, String, bool) {
        let own = format!("%{}", self.depth + 1);
        if self.style == LEGAL {
            return ("decimal", format!("{}.", path(self.root, self.depth)), false);
        }
        if self.style == OUTLINED {
            return (word_format(OUTLINE[(self.depth - self.root) % OUTLINE.len()]), format!("{own}."), false);
        }
        let Some((format, text)) = self.style.strip_prefix("label:").and_then(|rest| rest.split_once(':')) else {
            return (word_format(self.style), format!("{own}."), false);
        };
        let first = self.first_ordered();
        let foreign = (first..self.depth).any(|at| self.outer.get(&at).is_some_and(|level| level.format != "decimal"));
        let format = word_format(format);
        (format, text.replace("%L", &path(first, self.depth)).replace("%N", &own), text.contains("%L") && foreign && format == "decimal")
    }
}

fn place(list: Attrs<'_>, depth: usize) -> (i64, i64) {
    let given = list.text("levelIndent").split_once(',').and_then(|(left, first)| Some((left.parse().ok()?, first.parse().ok()?)));
    given.unwrap_or((STEP * (depth as i64 + 1), -HANGING))
}

fn style_of(list: Attrs<'_>, multi: Option<&(String, usize)>) -> String {
    let named = || TYPES.iter().find(|entry| entry.0 == list.text("type")).map(|entry| entry.1.to_owned());
    let inherited = || multi.map(|multi| multi.0.clone());
    list.shown("listStyle").map(str::to_owned).or_else(named).or_else(inherited).unwrap_or_default()
}

fn start_of(list: Attrs<'_>) -> i64 {
    list.given("start").map_or(1, |start| start.round() as i64).max(0)
}

fn level_of(node: &Value, depth: usize, family: Option<&Family>) -> (Level, Option<(String, usize)>) {
    let list = Attrs::of(node);
    let (left, first) = place(list, depth);
    if kind(node) != "orderedList" {
        return (Level { format: "bullet", text: bullet(list.text("listStyle"), depth), legal: false, start: 1, left, first, spaced: false }, None);
    }
    let outer = family.and_then(|family| family.multi.as_ref());
    let style = style_of(list, outer);
    let multi = style.starts_with("multi-").then(|| (style.clone(), outer.filter(|_| list.shown("listStyle").is_none()).map_or(depth, |outer| outer.1)));
    let none = Levels::new();
    let label = Label { style: &style, depth, root: multi.as_ref().map_or(depth, |multi| multi.1), outer: family.map_or(&none, |family| &family.chain) };
    let (format, text, legal) = label.ordered();
    (Level { format, text, legal, start: start_of(list), left, first, spaced: false }, multi)
}

fn deeper(multi: &(String, usize), depth: usize) -> Levels {
    let outer = Levels::new();
    let level = |at: usize| {
        let (format, text, legal) = Label { style: &multi.0, depth: at, root: multi.1, outer: &outer }.ordered();
        Level { format, text, legal, start: 1, left: STEP * (at as i64 + 1), first: -HANGING, spaced: false }
    };
    (depth + 1..MAX_LEVELS).map(|at| (at, level(at))).collect()
}

impl Writer<'_> {
    fn family(&mut self, node: &Value, frame: &Frame) -> (Family, usize) {
        let outer = frame.family.as_deref();
        let depth = outer.map_or(0, |outer| outer.chain.len()).min(MAX_LEVELS - 1);
        let (level, multi) = level_of(node, depth, outer);
        let (tree, mut chain) = outer.map_or_else(|| (self.numbers.plant(), Levels::new()), |outer| (outer.tree, outer.chain.clone()));
        let start = level.start;
        chain.insert(depth, level);
        let variant = self.numbers.select(tree, &chain, start);
        if let Some(multi) = &multi {
            self.numbers.fill(tree, deeper(multi, depth));
        }
        (Family { tree, chain, multi }, variant)
    }

    pub fn list(&mut self, node: &Value, frame: &Frame) -> Vec<Element> {
        let (family, variant) = self.family(node, frame);
        let level = family.chain.len() - 1;
        let number = Number { tree: family.tree, variant, level };
        let left = family.chain.get(&level).map_or(0, |level| level.left);
        let inner = Frame { left, depth: frame.depth + 1, quote: false, family: Some(Rc::new(family)), ..frame.clone() };
        content(node).iter().flat_map(|item| self.item(item, number, &inner)).collect()
    }

    fn item(&mut self, item: &Value, number: Number, frame: &Frame) -> Vec<Element> {
        let numbers = self.numbers.advance(number);
        self.led(content(item), Lead { numbers: Some(numbers), ..Lead::default() }, frame)
    }

    fn led(&mut self, nodes: &[Value], lead: Lead, frame: &Frame) -> Vec<Element> {
        let titled = nodes.first().is_some_and(|first| kind(first) == "paragraph");
        let (first, rest) = if titled { (&nodes[0], &nodes[1..]) } else { (&Value::Null, nodes) };
        let tail = trailing(rest);
        let mut out = vec![self.paragraph(first, Lead { after: &rest[..tail], ..lead }, frame)];
        out.extend(self.blocks(&rest[tail..], frame));
        out
    }

    pub fn tasks(&mut self, node: &Value, frame: &Frame) -> Vec<Element> {
        let left = TASK_STEP * (frame.depth as i64 + 1);
        let inner = Frame { left, depth: frame.depth + 1, family: None, ..frame.clone() };
        let mut out = Vec::new();
        for item in content(node) {
            let mark = if Attrs::of(item).flag("checked") { CHECKED } else { OPEN };
            out.extend(self.led(content(item), Lead { mark, left: Some(left), ..Lead::default() }, &inner));
        }
        out
    }
}
