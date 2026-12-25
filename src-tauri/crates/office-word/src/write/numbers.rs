use super::build::{counted, valued};
use super::order::{ordered, LEVEL};
use crate::xml::Element;
use std::collections::{BTreeMap, BTreeSet, HashSet};

pub const MAX_LEVELS: usize = 9;

#[derive(Clone, Debug, PartialEq)]
pub struct Level {
    pub format: &'static str,
    pub text: String,
    pub legal: bool,
    pub start: i64,
    pub left: i64,
    pub first: i64,
    pub spaced: bool,
}

pub type Levels = BTreeMap<usize, Level>;

#[derive(Clone, Debug, Default, PartialEq)]
struct Variant {
    id: i64,
    levels: Levels,
    starts: BTreeMap<usize, i64>,
}

#[derive(Clone, Debug)]
pub struct Tree {
    base: Levels,
    variants: Vec<Variant>,
    counts: BTreeMap<usize, i64>,
    restarted: HashSet<(usize, usize)>,
    recent: usize,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Number {
    pub tree: usize,
    pub variant: usize,
    pub level: usize,
}

impl Level {
    fn looks_like(&self, other: &Self) -> bool {
        Self { start: 0, ..self.clone() } == Self { start: 0, ..other.clone() }
    }

    fn is_ordered(&self) -> bool {
        self.format != "bullet"
    }

    fn element(&self, index: usize) -> Element {
        let first = if self.first < 0 { ("w:hanging", -self.first) } else { ("w:firstLine", self.first) };
        let indent = Element::new("w:ind").with("w:left", self.left.to_string()).with(first.0, first.1.to_string());
        let parts = [
            counted("w:start", self.start),
            valued("w:numFmt", self.format),
            valued("w:suff", if self.spaced { "space" } else { "tab" }),
            valued("w:lvlText", &self.text),
            valued("w:lvlJc", "left"),
            Element::new("w:pPr").holding(indent),
        ];
        let legal = self.legal.then(|| Element::new("w:isLgl"));
        ordered("w:lvl", parts.into_iter().chain(legal), LEVEL).with("w:ilvl", index.to_string())
    }
}

impl Tree {
    fn level(&self, variant: usize, at: usize) -> Option<&Level> {
        self.variants[variant].levels.get(&at).or_else(|| self.base.get(&at))
    }

    pub fn next(&self, variant: usize, at: usize) -> i64 {
        let restart = self.variants[variant].starts.get(&at).filter(|_| !self.restarted.contains(&(variant, at)));
        let start = || self.level(variant, at).map_or(1, |level| level.start);
        restart.copied().unwrap_or_else(|| self.counts.get(&at).map_or_else(start, |count| count + 1))
    }

    fn advance(&mut self, variant: usize, at: usize) {
        let value = self.next(variant, at);
        self.restarted.insert((variant, at));
        self.counts.retain(|level, _| *level < at);
        for level in 0..at {
            let start = self.level(variant, level).map_or(1, |level| level.start);
            self.counts.entry(level).or_insert(start);
        }
        self.counts.insert(at, value);
        self.recent = variant;
    }

    pub fn count(&self, at: usize) -> Option<i64> {
        self.counts.get(&at).copied()
    }

    fn fits(&self, variant: usize, chain: &Levels, value: i64) -> bool {
        let Some((at, own)) = chain.last_key_value() else { return false };
        chain.iter().all(|(level, own)| self.level(variant, *level).is_some_and(|known| known.looks_like(own))) && (!own.is_ordered() || self.next(variant, *at) == value)
    }

    fn known(&self, chain: &Levels, value: i64) -> Option<usize> {
        [self.recent, 0].into_iter().find(|variant| self.fits(*variant, chain, value))
    }

    fn vary(&mut self, id: i64, chain: &Levels, value: i64) -> usize {
        let differs = |entry: &(&usize, &Level)| !self.base.get(entry.0).is_some_and(|known| known.looks_like(entry.1));
        let levels: Levels = chain.iter().filter(differs).map(|(at, level)| (*at, level.clone())).collect();
        let starts = chain.last_key_value().filter(|own| own.1.is_ordered()).map(|own| (*own.0, value)).into_iter().collect();
        self.variants.push(Variant { id, levels, starts });
        self.variants.len() - 1
    }
}

#[derive(Debug)]
pub struct Numbers {
    trees: Vec<Tree>,
    first_abstract: i64,
    next_num: i64,
}

impl Numbers {
    pub fn after(last_abstract: i64, last_num: i64) -> Self {
        Self { trees: Vec::new(), first_abstract: last_abstract + 1, next_num: last_num + 1 }
    }

    pub fn plant(&mut self) -> usize {
        let id = self.fresh();
        self.trees.push(Tree { base: Levels::new(), variants: vec![Variant { id, ..Variant::default() }], counts: BTreeMap::new(), restarted: HashSet::new(), recent: 0 });
        self.trees.len() - 1
    }

    fn fresh(&mut self) -> i64 {
        self.next_num += 1;
        self.next_num - 1
    }

    pub fn tree(&self, tree: usize) -> &Tree {
        &self.trees[tree]
    }

    pub fn fill(&mut self, tree: usize, levels: Levels) {
        for (at, level) in levels {
            self.trees[tree].base.entry(at).or_insert(level);
        }
    }

    pub fn select(&mut self, tree: usize, chain: &Levels, value: i64) -> usize {
        self.fill(tree, chain.clone());
        if let Some(known) = self.trees[tree].known(chain, value) {
            return known;
        }
        let id = self.fresh();
        self.trees[tree].vary(id, chain, value)
    }

    pub fn advance(&mut self, number: Number) -> Element {
        let tree = &mut self.trees[number.tree];
        tree.advance(number.variant, number.level);
        let id = tree.variants[number.variant].id;
        Element::new("w:numPr").holding(counted("w:ilvl", number.level as i64)).holding(counted("w:numId", id))
    }

    pub fn parts(&self) -> (Vec<Element>, Vec<Element>) {
        let mut kinds: Vec<&Levels> = Vec::new();
        let mut nums = Vec::new();
        for tree in &self.trees {
            let known = kinds.iter().position(|levels| **levels == tree.base);
            let kind = known.unwrap_or(kinds.len());
            if known.is_none() {
                kinds.push(&tree.base);
            }
            let again = known.and_then(|_| tree.base.get(&0)).filter(|level| level.is_ordered()).map(|level| level.start);
            for (index, variant) in tree.variants.iter().enumerate() {
                let mut variant = variant.clone();
                if let Some(start) = again.filter(|_| index == 0) {
                    variant.starts.insert(0, start);
                }
                nums.push(num(self.first_abstract + kind as i64, &variant));
            }
        }
        let abstracts = kinds.iter().enumerate().map(|(at, levels)| family(self.first_abstract + at as i64, levels)).collect();
        (abstracts, nums)
    }
}

fn family(id: i64, levels: &Levels) -> Element {
    let kind = valued("w:multiLevelType", "multilevel");
    Element::new("w:abstractNum").with("w:abstractNumId", id.to_string()).holding(kind).holding_all(levels.iter().map(|(at, level)| level.element(*at)))
}

fn num(family: i64, variant: &Variant) -> Element {
    let mut out = Element::new("w:num").with("w:numId", variant.id.to_string()).holding(counted("w:abstractNumId", family));
    let changed: BTreeSet<usize> = variant.levels.keys().chain(variant.starts.keys()).copied().collect();
    for at in changed {
        let start = variant.starts.get(&at).map(|start| counted("w:startOverride", *start));
        let level = variant.levels.get(&at).map(|level| level.element(at));
        out.push(Element::new("w:lvlOverride").with("w:ilvl", at.to_string()).holding_all(start).holding_all(level));
    }
    out
}
